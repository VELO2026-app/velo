<!--
  VELO Frontend -- RoleCreateModal (FE-270)

  The form of a new admin role: its name. The role starts with no access; the
  levels are set in the matrix. An empty or a taken name is said next to the
  field; a refusal of the server is one toast and the form stays as it was.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="role-form" novalidate @submit.prevent="onSubmit">
      <h2 class="role-form__title">{{ t('console.settings.createRole.title') }}</h2>
      <VInput
        v-model="name"
        :label="t('console.settings.createRole.name')"
        :error="error"
        :maxlength="NAME_MAX"
        required
        autocomplete="off"
      />
      <div class="role-form__actions">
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
import { ref, watch } from 'vue'
import { VButton, VInput, VModal } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { createAdminRole } from '@/api/adminAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'

const NAME_MAX = 40

const props = defineProps<{
  open: boolean
  /** Names of the roles there are: a new one may not repeat them. */
  taken: readonly string[]
}>()

const emit = defineEmits<{
  close: []
}>()

const toast = useToast()
const name = ref('')
const error = ref('')
const saving = ref(false)

// Every opening starts a clean form.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    name.value = ''
    error.value = ''
  },
)

// The error goes as soon as the name is typed again; typing never adds one.
watch(name, () => {
  error.value = ''
})

const mutation = useAdminMutation('createRole', (value: string) => createAdminRole(value))

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (saving.value) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () => !saving.value && name.value.trim() !== '',
  onDiscard: onClose,
  open: () => props.open,
})

async function onSubmit(): Promise<void> {
  if (saving.value) return
  const value = name.value.trim()
  if (value === '') {
    error.value = t('console.settings.createRole.required')
    return
  }
  if (props.taken.some((other) => other.toLowerCase() === value.toLowerCase())) {
    error.value = t('console.settings.createRole.taken')
    return
  }
  saving.value = true
  try {
    await mutation.mutateAsync(value)
    toast.success(t('console.settings.createRole.done'))
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('console.settings.createRole.failed')))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.role-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  text-align: left;
}

.role-form__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.role-form__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
