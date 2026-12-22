<!--
  VELO Frontend -- CompanyNoteModal (FE-484)

  The admins' note about one person of a company (BE-392), whole: a field to
  write or change it, and "erase" after a confirmation when there is one. An
  emptied field saved erases it too. Read-only (a role that only views the
  schools): the text alone. Leaving a changed note asks first.

  Presentational: the list owns the request (one at a time, whatever is
  pressed), its outcome and the closing. The field keeps what is typed over a
  background refetch of the list.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form class="company-note" novalidate @submit.prevent="submit">
      <div>
        <h2 class="company-note__title">{{ t('console.companies.employees.note.label') }}</h2>
        <p class="company-note__person">{{ person.display_name }}</p>
      </div>
      <p v-if="readonly" class="company-note__text">{{ person.note }}</p>
      <VTextarea
        v-else
        v-model="text"
        hide-label
        autocomplete="off"
        :label="t('console.companies.employees.note.label')"
        :placeholder="t('console.companies.employees.note.placeholder')"
        :rows="5"
        autogrow
        :maxlength="EMPLOYEE_NOTE_MAX_LENGTH"
        :disabled="saving"
      />
      <div class="company-note__actions">
        <VButton v-if="readonly" type="button" variant="ghost" size="sm" @click="onClose">
          {{ t('ui.close') }}
        </VButton>
        <template v-else>
          <VButton
            v-if="person.note"
            class="company-note__erase"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="saving"
            @click="erasing = true"
          >
            {{ t('console.companies.employees.note.erase') }}
          </VButton>
          <VButton type="button" variant="ghost" size="sm" @click="guard.leave">
            {{ t('console.companies.form.cancel') }}
          </VButton>
          <VButton
            type="submit"
            variant="primary"
            size="sm"
            :loading="saving"
            :disabled="saving || !changed"
          >
            {{ t('console.companies.form.save') }}
          </VButton>
        </template>
      </div>
    </form>
  </VModal>

  <VConfirmDialog
    :open="erasing"
    :message="t('console.companies.employees.note.eraseConfirm')"
    :confirm-label="t('console.companies.employees.note.erase')"
    :loading="saving"
    danger
    @confirm="emit('save', null)"
    @cancel="erasing = false"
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
import { VButton, VConfirmDialog, VModal, VTextarea } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { EMPLOYEE_NOTE_MAX_LENGTH, type CompanyEmployee } from '@/api/adminCompanies'
import { useDiscardGuard } from '@/composables/useDiscardGuard'

const props = defineProps<{
  open: boolean
  /** The person as the list had them when the dialog was opened. */
  person: CompanyEmployee
  /** Show the note without changing it. */
  readonly?: boolean
  /** The note is being saved or erased. */
  saving: boolean
}>()

const emit = defineEmits<{
  /** Keep this note; null -- erase it. */
  save: [note: string | null]
  close: []
}>()

const text = ref('')
const erasing = ref(false)
const changed = computed(() => text.value.trim() !== (props.person.note ?? ''))

watch(
  () => props.open,
  (open) => {
    erasing.value = false
    if (open) text.value = props.person.note ?? ''
  },
  { immediate: true },
)

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (props.saving) return
  emit('close')
}

const guard = useDiscardGuard({
  dirty: () => !props.readonly && !props.saving && changed.value,
  onDiscard: onClose,
  open: () => props.open,
})

function submit(): void {
  emit('save', text.value.trim() || null)
}
</script>

<style scoped>
.company-note {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.company-note__title {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.company-note__person {
  margin: var(--space-1) 0 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.company-note__text {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.company-note__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-3);
}

.company-note__erase {
  margin-right: auto;
}
</style>
