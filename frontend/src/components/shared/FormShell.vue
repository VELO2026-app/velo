<!--
  VELO Frontend -- FormShell (WARNING-9)

  Shared full-screen form shell used by CheckinView, FeedbackView, and ReflectionView.
  Extracts ~200 lines of identical CSS and layout structure.

  Layout:
    - Success screen (v-if submitted)
    - Form screen:
        - VHeader with back button
        - Practice info (emoji + name + meta)
        - Question (title + subtitle)
        - #selection slot  <- mood buttons / rating buttons
        - Comment textarea (v-model)
        - Actions (submit + optional skip)

  Slots:
    #selection          — mood or rating buttons
    #success-actions    — buttons shown on success screen
    #success-icon       -- success screen icon (defaults to successIcon emoji)
    #practice-meta      — meta line below practice name (date / i18n:user.screens.feedback.state.completed)

  Props:
    backLabel           — VHeader back label
    practice            — PracticeResponse | null
    practiceLoading     — boolean
    questionTitle       — main question text
    questionSubtitle    — subtitle below question
    comment             — v-model for textarea
    submitting          — loading state for submit button
    submitDisabled      — disable submit button
    submitLabel         — submit button text
    voiceInput          — voice dictation in the comment field (FE-305; off = the plain field);
                          the submit button is held while a take runs (FE-309)
    showSkip            — show the skip ghost button (i18n:common.skip)
    plainSkip           — no outline at rest on the skip button (FE-300)
    submitted           — show success screen instead of form
    successIcon         — emoji shown on success screen
    successTitle        — title on success screen
    successText         — body text on success screen

  Emits:
    back                — back button clicked
    submit              — submit button clicked
    skip                — skip button clicked
    update:comment      — textarea v-model
-->

