<!--
  VELO Frontend -- OutcomeCorrectionModal (FE-358)

  An administrator's correction of one booking's outcome: the new outcome and
  the reason for it, both required. A private person's session corrected to
  "not billable" sends their money back (BE-336), and on an instance with
  payments the window says so before it is saved. Owns its fields; the roster
  card owns the request and the pending state. While the request runs the window stays open
  and cannot be left: it closes on the answer (the card), or stays with the
  fields as typed when the request failed.
-->

<template>
  <VModal
    :open="entry !== null"
    :dismissible="guard.dismissible.value && !loading"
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
      <p
        v-if="returnsMoney"
        class="correction__warning"
        role="alert"
        data-testid="outcome-refund-warning"
      >
        {{ t('console.practices.detail.outcomes.modal.refundWarning') }}
      </p>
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
        <VButton variant="ghost" :disabled="loading" @click="guard.leave">{{
          t('ui.cancel')
        }}</VButton>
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
import { consoleHasPayments } from '@/utils/console/options'
import type { AdminRosterEntry, CorrectOutcomeRequest } from '@/api/types'
import {
  SESSION_OUTCOMES,
  isSessionOutcome,
  type SessionOutcome,
} from '@/utils/console/sessionOutcome'

/** The server's limit of an admin note (`admin_action_note_max_length`), taken for the reason. */
const REASON_MAX_LENGTH = 1000

const props = defineProps<{
  /** The booking being corrected (one with an outcome); null -- the dialog is closed. */
  entry: AdminRosterEntry | null
  /** The correction is being sent. */
  loading: boolean
}>()

const emit = defineEmits<{
  submit: [correction: CorrectOutcomeRequest]
  close: []
}>()

const outcome = ref<SessionOutcome>('attended')
const reason = ref('')
const outcomeError = ref('')
const reasonError = ref('')

// Each opening starts from the booking as it stands.
watch(
  () => props.entry,
  (entry) => {
    if (!entry) return
    // An outcome this screen has no word for starts from the first one offered
    // (attended): the select shows it, and the reason is still required.
    outcome.value =
      entry.outcome != null && isSessionOutcome(entry.outcome) ? entry.outcome : 'attended'
    reason.value = ''
    outcomeError.value = ''
    reasonError.value = ''
  },
  { immediate: true },
)

// BE-336: a session corrected to "not billable" gives the person their money
// back, and it cannot be made billable again. A company's booking moved none of
// theirs, and without the payments option nobody has a balance to get it on.
// The roster does not say whether this booking was paid, hence "if".
const paymentsEnabled = consoleHasPayments()
const returnsMoney = computed(
  () =>
    paymentsEnabled &&
    props.entry?.segment === 'b2c' &&
    props.entry.outcome !== 'not_billable' &&
    outcome.value === 'not_billable',
)

const options = computed(() =>
  SESSION_OUTCOMES.map((value) => ({
    value,
    label: t(`console.practices.detail.outcomes.value.${value}`),
  })),
)

function pick(value: string): void {
  if (isSessionOutcome(value)) outcome.value = value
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
// being sent the dialog cannot be left at all (see `dismissible` and the cancel
// button), so it asks nothing then.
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

.correction__warning {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-warning-bg);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-primary);
}

.correction__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-3);
}
</style>
