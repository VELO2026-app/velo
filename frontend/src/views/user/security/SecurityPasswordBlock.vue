<!--
  VELO Frontend -- The password block of the sign-in and security screen (FE-281)

  Set the first password and change it (backend BE-270, open while the
  instance option login_email is on):

    no address yet -- nothing to set: the password belongs to a confirmed
                      address (the backend refuses 409 email_required);
    no password    -- "Set a password": the new password -> PUT /users/me/password;
    has a password -- "Change password": the current one and the new one ->
                      POST /users/me/password/change. The backend closes every
                      OTHER session of the account; the status says so when it
                      closed any, and the sessions list on this screen is asked
                      for again.

  - The new password's rule (10 to 256 characters) is on screen before the
    submit (views/auth/NewPasswordField.vue, as the sign-up has it); "too
    common" only the server knows and its answer lands under the field.
  - A wrong current password is 422 current_password_wrong, said under its
    field; the backend counts the tries (429 after ten in a quarter of an
    hour).
  - Passwords live in this block's state only, into the request body and
    nowhere else; they are cleared when the form closes and when the block
    goes away.
  - The block reads the account from the auth store; a refusal that says the
    account is not what the screen showed (a password already set, none to
    change) reloads the account, and the block follows.
-->

<template>
  <SecurityBlock :title="t('user.screens.security.password.title')" data-testid="security-password">
    <template v-if="step === 'idle'">
      <p v-if="!hasEmail" class="security-password__text">
        {{ t('user.screens.security.password.needEmail') }}
      </p>
      <p v-else-if="!hasPassword" class="security-password__text">
        {{ t('user.screens.security.password.none') }}
      </p>
      <p v-else class="security-password__text">
        {{ t('user.screens.security.password.has') }}
      </p>
      <p v-if="status" class="security-password__text" role="status">{{ status }}</p>
      <p v-if="formNotice" class="security-password__text" role="alert">{{ formNotice }}</p>
      <div v-if="hasEmail" class="security-password__actions">
        <VButton :disabled="pending" @click="onOpen">
          {{
            hasPassword
              ? t('user.screens.security.password.change')
              : t('user.screens.security.password.set')
          }}
        </VButton>
      </div>
    </template>

    <form
      v-else
      ref="formEl"
      class="security-password__form"
      method="post"
      novalidate
      data-testid="security-password-form"
      @submit.prevent="onSubmit"
    >
      <!-- A hidden username lets a password manager file the password under
           the right account. -->
      <input type="email" name="username" autocomplete="username" :value="email" readonly hidden />
      <VInput
        v-if="changing"
        v-model="current"
        name="current-password"
        type="password"
        autocomplete="current-password"
        :maxlength="PASSWORD_BODY_MAX_CHARS"
        :label="t('user.screens.security.password.current')"
        :error="notice === 'current_password_wrong' ? securityNoticePhrase(notice) : ''"
        :disabled="pending"
      />
      <NewPasswordField
        v-model="password"
        :label="changing ? t('auth.email.newPassword') : t('auth.email.password')"
        :error="serverPasswordError"
        :disabled="pending"
      />
      <VButton type="submit" block :loading="pending" :disabled="!ready">
        {{ t('auth.email.savePassword') }}
      </VButton>
      <p v-if="formNotice" class="security-password__text" role="alert">{{ formNotice }}</p>
      <div class="security-password__links">
        <button type="button" class="security-password__link" :disabled="pending" @click="onCancel">
          {{ t('ui.cancel') }}
        </button>
      </div>
    </form>
  </SecurityBlock>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { t } from '@/locales'
import { useQueryCache } from '@pinia/colada'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { invalidateAfter } from '@/composables/queries/invalidation'
import { changePassword, setPassword } from '@/api/users'
import NewPasswordField from '@/views/auth/NewPasswordField.vue'
import { passwordFit } from '@/views/auth/emailAuth'
import SecurityBlock from './SecurityBlock.vue'
import { useAccountRefresh } from './useAccountRefresh'
import {
  isStaleState,
  securityNoticeFor,
  securityNoticePhrase,
  type SecurityNotice,
} from './securityNotice'