<template>
  <!-- ===== SUCCESS SCREEN (shared full-bleed white takeover) ===== -->
  <ResultScreen v-if="submitted" :title="successTitle" :text="successText">
    <template #icon
      ><slot name="success-icon">{{ successIcon }}</slot></template
    >
    <template #actions><slot name="success-actions" /></template>
  </ResultScreen>

  <!-- ===== FORM SCREEN ===== -->
  <!-- Tap-to-dismiss keyboard is now app-global (useKeyboardDismiss, B1). -->
  <div v-else class="form-shell" :class="{ 'form-shell--plain-skip': plainSkip }">
    <!-- Header -->
    <VHeader show-back :back-label="backLabel" @back="emit('back')" />

    <div class="form-shell__body">
      <!-- Load failed: say so instead of rendering a form that cannot land. The
           sibling of the loader rung below -- it was missing, so a deep link whose
           practice fetch failed rendered a headerless form the backend would
           refuse (№444). Optional: a consumer that passes no loadError renders
           exactly as before. -->
      <VEmptyState
        v-if="loadError"
        icon="warning"
        :title="t('practice.loadFailed')"
        :description="loadError"
      >
        <VButton size="sm" @click="emit('retry')">{{ t('common.retry') }}</VButton>
      </VEmptyState>

      <template v-else>
        <!-- Practice info — the shared PracticeHeroCard, form variant (F-3). -->
        <PracticeHeroCard
          v-if="practice"
          variant="form"
          :title="cleanTitle"
          :direction="practice.direction"
        >
          <template #meta>
            <slot name="practice-meta">
              <span class="form-shell__practice-meta-cell">
                <!-- tz-i18n 2.2a: the whole phrase is one key with a name
                     param -- non-Russian locales assemble it differently
                     ("with {name}"), the instrumental-case fallback is the
                     hostFallback key. -->
                {{
                  t('shared.form.hostLine', {
                    name: practice.master_name ?? t('shared.form.hostFallback'),
                  })
                }}
              </span>
            </slot>
          </template>
        </PracticeHeroCard>
        <div v-else-if="practiceLoading" class="form-shell__loader">
          <VLoader />
        </div>

        <!-- Question -->
        <div class="form-shell__question">
          <h2>{{ questionTitle }}</h2>
          <p>{{ questionSubtitle }}</p>
        </div>

        <!-- Selection slot (mood buttons / rating buttons). Omitted entirely when
           no slot content is passed (ReflectionView) so there's no phantom gap;
           CheckinView/FeedbackView always pass it, so they render unchanged. -->
        <div v-if="$slots.selection" class="form-shell__selection">
          <slot name="selection" />
        </div>

        <!-- Comment textarea. @focus scrolls it above the soft keyboard once the
           keyboard settles (batch I — shared useKeyboardFieldScroll). With
           `voiceInput` the plate carries the mic (FE-305); the caller decides (the
           skin's layout and the `llm` option), off keeps the plain field. -->
        <VoiceCommentField
          v-if="voiceInput"
          v-model:voice-active="voiceBusy"
          class="ph-no-capture"
          :model-value="comment"
          :placeholder="t('shared.form.commentPlaceholder')"
          :maxlength="COMMENT_MAX_LENGTH"
          @focus="onFieldFocus"
          @update:model-value="emit('update:comment', $event)"
        />
        <VTextarea
          v-else
          class="ph-no-capture"
          :model-value="comment"
          :placeholder="t('shared.form.commentPlaceholder')"
          :rows="3"
          :maxlength="COMMENT_MAX_LENGTH"
          @focus="onFieldFocus"
          @update:model-value="emit('update:comment', $event)"
        />

        <!-- Actions -->
        <div class="form-shell__actions">
          <VButton
            variant="primary"
            size="lg"
            block
            :disabled="submitDisabled || voiceBusy"
            :loading="submitting"
            @click="emit('submit')"
          >
            {{ submitLabel }}
          </VButton>
          <p v-if="submitDisabled && disabledHint" class="form-shell__disabled-hint">
            {{ disabledHint }}
          </p>
          <VButton
            v-if="showSkip"
            variant="ghost"
            block
            class="form-shell__skip"
            @click="emit('skip')"
          >
            {{ t('common.skip') }}
          </VButton>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { VButton, VLoader, VTextarea, VEmptyState } from '@/components/ui'
import { VHeader } from '@/components/layout'

// tz-i18n 2.2a: load-failed state, host line and skip via shared.form.*/common.*.
import PracticeHeroCard from '@/components/shared/PracticeHeroCard.vue'
import ResultScreen from '@/components/shared/ResultScreen.vue'
import VoiceCommentField from '@/components/shared/VoiceCommentField.vue'
import { cleanPracticeTitle } from '@/utils/format'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import type { PracticeResponse } from '@/api/types'

/** The comment cap: the textarea's maxlength, and where a voice transcript stops appending. */
const COMMENT_MAX_LENGTH = 1000

// Lift the focused textarea above the soft keyboard after it settles (M5 shared
// composable). Bound to the textarea's @focus below.
const { onFieldFocus } = useKeyboardFieldScroll()

const props = defineProps<{
  backLabel: string
  practice: PracticeResponse | null
  practiceLoading: boolean
  /** Optional: the practice fetch failed. When set, the body renders an error
   *  rung with this message INSTEAD of the form -- a form whose practice never
   *  loaded cannot be submitted (the backend refuses it), so offering it wastes
   *  the user's time. Omit it and this shell renders exactly as it always has. */
  loadError?: string | null
  questionTitle: string
  questionSubtitle: string
  comment: string
  submitting: boolean
  submitDisabled: boolean
  /** Helper text shown right under the submit button when submitDisabled is true
   * (e.g. the check-in window-closed hint, i18n:user.screens.checkin.windowClosedHint). */
  disabledHint?: string
  submitLabel: string
  showSkip?: boolean
  /** Opt-in voice dictation in the comment field (FE-305): the mic disc sits in the plate,
   *  a take shows cancel, the recording dot with the stopwatch and the stop disc in one row.
   *  The caller gates it (CheckinView: the `alt` layout of the screen and the `llm` option);
   *  omitted = the plain field. */
  voiceInput?: boolean
  /** FE-300: draw no outline at rest on the skip button (the design's plain ghost button); the
   *  keyboard focus ring stays (FE-332). The comment field is not touched here: its rim at rest
   *  is the skin's field rim token (--velo-border-input-rest), so a skin that clears it leaves
   *  the field with its fill alone and the 2px ring on focus (FE-332, WCAG 1.4.11). The caller
   *  gates this one (CheckinView: the `alt` layout of the screen); omitted = the outline as
   *  ever. */
  plainSkip?: boolean
  submitted: boolean
  /** Optional: emoji string for the success screen. Prefer the #success-icon
   *  slot with a DS icon component (F-9). */
  successIcon?: string
  successTitle: string
  successText: string
}>()

const emit = defineEmits<{
  back: []
  submit: []
  skip: []
  retry: []
  'update:comment': [value: string]
}>()

// A voice take owns the comment field from the permission prompt to the transcript: sending the
// form then would drop the take (or send the comment without it), so the submit waits (FE-309).
const voiceBusy = ref(false)

// Title stripped of the live-broadcast suffix via the shared helper
// (cleanPracticeTitle): a live practice is already marked by the live badge
// (i18n:user.screens.userDashboard.liveBadge), so the parenthetical in the
// title is redundant. Covers both FormShell screens: check-in and feedback.
const cleanTitle = computed(() => (props.practice ? cleanPracticeTitle(props.practice.title) : ''))
</script>

<style scoped>
/* Success screen is the shared <ResultScreen> (full-bleed white takeover) —
   styles live there now. */

/* ===== Form screen ===== */
.form-shell {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.form-shell__body {
  flex: 1;
  display: flex;
  flex-direction: column;
  /* Horizontal screen padding is now distributed by MobileLayout
   * (--velo-screen-padding). Only the vertical padding is added here, so the
   * sides never get a double inset.
   * [FE-300] The design's grid: 25 between the blocks of the form, and 25 from
   * the back button to the first block. Between the pill and this box lie three
   * things this file does not own: the pill's 44px band (VBackButton: 4 under the
   * 36px pill), the header's 8px bottom padding (VHeader) and the 8px clearance
   * MobileLayout adds under the header island; the first block takes the remaining
   * 5. If any of the three changes, this number must follow: the gap from the pill to
   * the card is measured in the browser (the PR that set it lists the 320, 390 and
   * 402 measures), no unit test sees it. */
  padding: calc(var(--velo-gap-25) - var(--space-1) - var(--space-2) - var(--space-2)) 0
    var(--space-5);
  gap: var(--velo-gap-25);
}

/* Meta-cell for the #practice-meta slot (content from CheckinView / FeedbackView).
 * The practice card's own layout (paddings, icon, heading, meta grid) now comes
 * from the shared PracticeHeroCard variant="form" (F-3). Only the cell style
 * remains here: duplicated as scoped + :slotted so the class works both for the
 * slot's default content (FormShell scope) and for overrides from the views
 * (parent scope). */
.form-shell__practice-meta-cell,
:slotted(.form-shell__practice-meta-cell) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
}

.form-shell__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-4) 0;
}

/* Question — paddings and gap per Figma 2266:728 (card 336x87) */
.form-shell__question {
  text-align: center;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-gap-21) var(--space-4) var(--velo-gap-21);
}

.form-shell__question h2 {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin-bottom: var(--space-3);
}

.form-shell__question p {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* Selection slot wrapper */
.form-shell__selection {
  display: flex;
  justify-content: center;
}

/* Actions (FE-300: 10 between the buttons, the design's item gap) */
.form-shell__actions {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
  margin-top: auto;
}

/* [FE-300] Check-in of the alt layout draws the skip button without an outline at rest (the
   design's plain ghost button); the focus ring of the button stays (FE-332). The comment
   field's rim follows the skin's field rim token (FE-332 replaced the owner's ruling of 3.12
   that kept it: DSGN-44), so it is not drawn here. */
.form-shell--plain-skip .form-shell__skip {
  border-color: transparent;
}

.form-shell__disabled-hint {
  text-align: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin: calc(-1 * var(--space-2)) 0 0;
}
</style>
