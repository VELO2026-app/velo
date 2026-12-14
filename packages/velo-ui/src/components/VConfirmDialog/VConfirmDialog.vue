<!--
  @velo/ui -- VConfirmDialog Component (Phase B4.4; migrated FE-145 P6b --
  the modal family batch: VModal, VBottomSheet, VConfirmDialog)

  Confirmation dialog over the shared <VModal> canon (white sheet). Message +
  Cancel/Confirm buttons, danger variant, loading guard (overlay/cancel blocked
  while a request is in-flight). The guard is VModal's `dismissible=false`
  (FE-233): while `loading`, the scrim, Escape and the host's native Back
  button all leave the dialog standing, so the person cannot cancel under a
  request that is already on its way.

  Leaving without a button (scrim, Escape, the host's Back) counts as Cancel.
  A dialog whose Cancel button is itself a verdict passes `separateDismiss`:
  leaving then emits `dismiss`, and only the button emits `cancel` (FE-450).

  i18n seam (§7.2, cut by the move): the kit component renders its button
  labels PURE -- empty until `cancelLabel`/`confirmLabel` say something. The
  app barrel re-anchors the localized t('ui.cancel')/t('ui.confirm') defaults
  with a functional wrapper until P3 gives the kit its own i18n story (the
  VLoader/VModal pattern, pinned app-side by VConfirmDialog.localized.test.ts);
  the wrapper runs t() on every render, so the defaults still resolve at
  RENDER time -- a locale switch re-renders them.

  Caller attrs ride VModal's own §7.2 attrs-root merge: this component's
  single template root is the kit VModal, and fallthrough carries them into
  its explicit overlay binding (no inheritAttrs flip of its own needed).

  Usage:
    <VConfirmDialog
      :open="dlg.visible"
      :message="dlg.message"
      :confirm-label="dlg.confirmLabel"
      :cancel-label="dlg.cancelLabel"
      :danger="dlg.danger"
      :loading="dlg.loading"
      @confirm="dlg.onConfirm"
      @cancel="dlg.visible = false"
    />

  Optional `title` (Master GROUPS P3, PROMPT №592): a bold heading line above
  the message, for the two-part "title? / consequences." copy shape (e.g.
  block-confirm, report-offer). Omitted by every existing caller -- default
  empty, renders nothing extra, byte-identical to before this prop existed.
    <VConfirmDialog title="Block the user?" :message="..." ... />

  G6/G8 (PROMPT №609): `title`'s font-size stepped down from --text-xl (32px)
  to --text-lg (20px) so a two-word question fits one line -- affects every
  caller that actually passes a title (checked: 3 total across the app, not
  every VConfirmDialog instance, since most never set this prop).

  Optional `compactActions` (PROMPT №609, G10): renders both action buttons
  at size="sm" instead of the default "md", for a caller whose confirm
  label is long enough that "md" wraps the row onto two lines
  (MasterStudentProfileView's report-offer dialog:
  i18n:masterScreens.masterStudentProfile.toSupport +
  i18n:masterScreens.masterStudentProfile.notNow). Sizing-only fix, not a
  label change -- the row layout itself (flex, wrap-when-too-wide) is
  unchanged. Default false, every pre-existing caller renders
  byte-identically.

  Default SLOT (PROMPT №610, owner Q9): optional content rendered between
  `title` and `message` -- e.g. MasterStudentProfileView's TargetUserCard,
  which now appears in both this component's callers there AND in
  ReportUserSheet, all three built from the SAME shared card. Empty by
  default (no slot content passed = renders nothing), byte-identical to
  before for every caller that doesn't use it.

  Optional `warningPanel` (PROMPT №610, owner Q9): renders `message` inside
  a peach panel with a warning icon instead of plain centered text --
  reuses the SAME --velo-warning-bg recipe ReportUserSheet's own support
  notice uses, but WITH an icon (the report sheet's notice deliberately
  has none -- that difference is real, not an oversight, see both files).
  Default false, every pre-existing caller renders byte-identically.

  Optional `warningPanelIcon` (T24-15, PROMPT №634): the block-confirm and
  the block-CONFIRMATION dialogs look alike but the owner ruled them
  opposite -- the confirm keeps its icon (T24-13, just re-centred), the
  confirmation drops it entirely while keeping the peach panel + text.
  Only meaningful when `warningPanel` is true. Default true = byte-
  identical to every caller that predates this prop (icon was previously
  unconditional whenever warningPanel was on).

  Optional `cancelVariant` (T24-14/16/31, PROMPT №634): the owner's position-
  based button-colour rule for a five-modal batch -- LEFT (cancel) is BLUE,
  regardless of what the button does. VButton already has the `primary`/
  `danger` variants this needs; this prop just lets a caller pick one for
  cancel instead of the original hardcoded `ghost`. Default 'ghost' = byte-
  identical for every one of this component's ~20 OTHER callers, none of
  which this batch touches.

  Optional `titleStrong` (T24-28, PROMPT №634): a prop, not a caller-side
  `:deep()` override -- this component's root (via VModal) is Teleported,
  and a caller's `class` fallthrough does not reach a Teleported root (see
  VBottomSheet.vue's identical prop/reasoning). Applies the app-wide
  hairline-stroke faux-bold. Default false = byte-identical to before.
-->

<template>
  <VModal :open="open" :show-close="false" :dismissible="!loading" @close="leave">
    <h2
      v-if="title"
      class="v-confirm__title"
      :class="{ 'v-confirm__title--strong': titleStrong }"
      :data-velo-strong="titleStrong || undefined"
    >
      {{ title }}
    </h2>
    <slot />
    <div v-if="warningPanel" class="v-confirm__panel">
      <IconWarning v-if="warningPanelIcon" class="v-confirm__panel-icon" :size="20" />
      <p class="v-confirm__panel-text">{{ message }}</p>
    </div>
    <p v-else class="v-confirm__text">{{ message }}</p>
    <div class="v-confirm__actions" :data-velo-compact="compactActions || undefined">
      <VButton
        :variant="cancelVariant"
        :size="compactActions ? 'sm' : 'md'"
        :disabled="loading"
        @click="$emit('cancel')"
      >
        {{ cancelLabel }}
      </VButton>
      <VButton
        :variant="danger ? 'danger' : 'primary'"
        :size="compactActions ? 'sm' : 'md'"
        :loading="loading"
        @click="$emit('confirm')"
      >
        {{ confirmLabel }}
      </VButton>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import VModal from '../VModal'
import VButton from '../VButton'
import { IconWarning } from '../../icons'

// The i18n seam is the app barrel's wrapper (see the file header): the
// labels here are pure prop copy, and the wrapper's render-time t() keeps
// the tz-i18n 1.3 locale-switch re-render contract.

const props = withDefaults(
  defineProps<{
    open: boolean
    /** Optional bold heading above `message` (P3, PROMPT №592). Omit for the
     *  original single-paragraph shape every pre-existing caller still uses. */
    title?: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
    danger?: boolean
    loading?: boolean
    /** Sizing-only fix for a long confirm label (PROMPT №609, G10) -- see
     *  the file header. Default false = byte-identical to before. */
    compactActions?: boolean
    /** Peach warning panel + icon around `message` (PROMPT №610, owner Q9)
     *  -- see the file header. Default false = byte-identical to before. */
    warningPanel?: boolean
    /** Show the warning icon inside the panel (T24-15, PROMPT №634) -- see
     *  the file header. Default true = byte-identical to before this prop
     *  existed. */
    warningPanelIcon?: boolean
    /** Cancel button's VButton variant (T24-14/16/31, PROMPT №634) -- see
     *  the file header. Default 'ghost' = byte-identical to before. */
    cancelVariant?: 'ghost' | 'primary' | 'danger'
    /** Hairline-stroke title weight (T24-28, PROMPT №634) -- see the file
     *  header. Default false = byte-identical to before. */
    titleStrong?: boolean
    /** Leaving without a button emits `dismiss`, not `cancel` -- for a dialog
     *  whose Cancel button does something (see the file header). */
    separateDismiss?: boolean
  }>(),
  {
    title: '',
    danger: false,
    loading: false,
    compactActions: false,
    warningPanel: false,
    warningPanelIcon: true,
    cancelVariant: 'ghost',
    titleStrong: false,
    separateDismiss: false,
  },
)

const emit = defineEmits<{
  confirm: []
  cancel: []
  /** Left without a button, with `separateDismiss`. */
  dismiss: []
}>()

/** The scrim, Escape or the host's Back asked the dialog to close. */
function leave(): void {
  if (props.separateDismiss) emit('dismiss')
  else emit('cancel')
}
</script>

<style scoped>
/* The message quotes text the user typed (a group, a school or a person's name, an email). A
   word with no break wraps inside the dialog instead of panning it sideways (FE-340). */
.v-confirm__text,
.v-confirm__panel-text {
  overflow-wrap: anywhere;
}

/* Mirrors VBottomSheet's .v-sheet__title exactly -- same heading token
   recipe across the app's two confirm/sheet primitives. Stepped down to
   --text-lg (PROMPT №609, G6/G8) so a two-word title question fits one
   line -- was --text-xl. */
.v-confirm__title {
  font-family: var(--font-heading);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  text-align: center;
  letter-spacing: 0.02em;
  margin: 0 0 var(--space-2);
}

/* T24-28 (PROMPT №634) -- see the file header for why this is a prop-driven
   class, not a caller-supplied :deep() override. */
.v-confirm__title--strong {
  -webkit-text-stroke: var(--velo-text-stroke-strong) currentColor;
}

.v-confirm__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  text-align: center;
  line-height: 1.5;
  margin: 0 0 var(--space-4);
}

