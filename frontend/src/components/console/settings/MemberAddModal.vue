<!--
  VELO Frontend -- MemberAddModal (FE-368)

  The form that adds a person to the admin team: who -- any user of the
  instance, narrowed by a search over name, e-mail and Telegram -- and in which
  role (any but the owner's). A field left empty is said next to it; a refusal
  of the server is one toast and the form stays as it was. Leaving a filled
  form asks first.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="member-add" novalidate @submit.prevent="onSubmit">
      <h2 class="member-add__title">{{ t('console.settings.addMember.title') }}</h2>
      <!-- Enter in the search must not submit the form. -->
      <VInput
        v-model="draft"
        type="search"
        kind="search"
        :label="t('console.settings.addMember.search')"
        @keydown.enter.prevent
      />
      <VSelect
        v-model="person"
        :label="t('console.settings.addMember.person')"
        :placeholder="t('console.settings.addMember.pickPerson')"
        :options="people"
        :error="errors.person"
        required
      />
      <VSelect
        v-model="role"
        :label="t('console.settings.team.role')"
        :placeholder="t('console.settings.addMember.pickRole')"
        :options="roles"
        :error="errors.role"
        required
      />
      <p class="member-add__note">{{ note }}</p>
      <div class="member-add__actions">
        <VButton type="button" variant="ghost" @click="guard.leave">
          {{ t('console.settings.createRole.cancel') }}
        </VButton>
        <VButton type="submit" variant="primary" :loading="saving">
          {{ t('console.settings.createRole.submit') }}
        </VButton>
      </div>
    </form>
  </VModal>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, reactive, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VInput, VModal, VSelect } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { addAdminMember, CANDIDATE_QUERY_MIN } from '@/api/adminAccess'
import {
  adminTeamCandidatesQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  open: boolean
  /** The roles a member may be given. */
  roles: Array<{ value: string; label: string }>
}>()

const emit = defineEmits<{
  close: []
}>()

const toast = useToast()

/** The search as typed, and as it is asked once the typing pauses. */
const draft = ref('')
const search = ref('')
useDebouncedSearch(draft, (value) => {
  search.value = value.trim()
})

const candidates = useQuery(() =>
  adminTeamCandidatesQuery({ q: search.value, enabled: props.open }),
)
onFailedRequest(candidates, (e) => {
  toast.error(extractApiError(e, t('console.settings.addMember.loadFailed')))
})
/** Whether the search is long enough to have an answer. */
const asked = computed(() => search.value.length >= CANDIDATE_QUERY_MIN)
// A name alone does not tell namesakes apart. A search cut short offers nobody,
// whatever the query still holds from the longer one.
const people = computed(() =>
  (asked.value ? (candidates.data.value ?? []) : []).map((c) => {
    const account = c.username ? `@${c.username}` : (c.email ?? c.telegram_id)
    return { value: c.user_id, label: [c.name, account].filter(Boolean).join(' · ') }
  }),
)
/** How to search, that nobody was found, or what the form does. */
const note = computed(() => {
  if (!asked.value) return t('console.settings.addMember.typeToSearch')
  return candidates.data.value?.length === 0
    ? t('console.settings.addMember.notFound')
    : t('console.settings.addMember.note')
})

const person = ref('')
const role = ref('')
const errors = reactive({ person: '', role: '' })

// Every opening starts a clean form.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    draft.value = ''
    search.value = ''
    person.value = ''
    role.value = ''
    errors.person = ''
    errors.role = ''
  },
)
// A person the search no longer shows is not one to add.
watch(people, (shown) => {
  if (person.value && !shown.some((option) => option.value === person.value)) person.value = ''
})
watch(person, () => (errors.person = ''))
watch(role, () => (errors.role = ''))

const mutation = useAdminMutation('changeTeam', (v: { userId: string; roleId: string }) =>
  addAdminMember(v.userId, v.roleId),
)
const saving = computed(() => mutation.asyncStatus.value === 'loading')

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (saving.value) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () => !saving.value && (person.value !== '' || role.value !== ''),
  onDiscard: onClose,
  open: () => props.open,
})

async function onSubmit(): Promise<void> {
  if (saving.value) return
  if (!person.value) errors.person = t('console.settings.addMember.noPerson')
  if (!role.value) errors.role = t('console.settings.addMember.noRole')
  if (!person.value || !role.value) return
  try {
    await mutation.mutateAsync({ userId: person.value, roleId: role.value })
    toast.success(t('console.settings.addMember.done'))
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('console.settings.addMember.failed')))
  }
}
</script>

<style scoped>
.member-add {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: left;
}

.member-add__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.member-add__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.member-add__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
