<!--
  VELO Frontend -- AiConnectionsView (BE-138, MCP phase 0; BE-150 layout)
  The AI-connections screen (i18n:user.screens.aiConnections.title), three
  blocks top to bottom (owner ruling, BE-150):
    1. How to connect (i18n:user.screens.aiConnections.dev.howTo) -- the MCP
       address (<API base>/mcp, utils/mcpServerUrl) with the copy button
       (i18n:user.screens.aiConnections.copy.cta), and how to add it in
       claude.ai. No API base configured -> no address at all (fails closed).
    2. Every connection, button-made and personal, with the revoke control
       (i18n:user.screens.aiConnections.revoke.cta).
    3. The developer personal-token block
       (i18n:user.screens.aiConnections.devTitle), collapsed by default:
       create (name + scopes, all by default -- owner ruling), the token
       shown ONCE with the copy button (i18n:user.screens.aiConnections.copy.cta)
       and the copy-as-header control (i18n:user.screens.aiConnections.copyAsHeader)
       (Bearer <token>).
  SCOPE DESCRIPTIONS come from the list response (scope_labels, BE-148): the
  backend's SCOPE_ACTIONS is the one place they are written.
  THE TOKEN LIVES IN ONE PLACE: the local `createdToken` ref of this
  component, from the create response until the "shown once" dialog is
  closed, when it is set back to null. It never enters a Pinia store,
  localStorage or sessionStorage; the list carries only the prefix.
  COPY: navigator.clipboard.writeText on the tap (the SchoolInviteField /
  promo-code pattern). In a Telegram WebView it may be refused -- then a
  toast says so, and the text stays on screen selectable (user-select:
  all), so it can still be copied by hand.
  KILLSWITCH: the row in the profile is always shown; with MCP switched off
  the backend answers 404 not_found, and this screen says "unavailable"
  instead of the blocks. The frontend has no feature-flag source to hide
  the row with.
  Route: /user/profile/ai-connections (name: 'user-ai-connections')
-->