/* warningPanel (PROMPT №610, owner Q9): SAME peach recipe as
   ReportUserSheet's own support notice (--velo-warning-bg, --radius-md,
   --velo-peach-500 text), WITH an icon -- the report sheet deliberately
   has none, this is the real, kept difference between the two. */
.v-confirm__panel {
  display: flex;
  /* T24-13 (PROMPT №634): icon centred against the paragraph, not pinned to
     its top line -- was flex-start + a 2px nudge on the icon below. */
  align-items: center;
  gap: var(--space-2);
  background: var(--velo-warning-bg);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  margin: 0 0 var(--space-4);
}

.v-confirm__panel-icon {
  flex-shrink: 0;
  color: var(--velo-peach-500);
}

.v-confirm__panel-text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-peach-500);
  text-align: left;
  /* T24-17/T24-30 (PROMPT №634): measured from the owner's SVG -- a 17px
     line box at the 14px (--text-xs) body size, not the generic 1.5 ratio
     (21px) every other paragraph in this file uses. */
  line-height: 17px;
  margin: 0;
}

.v-confirm__actions {
  display: flex;
  /* Wrap only when the buttons' real content width doesn't fit the row (bug
     4, PROMPT №408) -- a global flex-direction: column would restack every
     caller of this component (7 today), including short pairs that fit fine. */
  flex-wrap: wrap;
  gap: var(--space-3);
}

.v-confirm__actions > * {
  /* flex-basis: auto (was `flex: 1` = 0%) so a button's real content size
     counts toward the wrap decision above -- basis:0% hides it entirely from
     the wrap algorithm (bug 6b below). */
  flex: 1 1 auto;
}
</style>
