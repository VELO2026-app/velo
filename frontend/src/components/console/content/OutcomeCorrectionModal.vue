<!--
  VELO Frontend -- OutcomeCorrectionModal (FE-358)

  An administrator's correction of one booking's outcome: the new outcome and
  the reason for it, both required. Owns its fields; the panel owns the request
  and the pending state.
-->

<template>
  <VModal
    :open="entry !== null"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="emit('close')"
  >
    <div class="correction">
      <h2 class="correction__title">
        {{ t('console.practices.detail.outcomes.modal.title') }}
      </h2>
      <p class="correction__who">{{ entry?.name }}</p>
      <VSelect
        :model-value="outcome"
        :label="t('console.practices.detail.outcomes.modal.outcome')"
        :options="options"
        :error="outcomeError"
        @update:model-value="pick"
      />
      <VTextarea
        :model-value="reason"
        :label="t('console.practices.detail.outcomes.modal.reason')"
        :placeholder="t('console.practices.detail.outcomes.modal.placeholder')"
        :rows="3"
        :maxlength="REASON_MAX_LENGTH"
        :error="reasonError"
        @update:model-value="type"
      />
      <div class="correction__actions">
        <VButton variant="ghost" @click="guard.leave">{{ t('ui.cancel') }}</VButton>
        <VButton :loading="loading" data-testid="outcome-save" @click="submit">{{
          t('ui.save')
        }}</VButton>
      </div>
    </div>
  </VModal>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VButton, VModal, VSelect, VTextarea } from '@/components/ui'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import {
  BOOKING_OUTCOMES,
  type BookingOutcome,
  type OutcomeCorrection,
  type PracticeOutcomeEntry,
} from '@/api/practiceOutcomes'

/** The server's limit of an admin note (`admin_action_note_max_length`), taken for the reason. */
const REASON_MAX_LENGTH = 1000

const props = defineProps<{
  /** The booking being corrected; null -- the dialog is closed. */
  entry: PracticeOutcomeEntry | null
  /** The correction is being sent. */
  loading: boolean
}>()

const emit = defineEmits<{
  submit: [correction: OutcomeCorrection]
  close: []
}>()

const outcome = ref<BookingOutcome>('attended')
const reason = ref('')
const outcomeError = ref('')
const reasonError = ref('')

// Each opening starts from the booking as it stands.
watch(
  () => props.entry,
  (entry) => {
    if (!entry) return
    outcome.value = entry.outcome
    reason.value = ''
    outcomeError.value = ''
    reasonError.value = ''
  },
  { immediate: true },
)

const options = computed(() =>
  BOOKING_OUTCOMES.map((value) => ({
    value,
    label: t(`console.practices.detail.outcomes.value.${value}`),
  })),
)

function pick(value: string): void {
  outcome.value = value as BookingOutcome
  outcomeError.value = ''
}

function type(value: string): void {
  reason.value = value
  reasonError.value = ''
}

function submit(): void {
  if (!props.entry) return
  const text = reason.value.trim()
  outcomeError.value =
    outcome.value === props.entry.outcome
      ? t('console.practices.detail.outcomes.modal.sameOutcome')
      : ''
  reasonError.value = text ? '' : t('console.practices.detail.outcomes.modal.reasonRequired')
  if (outcomeError.value || reasonError.value) return
  emit('submit', { outcome: outcome.value, reason: text })
}

// A changed field is unsaved work: leaving asks first. While the correction is
// being sent the dialog closes without asking.
const guard = useDiscardGuard({
  dirty: () =>
    props.entry !== null &&
    !props.loading &&
    (reason.value.trim() !== '' || outcome.value !== props.entry.outcome),
  onDiscard: () => emit('close'),
  open: () => props.entry !== null,
})
</script>

<style scoped>
.correction {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.correction__title {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  text-align: center;
  color: var(--velo-text-primary);
}

.correction__who {
  margin: 0;
  font-size: var(--velo-fs-14);
  text-align: center;
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.correction__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-3);
}
</style>