<template>
  <div class="ai-conn">
    <VHeader :title="t('user.screens.aiConnections.title')" show-back @back="router.back()" />
    <div class="ai-conn__content">
      <VLoader v-if="state === 'loading'" />
      <p v-else-if="state === 'unavailable'" class="ai-conn__notice" data-test="unavailable">
        {{ t('user.screens.aiConnections.unavailable') }}
      </p>
      <div v-else-if="state === 'error'" class="ai-conn__notice" data-test="load-error">
        <p>{{ t('user.screens.aiConnections.loadFailed') }}</p>
        <VButton size="sm" @click="load">{{ t('common.retry') }}</VButton>
      </div>
      <template v-else>
        <section class="ai-conn__block" data-test="connect-block">
          <h2 class="ai-conn__heading">{{ t('user.screens.aiConnections.dev.howTo') }}</h2>
          <template v-if="mcpUrl">
            <p class="ai-conn__text">{{ t('user.screens.aiConnections.dev.addressLabel') }}</p>
            <code class="ai-conn__token" data-test="mcp-url">{{ mcpUrl }}</code>
            <VButton block variant="secondary" data-test="copy-url" @click="onCopyUrl">
              <IconCopy :size="18" /> {{ t('user.screens.aiConnections.copy.cta') }}
            </VButton>
            <p class="ai-conn__text" data-test="connect-howto">
              {{ t('user.screens.aiConnections.connectHowto') }}
            </p>
          </template>
          <p v-else class="ai-conn__notice" data-test="no-base-url">
            {{ t('user.screens.aiConnections.noBaseUrl') }}
          </p>
        </section>

        <section class="ai-conn__block" data-test="connections-block">
          <h2 class="ai-conn__heading">
            {{ t('user.screens.aiConnections.section.connections') }}
          </h2>
          <p v-if="tokens.length === 0" class="ai-conn__empty" data-test="empty">
            {{ t('user.screens.aiConnections.empty') }}
          </p>
          <ul v-else class="ai-conn__list">
            <li
              v-for="token in sortedTokens"
              :key="token.id"
              class="ai-conn__item"
              :class="{ 'ai-conn__item--revoked': token.revoked_at }"
              data-test="token-row"
            >
              <div class="ai-conn__item-main">
                <div class="ai-conn__item-name">
                  <span>{{ token.name }}</span>
                  <VBadge
                    v-if="!token.revoked_at"
                    variant="success"
                    class="ai-conn__item-badge"
                    data-test="connected-badge"
                  >
                    {{ t('user.screens.aiConnections.connected') }}
                  </VBadge>
                </div>
                <!-- BE-141: an OAuth connection's prefix is its refresh token's,
                     rotating and meaningless here -- say what it is instead. -->
                <div v-if="token.kind === 'personal'" class="ai-conn__item-prefix">
                  velo_pat_{{ token.prefix }}…
                </div>
                <div v-else class="ai-conn__item-sub" data-test="oauth-kind">
                  {{ t('user.screens.aiConnections.oauthConnected') }}
                </div>
                <ul class="ai-conn__item-scopes" data-test="scopes">
                  <li v-for="label in scopeLines(token.scopes)" :key="label">{{ label }}</li>
                </ul>
                <div class="ai-conn__item-meta">
                  {{
                    t('user.screens.aiConnections.createdAt', { created: fmt(token.created_at) })
                  }}
                </div>
                <div class="ai-conn__item-meta">
                  {{
                    token.last_used_at
                      ? t('user.screens.aiConnections.used.at', { at: fmt(token.last_used_at) })
                      : t('user.screens.aiConnections.neverUsed')
                  }}
                </div>
                <div v-if="token.revoked_at" class="ai-conn__item-revoked">
                  {{ t('user.screens.aiConnections.revokedAt', { at: fmt(token.revoked_at) }) }}
                </div>
              </div>
              <VButton
                v-if="!token.revoked_at"
                size="sm"
                variant="danger"
                class="ai-conn__item-revoke"
                data-test="revoke"
                @click="askRevoke(token)"
              >
                {{ t('user.screens.aiConnections.revoke.cta') }}
              </VButton>
            </li>
          </ul>
        </section>

        <section class="ai-conn__block" data-test="dev-block">
          <VAccordion :title="t('user.screens.aiConnections.devTitle')">
            <div class="ai-conn__dev" data-test="dev-body">
              <p class="ai-conn__text">
                {{ t('user.screens.aiConnections.devNote') }}
              </p>
              <VButton block data-test="open-create" @click="openCreate">{{
                t('user.screens.aiConnections.create.cta')
              }}</VButton>
            </div>
          </VAccordion>
        </section>
      </template>
    </div>
    <!-- Create, then the token shown once -- one dialog, two faces. -->
    <VModal :open="createOpen" :close-on-overlay="!createdToken" @close="closeCreate">
      <div v-if="!createdToken" class="ai-conn__form" data-test="create-form">
        <h2 class="ai-conn__title">{{ t('user.screens.aiConnections.create.title') }}</h2>
        <VInput
          v-model="name"
          :label="t('user.screens.aiConnections.form.name')"
          :placeholder="t('user.screens.aiConnections.form.namePlaceholder')"
          :maxlength="100"
        />
        <div class="ai-conn__scopes">
          <VCheckbox
            v-for="s in scopeLabels"
            :key="s.scope"
            :model-value="scopes.includes(s.scope)"
            :label="s.label"
            :data-test="`scope-${s.scope}`"
            @update:model-value="toggleScope(s.scope, $event)"
          />
        </div>
        <VButton
          block
          :disabled="!canCreate"
          :loading="creating"
          data-test="create"
          @click="onCreate"
        >
          {{ t('user.screens.aiConnections.createSubmit') }}
        </VButton>
      </div>

      <div v-else class="ai-conn__once" data-test="token-once">
        <h2 class="ai-conn__title">{{ t('user.screens.aiConnections.toast.created') }}</h2>
        <p class="ai-conn__warning">{{ t('user.screens.aiConnections.create.copyHint') }}</p>
        <code class="ai-conn__token" data-test="token-text">{{ createdToken }}</code>
        <VButton block variant="secondary" data-test="copy" @click="onCopy">
          <IconCopy :size="18" /> {{ t('user.screens.aiConnections.copy.cta') }}
        </VButton>
        <VButton block variant="secondary" data-test="copy-header" @click="onCopyHeader">
          <IconCopy :size="18" /> {{ t('user.screens.aiConnections.copyAsHeader') }}
        </VButton>
        <VButton block data-test="done" @click="closeCreate">{{
          t('user.screens.aiConnections.create.done')
        }}</VButton>
      </div>
    </VModal>

    <VConfirmDialog
      :open="revokeTarget !== null"
      :title="t('user.screens.aiConnections.revoke.confirmTitle')"
      :message="revokeMessage"
      :confirm-label="t('user.screens.aiConnections.revoke.cta')"
      danger
      :loading="revoking"
      @confirm="onRevoke"
      @cancel="revokeTarget = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import {
  VAccordion,
  VBadge,
  VButton,
  VCheckbox,
  VConfirmDialog,
  VInput,
  VLoader,
  VModal,
} from '@/components/ui'
import { IconCopy } from '@/components/icons'
import { ApiResponseError } from '@/api/client'
import { createMcpToken, listMcpTokens, revokeMcpToken } from '@/api/mcpTokens'
import type { McpScope, McpScopeLabel, McpTokenItem } from '@/api/types'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import { formatDate } from '@/utils/format'
import { bearerHeaderValue, mcpServerUrl } from '@/utils/mcpServerUrl'
import { INSTANCE } from '@/platform/instance'

