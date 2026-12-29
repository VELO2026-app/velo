<!--
  VELO Frontend -- ReportUserSheet (Master GROUPS P3, PROMPT №592; MULTI-select
  + styling fix batch PROMPT №609; full rebuild to measured values PROMPT №610)

  The report sheet (i18n:report.title) -- the report form (step D of the block flow,
  also reachable standalone from wherever a master wants to report a
  student). MULTI-select round-checkbox reasons (G12, owner-ruled) + an
  optional comment.

  POST /api/v1/reports { target_type: "user", target_id, reason }, where
  reason = every selected reason's label joined with ", ", plus " — <comment>"
  if a comment was entered. Composed client-side because the backend Report
  table has one free-text `reason` column, no separate category/comment
  split, and NO structured multi-reason support (recon #589: Report is
  USER|MASTER|PRACTICE + reason, nothing more) -- owner-parked as a
  separate future task, NOT started here. `reason` is capped at 2000 chars
  server-side (Navigator-verified); several reasons plus a long comment can
  exceed that, so submit is blocked with a clear message rather than
  silently truncating the master's own comment (REASON_MAX_LENGTH below).

  Duplicate handling: MEASURED (reports/service.py/router.py, read before
  writing this) -- a duplicate (same reporter+target) returns HTTP 200 with
  the EXISTING report, never a 409. Either way api.post() resolves without
  throwing, so there is nothing to special-case here; the success toast
  fires uniformly.

  Rebuild to `Report a user.svg` / `Report a user 2.svg` (PROMPT №610):
    - target-user card (TargetUserCard, shared with both block-flow
      VConfirmDialogs on MasterStudentProfileView -- owner Q9)
    - the reason band (i18n:report.reasonBand) as a full-width glass band,
      not coloured text
    - round 20x20 checkbox rows (multi-select unchanged, only the visual
      changed from VChip pills)
    - textarea: VTextarea defaults + the bordered-at-rest variant
    - support notice: --velo-warning-bg peach panel, NO icon (unlike the
      two block-flow dialogs, which DO carry a warning icon -- see those
      files)
    - cancel (i18n:ui.cancel; owner Q3, VBottomSheet's new opt-in cancelLabel)
      + send (i18n:common.submitSend)
      in one row, 39/61 width, --velo-primary / --velo-error fill
-->

<template>
  <VBottomSheet
    :open="open"
    :title="t('report.title')"
    compact-title
    :cancel-label="t('ui.cancel')"
    :save-label="t('common.submitSend')"
    :save-disabled="selectedReasons.size === 0"
    :dismissible="guard.dismissible.value"
    @save="onSend"
    @dismiss-attempt="guard.ask"
    @close="$emit('close')"
  >
    <TargetUserCard :name="studentName" :avatar-url="studentAvatarUrl" class="report-user__card" />

    <div class="report-user__reason-band">{{ t('report.reasonBand') }}</div>
    <div class="report-user__reasons">
      <button
        v-for="r in REASONS"
        :key="r"
        type="button"
        class="report-user__reason-row"
        role="checkbox"
        :aria-checked="selectedReasons.has(r)"
        @click="toggleReason(r)"
      >
        <span
          class="report-user__reason-mark"
          :class="{ 'report-user__reason-mark--on': selectedReasons.has(r) }"
        >
          <IconCheck v-if="selectedReasons.has(r)" class="report-user__reason-check" :size="12" />
        </span>
        <span class="report-user__reason-label">{{ t(`report.reasons.${r}`) }}</span>
      </button>
    </div>

    <VTextarea
      v-model="comment"
      kind="message"
      :placeholder="t('report.placeholder')"
      :rows="4"
      :error="tooLong"
      bordered-at-rest
      class="report-user__textarea"
    />

    <p class="report-user__note">{{ t('report.note') }}</p>
  </VBottomSheet>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VBottomSheet, VTextarea } from '@/components/ui'
import { IconCheck } from '@/components/icons'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import TargetUserCard from '@/components/shared/TargetUserCard.vue'
import { createReport } from '@/api/reports'
import { useToast } from '@/composables/useToast'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { extractApiError } from '@/composables/useApiError'
import { REASON_CODES, type ReportReasonCode } from '@/utils/reportReasons'