/** The server's verdicts on the new password, worded under its field. */
const PASSWORD_RULE_NOTICES: ReadonlySet<SecurityNotice> = new Set([
  'password_too_short',
  'password_too_long',
  'password_too_common',
])

/** Notices worded under a field, not in the block's alert line. */
const FIELD_NOTICES: ReadonlySet<SecurityNotice> = new Set([
  ...PASSWORD_RULE_NOTICES,
  'current_password_wrong',
])

/** Longest password the backend takes in a body (schemas.py, _PASSWORD_BODY_MAX). */
const PASSWORD_BODY_MAX_CHARS = 1024

const authStore = useAuthStore()
const queryCache = useQueryCache()
const { refresh } = useAccountRefresh()

const step = ref<'idle' | 'form'>('idle')
const current = ref('')
const password = ref('')
const pending = ref(false)
const notice = ref<SecurityNotice | null>(null)
// The refusal behind the notice: the wait of a 429 is worded from it.
const refusal = ref<unknown>(null)
// What the last finished change says on the idle step.
const done = ref<'setDone' | 'changed' | 'changedOthers' | null>(null)
// Whether the open form changes the password (else it sets the first one).
const changing = ref(false)
const formEl = ref<HTMLFormElement | null>(null)

const email = computed(() => authStore.user?.email ?? '')
const hasEmail = computed(() => authStore.user?.email != null)
const hasPassword = computed(() => authStore.user?.has_password === true)

const status = computed((): string =>
  done.value === null ? '' : t(`user.screens.security.password.${done.value}`),
)

/** The change needs the current password; both need a new one that fits. */
const ready = computed(
  () => passwordFit(password.value) === 'ok' && (!changing.value || current.value !== ''),
)

/** The server's verdict on the new password, worded for its field; '' for none. */
const serverPasswordError = computed((): string =>
  notice.value !== null && PASSWORD_RULE_NOTICES.has(notice.value)
    ? securityNoticePhrase(notice.value, refusal.value)
    : '',
)

/** The block's alert line: every notice not worded under a field. */
const formNotice = computed((): string | null =>
  notice.value && !FIELD_NOTICES.has(notice.value)
    ? securityNoticePhrase(notice.value, refusal.value)
    : null,
)

// A password must not outlive the form that took it.
onBeforeUnmount(clearSecrets)

function clearSecrets(): void {
  current.value = ''
  password.value = ''
}

function refuse(error: unknown): void {
  notice.value = securityNoticeFor(error)
  refusal.value = error
}

function onOpen(): void {
  notice.value = null
  done.value = null
  changing.value = hasPassword.value
  step.value = 'form'
  // The first password field of the form: the current one when changing.
  void nextTick(() =>
    formEl.value?.querySelector<HTMLInputElement>('input[type="password"]')?.focus(),
  )
}

function onCancel(): void {
  notice.value = null
  clearSecrets()
  step.value = 'idle'
}

async function onSubmit(): Promise<void> {
  if (pending.value || !ready.value) return
  notice.value = null
  pending.value = true
  try {
    let closed = 0
    try {
      if (changing.value) {
        closed = (await changePassword({ current: current.value, new: password.value })).closed
      } else {
        await setPassword({ password: password.value })
      }
    } catch (error) {
      refuse(error)
      // The account is not what the screen showed (a password is already set,
      // or none): leave the form, reload the account, and say why.
      if (notice.value !== null && isStaleState(notice.value)) {
        clearSecrets()
        step.value = 'idle'
        await refresh()
      }
      return
    }
    // The backend closed the other sessions of a change: the sessions block
    // (a sibling on this screen) must not keep showing them. Never rejects.
    if (changing.value) void invalidateAfter(queryCache, 'changePassword')
    await refresh()
    done.value = changing.value ? (closed > 0 ? 'changedOthers' : 'changed') : 'setDone'
    clearSecrets()
    step.value = 'idle'
  } finally {
    pending.value = false
  }
}
</script>

<style scoped>
.security-password__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.security-password__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.security-password__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.security-password__links {
  display: flex;
  justify-content: center;
}

.security-password__link {
  padding: var(--space-2) var(--space-1);
  border: none;
  background: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.security-password__link:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
