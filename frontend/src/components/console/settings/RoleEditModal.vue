<!--
  VELO Frontend -- RoleEditModal (FE-368)

  The form of a role that is not the owner's: another name, or the role gone.
  A role somebody holds is not deleted: the button waits, and the form says how
  many hold it, so they can be given another role first. Deleting asks first.
  An empty or a taken name is said next to the field; a refusal of the server
  is one toast and the form stays as it was. Leaving a changed form asks first.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="role-edit" novalidate @submit.prevent="onSubmit">
      <h2 class="role-edit__title">{{ t('console.settings.editRole.title') }}</h2>
      <VInput
        v-model="name"
        :label="t('console.settings.createRole.name')"
        :error="error"
        :maxlength="NAME_MAX"
        required
        autocomplete="off"
      />
      <p v-if="holders" class="role-edit__held">
        {{ t('console.settings.editRole.held', { count: holders }) }}
      </p>
      <div class="role-edit__actions">
        <VButton
          class="role-edit__delete"
          type="button"
          size="sm"
          variant="danger"
          :disabled="saving || holders !== 0"
          @click="deleting = true"
        >
          {{ t('console.settings.editRole.delete') }}
        </VButton>
        <VButton type="button" size="sm" variant="ghost" @click="guard.leave">
          {{ t('console.settings.createRole.cancel') }}
        </VButton>
        <VButton type="submit" size="sm" variant="primary" :loading="saving">
          {{ t('console.settings.editRole.save') }}
        </VButton>
      </div>
    </form>
  </VModal>

  <VConfirmDialog
    :open="open && deleting"
    :message="t('console.settings.editRole.deleteConfirm', { role: initial })"
    :confirm-label="t('console.settings.editRole.delete')"
    :loading="removing"
    danger
    @confirm="remove"
    @cancel="deleting = false"
  />

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VButton, VConfirmDialog, VInput, VModal } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { deleteAdminRole, renameAdminRole, type AdminRole } from '@/api/adminAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'

const NAME_MAX = 40

const props = defineProps<{
  open: boolean
  /** The role the form was opened for; null while closed. */
  role: AdminRole | null
  /** Names of the other roles: this one may not repeat them. */
  taken: readonly string[]
  /** How many members hold the role; null while that is not known. */
  holders: number | null
}>()

const emit = defineEmits<{
  close: []
}>()

const toast = useToast()
const name = ref('')
/** The name the form opened with: a refetch under it is not typing. */
const initial = ref('')
const error = ref('')
const deleting = ref(false)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    initial.value = props.role?.name ?? ''
    name.value = initial.value
    deleting.value = false
  },
)

// The error goes as soon as the name is typed again; typing never adds one.
watch(name, () => {
  error.value = ''
})

const rename = useAdminMutation('renameRole', (v: { id: string; name: string }) =>
  renameAdminRole(v.id, v.name),
)
const drop = useAdminMutation('deleteRole', (id: string) => deleteAdminRole(id))
const saving = computed(() => rename.asyncStatus.value === 'loading')
const removing = computed(() => drop.asyncStatus.value === 'loading')

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (saving.value || removing.value) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () => !saving.value && !removing.value && name.value.trim() !== initial.value,
  onDiscard: onClose,
  open: () => props.open,
})

async function onSubmit(): Promise<void> {
  if (saving.value || removing.value || !props.role) return
  const value = name.value.trim()
  if (value === '') {
    error.value = t('console.settings.createRole.required')
    return
  }
  if (value === initial.value) {
    emit('close')
    return
  }
  if (props.taken.some((other) => other.toLowerCase() === value.toLowerCase())) {
    error.value = t('console.settings.createRole.taken')
    return
  }
  try {
    await rename.mutateAsync({ id: props.role.id, name: value })
    toast.success(t('console.settings.editRole.renamed'))
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('console.settings.editRole.renameFailed')))
  }
}

async function remove(): Promise<void> {
  if (removing.value || !props.role) return
  try {
    await drop.mutateAsync(props.role.id)
    toast.success(t('console.settings.editRole.deleted'))
    emit('close')
  } catch (e) {
    deleting.value = false
    toast.error(extractApiError(e, t('console.settings.editRole.deleteFailed')))
  }
}
</script>

<style scoped>
.role-edit {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: left;
}

.role-edit__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.role-edit__held {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.role-edit__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* Apart from the two that keep the role. */
.role-edit__delete {
  margin-right: auto;
}
</style>