// tz-i18n (owner ruling: no locale literals in code): reasons are CODES --
// the selection Set and the backend payload carry codes, the visible labels
// come from report.reasons.*. The admin detail view decodes known codes back
// to localized labels; legacy records (free text) render verbatim.
// Codes themselves live in utils/reportReasons.ts (shared with the admin
// decoder).

const props = defineProps<{
  open: boolean
  studentId: string
  studentName: string
  studentAvatarUrl?: string | null
}>()

const emit = defineEmits<{ close: []; sent: [] }>()

const toast = useToast()

const REASONS = REASON_CODES

type ReasonCode = ReportReasonCode

// Backend cap (reports/schemas.py, Navigator-verified): reason: str =
// Field(min_length=1, max_length=2000). Several selected reasons joined
// with a long comment CAN exceed it -- said under the field and not sent,
// never silently truncated.
const REASON_MAX_LENGTH = 2000

const selectedReasons = ref<Set<ReasonCode>>(new Set())
const comment = ref('')

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      selectedReasons.value = new Set()
      comment.value = ''
    }
  },
)

// Typed reasons or a comment are unsaved edits: leaving asks first (FE-233).
const guard = useDiscardGuard({
  dirty: () => selectedReasons.value.size > 0 || comment.value.trim() !== '',
  onDiscard: () => emit('close'),
  open: () => props.open,
})

/** What a send would carry: the picked codes, then the comment. */
const reason = computed((): string => {
  const reasonList = Array.from(selectedReasons.value).join(', ')
  const trimmedComment = comment.value.trim()
  return trimmedComment ? `${reasonList} — ${trimmedComment}` : reasonList
})

const tooLong = computed((): string =>
  reason.value.length > REASON_MAX_LENGTH
    ? t('report.tooLong', { have: reason.value.length, max: REASON_MAX_LENGTH })
    : '',
)

function toggleReason(r: ReasonCode): void {
  const next = new Set(selectedReasons.value)
  if (next.has(r)) next.delete(r)
  else next.add(r)
  selectedReasons.value = next
}

async function onSend(): Promise<void> {
  if (selectedReasons.value.size === 0) return
  // The save button is in the sheet's header: the field may be off screen.
  if (tooLong.value) {
    toast.error(tooLong.value)
    return
  }
  try {
    await createReport({ target_type: 'user', target_id: props.studentId, reason: reason.value })
    toast.success(t('report.sent'))
    emit('sent')
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('report.sendFailed')))
  }
}
</script>

<style scoped>
.report-user__card {
  margin-bottom: var(--space-4);
}

/* Reason band (i18n:report.reasonBand) -- full-width glass band, not coloured text (measured). */
.report-user__reason-band {
  width: 100%;
  background: var(--velo-glass-blue-15);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  margin-bottom: var(--space-3);
}

/* Round 20x20 checkbox rows -- same mark recipe as VRadioGroup (circle +
   IconCheck), copied rather than reusing that component directly: this
   is MULTI-select (a Set), VRadioGroup is architecturally single-select
   (one modelValue). */
.report-user__reasons {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.report-user__reason-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
}

.report-user__reason-mark {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-full);
  border: 1.5px solid var(--velo-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--transition-fast);
}

.report-user__reason-mark--on {
  background: var(--velo-primary);
}

.report-user__reason-check {
  color: var(--velo-white);
}

.report-user__reason-label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

/* Textarea: VTextarea's own radius (--velo-radius-badge, 5px) and its
   `bordered-at-rest` variant (T24-18, PROMPT №639). The measured rx4.5
   override that used to sit here never applied: its comment was closed with
   "-->" (so the browser read the rule as comment text), and its selector
   `.report-user__textarea :deep(.v-textarea__field)` looks for a DESCENDANT,
   while the class lands on the <textarea> itself (inheritAttrs:false).
   FE-150 removed it pixel-neutral; --velo-radius-4-5 went with Gen-2. */

/* Support notice: peach panel, NO icon (measured -- unlike the two
   block-flow VConfirmDialogs, which DO carry a warning icon). Reuses
   --velo-warning-bg (40% opacity) rather than minting a near-duplicate
   token for the SVG's ~30% -- Navigator call, not re-litigated here. */
.report-user__note {
  width: 100%;
  background: var(--velo-warning-bg);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-peach-500);
  line-height: 1.5;
  margin: var(--space-3) 0 0;
}
</style>