/** `<API base>/mcp`, or null when no base is configured (fails closed). */
const mcpUrl = mcpServerUrl(INSTANCE.apiBaseUrl)

const router = useRouter()
const toast = useToast()
const authStore = useAuthStore()

const state = ref<'loading' | 'ready' | 'unavailable' | 'error'>('loading')
const tokens = ref<McpTokenItem[]>([])
/** Scope descriptions, in canonical order, from the list response (BE-148). */
const scopeLabels = ref<McpScopeLabel[]>([])
/** The server lets an AI client connect with the button (BE-150). */

const createOpen = ref(false)
const name = ref('')
const scopes = ref<McpScope[]>([])
const creating = ref(false)
/** The token string, between the create response and closing the dialog. */
const createdToken = ref<string | null>(null)

const revokeTarget = ref<McpTokenItem | null>(null)
const revoking = ref(false)

/** Live connections on top, revoked below; otherwise the server order holds. */
const sortedTokens = computed(() =>
  [...tokens.value].sort((a, b) => Number(a.revoked_at !== null) - Number(b.revoked_at !== null)),
)

const canCreate = computed(() => name.value.trim().length > 0 && scopes.value.length > 0)
const revokeMessage = computed(() =>
  revokeTarget.value
    ? t('user.screens.aiConnections.revokeConfirmText', { name: revokeTarget.value.name })
    : '',
)

function fmt(iso: string): string {
  return formatDate(iso, authStore.user?.timezone ?? 'UTC')
}

function allScopes(): McpScope[] {
  return scopeLabels.value.map((s) => s.scope)
}

/** Scope descriptions in canonical order, one per line on the screen (BE-148). */
function scopeLines(list: McpScope[]): string[] {
  return scopeLabels.value.filter((s) => list.includes(s.scope)).map((s) => s.label)
}

function toggleScope(value: McpScope, on: boolean): void {
  scopes.value = on
    ? allScopes().filter((v) => v === value || scopes.value.includes(v))
    : scopes.value.filter((v) => v !== value)
}

async function load(): Promise<void> {
  state.value = 'loading'
  try {
    const res = await listMcpTokens()
    tokens.value = res.items
    scopeLabels.value = res.scope_labels
    state.value = 'ready'
  } catch (e) {
    state.value = e instanceof ApiResponseError && e.status === 404 ? 'unavailable' : 'error'
  }
}

function openCreate(): void {
  name.value = ''
  scopes.value = allScopes()
  createdToken.value = null
  createOpen.value = true
}

function closeCreate(): void {
  createOpen.value = false
  createdToken.value = null
}

async function onCreate(): Promise<void> {
  if (!canCreate.value || creating.value) return
  creating.value = true
  try {
    const res = await createMcpToken(name.value.trim(), scopes.value)
    createdToken.value = res.token
    tokens.value = [res.item, ...tokens.value]
  } catch (e) {
    toast.error(extractApiError(e, t('user.screens.aiConnections.toast.createFailed')))
  } finally {
    creating.value = false
  }
}

async function copy(text: string, done: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(done)
  } catch {
    toast.error(t('user.screens.aiConnections.toast.copyFailedHint', { what }))
  }
}

async function onCopy(): Promise<void> {
  if (!createdToken.value) return
  await copy(
    createdToken.value,
    t('user.screens.aiConnections.toast.copied'),
    t('user.screens.aiConnections.copy.entityToken'),
  )
}

/** For clients where the header value is typed whole (BE-150). */
async function onCopyHeader(): Promise<void> {
  if (!createdToken.value) return
  await copy(
    bearerHeaderValue(createdToken.value),
    t('user.screens.aiConnections.copy.headerValue'),
    t('user.screens.aiConnections.copy.entityToken'),
  )
}

async function onCopyUrl(): Promise<void> {
  if (!mcpUrl) return
  await copy(
    mcpUrl,
    t('user.screens.aiConnections.toast.addressCopied'),
    t('user.screens.aiConnections.copy.entityAddress'),
  )
}

function askRevoke(t: McpTokenItem): void {
  revokeTarget.value = t
}

async function onRevoke(): Promise<void> {
  const target = revokeTarget.value
  if (!target || revoking.value) return
  revoking.value = true
  try {
    const updated = await revokeMcpToken(target.id)
    tokens.value = tokens.value.map((t) => (t.id === updated.id ? updated : t))
    toast.success(t('user.screens.aiConnections.toast.revoked'))
    revokeTarget.value = null
  } catch (e) {
    toast.error(extractApiError(e, t('user.screens.aiConnections.toast.revokeFailed')))
  } finally {
    revoking.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.ai-conn__block {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ai-conn__heading {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-heading);
}

.ai-conn__text {
  margin: 0;
  color: var(--velo-text-secondary);
}

.ai-conn__dev {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ai-conn__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
}

.ai-conn__notice,
.ai-conn__empty {
  margin: 0;
  color: var(--velo-text-secondary);
}

.ai-conn__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The revoke button stands beside the text while the badge fits there, and takes
   a line of its own when it does not (320 px): the text column asks for its
   widest unbreakable piece and grows into the rest (FE-513). */
.ai-conn__item {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  align-items: flex-start;
  justify-content: space-between;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-bg-card-solid);
}

.ai-conn__item--revoked {
  opacity: 0.6;
}

.ai-conn__item-main {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  flex-grow: 1;
  width: min-content;
  min-width: 0;
}

.ai-conn__item-revoke {
  margin-inline-start: auto;
}

/* The badge never breaks its line, so it moves under a name that leaves it no
   room; a name of one long word breaks instead of pushing the row wide. */
.ai-conn__item-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  font-weight: var(--velo-fw-medium);
  overflow-wrap: anywhere;
}

/* The "connected" badge keeps the weight of the name it sits next to. VBadge sets its own
   weight token now (FE-298), which would otherwise replace the inherited medium weight
   (500 on the golden skin). */
.ai-conn__item-name .ai-conn__item-badge {
  font-weight: inherit;
}

.ai-conn__item-prefix {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.ai-conn__item-sub,
.ai-conn__item-meta,
.ai-conn__item-revoked {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

/* One permission per line: three sentences are not one sentence. */
.ai-conn__item-scopes {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.ai-conn__form,
.ai-conn__once {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ai-conn__title {
  margin: 0;
  font-size: var(--velo-fs-18);
}

.ai-conn__scopes {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.ai-conn__warning {
  margin: 0;
  font-weight: var(--velo-fw-bold);
}

/* Selectable as a whole: the manual-copy fallback when the clipboard is
   refused (Telegram WebView). */
.ai-conn__token {
  display: block;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-bg-subtle);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
  user-select: all;
  -webkit-user-select: all;
}
</style>
