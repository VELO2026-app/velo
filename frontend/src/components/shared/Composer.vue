<!--
  VELO Frontend -- Composer (shared, PROMPT №740, track 2)

  ONE composer serving both DiaryComposer (diary entries) and ChatThreadScreen
  (DM messages). Extracted after the .tmp/composer-unification.html preview
  was approved by the owner -- this component IS what that preview showed,
  built for real: B38 (bubble spans full width, send control lives INSIDE it,
  not as an outside sibling) / B47 (placeholder is a caller-supplied string,
  wired per consumer) / B48 (the send control renders only once there is
  text -- v-if, not a disabled state) / B50 (solid white fill via the
  existing --velo-bg-card-solid token) / B40 (bounded growth + internal
  scroll, `growCap`, structural to this component; see below).

  PROMPT №741 (track 3) restored what track 2 left as an unused extension
  point: `growCap` is now WIRED by both wrappers from
  `useComposerGrowCap.ts` (the live visual-viewport signal), and the field
  also scrolls itself into view on focus via `useKeyboardFieldScroll`
  (chat had this through VTextarea before track 2 removed the wrap; diary
  never had it -- both get it now, DS-wide default, additive only). Neither
  of these touches `#app-bg` / AppFrame's freeze mechanism (BG-ROOT, closed,
  do not reopen) -- both read an EXISTING published signal
  (`useViewportGeometry.ts`'s `visibleHeight`) or call the browser's own
  `scrollIntoView`, no new viewport machinery.

  What it absorbs from the two call sites it replaces (recon №735):
  (a) `send` is a PROP (text) => Promise<{ok, error?}> -- no store/API import
      here at all; each consumer supplies its own persistence. OPTIMISTIC:
      the field clears and `sent` fires on hand-over; on a failed result the
      text returns to the (still empty) field and the error toasts -- the
      consumer shows the message as sending/failed itself (see onSend).
  (b) `draftKey` is OPTIONAL. Set -> localStorage-persisted draft (diary's
      behaviour; the per-account key, composables/diaryDeviceMemory.ts,
      lives in the DiaryComposer wrapper, not here). Unset -> no persistence
      at all -- chat drafts are NOT persisted, a deliberate decision, not an
      oversight (see the DONE report for why).
  (c) `composing-change` emits on focus/blur, unconditionally. DiaryFeedView
      depends on this from DiaryComposer; chat's wrapper simply does not
      listen to it. One emit, two consumers, one that uses it.
  (d) the viewport-aware autogrow diary had is NOT reproduced (track 3); what
      IS reproduced is the extensibility point (`growCap` as a prop, not a
      hardcoded formula) so track 3 can wire it in without touching this file
      again.

  `showDraftPreview` (diary-only, opt-in): when blurred with unsent text, show
  a single-line "start of the draft + ellipsis" instead of the placeholder --
  this is DiaryComposer's existing collapsed-preview behaviour (pre-dates this
  extraction, not one of B38/B47/B48/B50/B51, not shown in the approved
  preview). Preserved because nothing asked for its removal; off by default,
  chat does not use it.
-->

<template>
  <div
    class="composer"
    :class="{
      'composer--composing': composing,
      'composer--single': singleLine,
      'composer--inline-mic': inlineMic,
    }"
  >
    <div class="composer__field" @click="focusField">
      <!-- [voice input MVP] While a take owns the field, the panel stands in
           for the textarea (recording) and freezes the row (processing).
           Its stop disc sits where the send disc normally lives -- hence the
           send slot below is unmounted for the duration. Taps on the field
           never raise the keyboard here (focusField is guarded). -->
      <VoiceRecordingPanel
        v-if="voicePanelVisible"
        :state="voicePhase"
        :elapsed-sec="voiceElapsed"
        :compact="singleLine"
        @cancel="onVoiceCancel"
        @stop="onVoiceStop"
      />
      <textarea
        v-show="!showingPreview && !voiceActive"
        ref="inputEl"
        v-model="text"
        class="composer__input"
        :placeholder="placeholder"
        :aria-label="placeholder"
        rows="1"
        :maxlength="maxLength"
        :style="growCap != null ? { maxHeight: `${growCap}px` } : undefined"
        @input="autogrow"
        @focus="onTextareaFocus"
        @blur="onBlur"
      />
      <span v-if="showingPreview && !voiceActive" class="composer__preview">{{ previewText }}</span>

      <!-- [owner pass] The send control is ALWAYS rendered -- supersedes B48's
           v-if-while-empty: Telegram-style permanence. An empty tap is a
           no-op (onSend's canSend guard), never a send. B48's other half
           stands: no disabled mic/kb placeholder ever (T24-3).
           Voice takes are the one exception: the slot yields its position to
           the recording panel's stop disc for the duration. -->
      <div v-if="!voiceActive" class="composer__slot">
        <button
          type="button"
          class="composer__btn"
          :aria-label="t('common.submitSend')"
          :data-testid="sendTestId"
          @pointerdown.prevent
          @click="onSend"
        >
          <IconSend :size="20" />
        </button>
      </div>
    </div>

    <!-- [voice input MVP] The REAL mic (flag-gated via `voiceInput` --
         COMPOSER_VOICE_INPUT at the call sites): same Telegram-style disc,
         same empty-field-only rule as the old stub, now FUNCTIONAL.
         Tap-to-toggle: the tap starts a recording and the panel that replaces
         the field carries stop/cancel -- no hold, no slide, no second tap on
         this disc (it unmounts for the whole take). text.length === 0, not
         !canSend, on purpose: even a lone space unmounts it, per spec.
         v-if, not visibility: off (flag / text / active take) = zero
         reserved space. -->
    <button
      v-if="voiceInput && text.length === 0 && !voiceActive"
      type="button"
      class="composer__btn composer__btn--side"
      :aria-label="t('composer.voiceAria')"
      data-testid="voice-mic"
      @click="onMicTap"
    >
      <IconMic :size="20" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, nextTick, watch, onMounted } from 'vue'
import { IconSend, IconMic } from '@/components/icons'
import { useToast } from '@/composables/useToast'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'

// tz-i18n 2.2b: aria labels via chat.send/composer.voiceAria; recorder/
// transcription toasts via composer.* (fallbacks keep the storeErrors keys).
import { useVoiceRecorder, type VoiceTake } from '@/composables/useVoiceRecorder'
import { transcribeAudio } from '@/api/transcription'
import { charCount } from '@/utils/inputRules'
import { SILENCE_PEAK_THRESHOLD } from '@/utils/audio'
import { platform } from '@/platform'
import VoiceRecordingPanel from './VoiceRecordingPanel.vue'

export interface ComposerSendResult {
  ok: boolean
  error?: string
}

const props = withDefaults(
  defineProps<{
    placeholder: string
    maxLength?: number
    /** (a): the consumer's own persistence -- this component calls it and
     *  interprets the result, never a store/API of its own. */
    send: (text: string) => Promise<ComposerSendResult>
    /** (b): `set -> localStorage-persisted draft` under this exact key;
     *  `unset/null -> no persistence`. */
    draftKey?: string | null
    /** (d): px cap for the bounded-growth textarea. Undefined leaves the CSS
     *  token (--velo-textarea-autogrow-max) as the sole mechanism -- the
     *  extension point for a future viewport-derived value, not exercised
     *  by either consumer today. */
    growCap?: number
    /** Diary-only opt-in, see file banner. */
    showDraftPreview?: boolean
    /** Preserves the `chat-send` test hook without a caller needing to know
     *  this component's internal class names. */
    sendTestId?: string
    /** [voice input MVP, kill-switched by COMPOSER_VOICE_INPUT at the call
     *  sites] The REAL mic disc, outside the field where the old visual stub
     *  sat. Empty field only -- text.length === 0, so even a lone space
     *  unmounts it. False keeps the disc unmounted and every piece of voice
     *  machinery unreachable; consumers need no other change. */
    voiceInput?: boolean
    /** FE-303 (the diary's alt layout): the mic disc nests INSIDE the pill, left
     *  of the send disc, and the pill takes the design's 50 px band with 40 px
     *  discs. Off (the default): the mic sits outside, as everywhere else. */
    inlineMic?: boolean
  }>(),
  {
    maxLength: 4000,
    draftKey: null,
    showDraftPreview: false,
    voiceInput: false,
    inlineMic: false,
  },
)

const emit = defineEmits<{
  sent: []
  composingChange: [composing: boolean]
}>()

const toast = useToast()
// DS-wide default (VInput/VSelect/VTextarea already use it): scrolls the
// field into view once the keyboard settles. Merge-safe -- Vue fires this
// AND the component's own `onFocus` below, same pattern those components use.
const { onFieldFocus } = useKeyboardFieldScroll()

const text = ref('')
const composing = ref(false)
const inputEl = ref<HTMLTextAreaElement | null>(null)

// [owner pass] Capsule state: while the text is ONE line the field is a
// narrow, fully-round-ended pill; from the second line on it is the spacious
// 22px glass card. Measured (not newline-counted): a wrapped-only line is
// still "2 lines" to the eye, and scrollHeight is the truth the height
// itself already uses. See autogrow() for the threshold.
const singleLine = ref(true)

const canSend = computed(() => text.value.trim().length > 0)

// (b) draft persistence -- opt-in via draftKey, unchanged shape from the
// diary composer this replaces.
function loadDraft(): void {
  if (!props.draftKey) {
    text.value = ''
    return
  }
  try {
    text.value = localStorage.getItem(props.draftKey) ?? ''
  } catch {
    text.value = ''
  }
  void nextTick(autogrow)
}

watch(text, (val) => {
  if (!props.draftKey) return
  try {
    if (val) localStorage.setItem(props.draftKey, val)
    else localStorage.removeItem(props.draftKey)
  } catch {
    /* storage unavailable (private mode / quota) -- ignore, draft is best-effort */
  }
})

watch(() => props.draftKey, loadDraft)

onMounted(() => {
  loadDraft()
})

// Diary-only: collapsed single-line preview when blurred with unsent text.
// [voice input] A fresh transcript must stay VISIBLE and expanded: the take
// ends unfocused, which is exactly the preview's trigger -- without the
// suppression the dictated text would instantly hide behind a one-line
// ellipsized readout. The suppression lifts on the user's next real blur.
const suppressDraftPreview = ref(false)
const showingPreview = computed(
  () =>
    props.showDraftPreview &&
    !suppressDraftPreview.value &&
    !composing.value &&
    text.value.trim().length > 0,
)
const previewText = computed(() => text.value.replace(/\s*\n\s*/g, ' ').trim())

// [FE-9] The autogrow INLINE HEIGHT is session state, not persistent state.
// Left in the element across a blur (textarea v-show-hidden behind the
// preview span), it went stale: on re-focus the field showed the old
// multi-hundred-px height, the cap sliced a ~137px window at a half-line
// scroll offset (the "top empty line"), and the first keystroke re-grew the
// container from the full scrollHeight ("container big again after delete").
// Hide -> reset to the natural one-line height; show -> recompute from the
// LIVE layout (the element is back in flow, scrollHeight is real again) and
// park the scroll on the caret's end.
watch(showingPreview, (hidden) => {
  const el = inputEl.value
  if (!el) return
  if (hidden) {
    el.style.height = ''
    el.scrollTop = 0
    // The collapsed preview is a ONE-LINE readout by definition -- the pill
    // collapses back to the capsule regardless of how tall the full draft
    // measures; re-show runs autogrow() and restores the true state.
    singleLine.value = true
  } else {
    void nextTick(() => {
      autogrow()
      el.scrollTop = el.selectionStart === el.value.length ? el.scrollHeight : 0
    })
  }
})

function setComposing(on: boolean): void {
  if (composing.value === on) return
  composing.value = on
  emit('composingChange', on)
}

function onFocus(): void {
  setComposing(true)
}

// Composes this component's own composingChange with the DS-wide
// scroll-into-view default -- both run off the same native focus event.
function onTextareaFocus(e: FocusEvent): void {
  onFocus()
  onFieldFocus(e)
}

function onBlur(): void {
  suppressDraftPreview.value = false
  setComposing(false)
}

function focusField(): void {
  // A voice take owns the field: the keyboard must never rise over the
  // recording/busy panel (and a busy row must not look focusable).
  if (voiceActive.value) return
  if (composing.value) return
  // [FE-7] Optimistic composing: with unsent text the textarea is hidden
  // behind the collapsed preview span (v-show), and .focus() on a
  // display:none element is a silent no-op in WebKit -- the "keyboard stops
  // opening on the second tap once text exists" bug. Flipping composing
  // FIRST un-hides the field; the focus() one tick later then lands on a
  // visible element. If the programmatic focus is still refused, the field
  // is at least visible, so the user's next tap is a NATIVE focus.
  setComposing(true)
  void nextTick(() => inputEl.value?.focus())
}

// B40: bounded growth, then internal scroll -- the CSS max-height (either the
// `growCap` inline style or the --velo-textarea-autogrow-max token) is the
// cap; this only feeds the textarea's own scrollHeight into it.
// [FE-9] Caret-follow: when typing at the END of a long text (the common
// diary case), keep the caret's line inside the internal scroll window --
// browsers do this inconsistently for programmatically-resized textareas.
function autogrow(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
  // [owner pass] Capsule threshold: one measured line band is 44px (the
  // 44px min-height of the capsule's textarea, FE-249; the text itself is
  // ~29px: 16px @1.3 line-height + 8px padding), two lines ~58px. The 51px
  // cut sits between them with margin on both sides -- no font-metric
  // fragility, and it can never disagree with the height the same function
  // just set. The alt pill's textarea floor is 50px (FE-310): still under the
  // cut, and Composer.capsule.test.ts keeps it there. Empty field: stays true
  // (never flipped off).
  singleLine.value = el.scrollHeight < 51
  if (el.selectionStart === el.value.length) {
    el.scrollTop = el.scrollHeight
  }
}

// ---------------------------------------------------------------------------
// Voice input (transcription via our own backend, GT-41): the recorder composable
// owns capture + WAV encoding; THIS component owns the UX consequences --
// toasts (exact §2 texts), haptics, which surface shows what, and the one-way
// insertion of the transcript into its own (empty) field. With `voiceInput`
// false none of this is reachable: no mic disc, no panel, no fetch.
// ---------------------------------------------------------------------------

const {
  state: recorderState,
  elapsedSec: recorderElapsed,
  errorReason: recorderError,
  start: startRecorder,
  stop: stopRecorder,
  cancel: cancelRecorder,
} = useVoiceRecorder({ onAutoStop: (take) => void onVoiceTakeReady(take) })

/** The transcription round-trip: still part of "the take owns the field", so the
 * row stays frozen until the transcript lands or the error toast shows. */
const transcribing = ref(false)

/** True while a take owns the field: requesting/recording/encoding (recorder
 * state machine) plus the transcription request. Drives the panel, the
 * hidden textarea, the hidden send slot and the focusField guard. */
const voiceActive = computed(() => recorderState.value !== 'idle' || transcribing.value)

/** What the panel renders: live recording vs any processing-flavoured phase
 * (WAV encode and the transcription request both freeze the row). */
const voicePhase = computed<'recording' | 'processing'>(() =>
  recorderState.value === 'recording' ? 'recording' : 'processing',
)

/** The panel itself waits for an actual take: the transient `requesting`
 * phase (permission prompt) freezes the row WITHOUT showing a premature
 * transcribing label (i18n:voice.transcribing). */
const voicePanelVisible = computed(
  () =>
    recorderState.value === 'recording' ||
    recorderState.value === 'processing' ||
    transcribing.value,
)

const voiceElapsed = computed(() => recorderElapsed.value)

// [FE-9, voice] Same session-state contract as the preview collapse above,
// for the voice panel: while it replaces the textarea the inline height is
// meaningless (and would leak into the next compose), so reset; on return --
// usually WITH the fresh transcript already in `text` -- recompute from the
// live layout and park the scroll on the caret's end.
watch(voiceActive, (active) => {
  const el = inputEl.value
  if (!el) return
  if (active) {
    el.style.height = ''
    el.scrollTop = 0
    singleLine.value = true
  } else {
    void nextTick(() => {
      autogrow()
      el.scrollTop = el.selectionStart === el.value.length ? el.scrollHeight : 0
    })
  }
})

async function onMicTap(): Promise<void> {
  if (voiceActive.value) return
  // The keyboard must not hang over the recording panel: drop focus first.
  if (composing.value) {
    setComposing(false)
    inputEl.value?.blur()
  }
  await startRecorder()
  if (recorderState.value === 'recording') {
    platform.hapticFeedback('light')
    return
  }
  // Honest failure, exact texts from the error table.
  if (recorderError.value === 'permission') {
    toast.error(t('composer.micDenied'))
  } else {
    toast.error(t('composer.micUnavailable'))
  }
}

function onVoiceCancel(): void {
  if (recorderState.value !== 'recording') return
  cancelRecorder()
  // Silent by design: an aborted take is not an error and needs no toast.
}

async function onVoiceStop(): Promise<void> {
  if (recorderState.value !== 'recording') return
  if (recorderElapsed.value < 1) {
    cancelRecorder()
    toast.info(t('composer.tooShort'))
    return
  }
  // Freeze the row BEFORE the recorder unwinds: its state passes through
  // 'idle' for one tick on the way down, and without this the field would
  // flicker back to an empty one-line capsule mid-stop.
  transcribing.value = true
  try {
    await onVoiceTakeReady(await stopRecorder())
  } finally {
    transcribing.value = false
    // The textarea is back in layout WITH the transcript in it -- the first
    // honest moment to measure. Every autogrow during the take ran on a
    // display:none element (scrollHeight 0 -> garbage height). Expand to the
    // text's height here; the grow cap (inline max-height) bounds it with
    // internal scroll beyond.
    await nextTick()
    autogrow()
  }
}

/** A finished take: transcribe and land the text in THIS field. A silent
 * take (tap stop without speaking) or a null one (decode failure) never
 * reaches the network -- the field stays untouched and the failure is an
 * honest toast. Every other failure is likewise an honest toast; success
 * inserts as normal text so the draft watcher, canSend and the send disc all
 * react as if the user had typed it (no autofocus -- the keyboard must not
 * rise on its own). Sets/clears the transcribing freeze itself, so the
 * auto-stop path gets the same frozen row without a dip through idle. */
async function onVoiceTakeReady(take: VoiceTake | null): Promise<void> {
  transcribing.value = true
  try {
    if (!take || take.peak < SILENCE_PEAK_THRESHOLD) {
      // Nothing audible: the model would answer with an apologetic sentence
      // that used to land in the field as a fake transcript -- reject locally.
      platform.hapticNotification('error')
      toast.error(t('composer.notRecognized'))
      return
    }
    const result = await transcribeAudio(take.wav)
    if (result.ok && result.text) {
      text.value = result.text
      // Keep the transcript expanded and visible (see suppressDraftPreview).
      suppressDraftPreview.value = true
      platform.hapticNotification('success')
      // Height is deliberately NOT measured here: the textarea is still
      // hidden behind the panel until transcribing clears -- the caller's
      // finally measures the visible element instead.
    } else {
      // An ok response with no usable text is still a recognition failure.
      platform.hapticNotification('error')
      toast.error(result.error ?? t('composer.notRecognized'))
    }
  } finally {
    transcribing.value = false
  }
}

// OPTIMISTIC (owner decision): the field clears the moment the message is
// handed over -- the consumer shows it at once as "sending" -- and `sent`
// fires right then (the consumer scrolls to its new pending row). The field
// is never disabled meanwhile (iOS would drop the keyboard). On a failure the
// text comes back into the field -- unless the user has started typing
// something new -- and the error toasts; the consumer marks its own row as
// failed with a retry. An empty field makes a double tap a no-op by itself.
async function onSend(): Promise<void> {
  if (!canSend.value) return
  const body = text.value.trim()
  // Only a dictated text can be longer than the field takes (maxlength does not
  // apply to it): it stays in the field to be cut down, nothing is lost.
  const length = charCount(body)
  if (length > props.maxLength) {
    toast.error(t('common.fieldTooLong', { have: length, max: props.maxLength }))
    return
  }
  text.value = ''
  void nextTick(autogrow)
  const result = props.send(body)
  emit('sent')
  const { ok, error } = await result
  if (ok) return
  if (text.value.trim().length === 0) {
    text.value = body
    await nextTick()
    autogrow()
  }
  toast.error(error ?? t('storeErrors.diary.send'))
}

/** A retry from the consumer's own failed row went through: drop the text
 * Composer had put back, if the field still holds exactly that. */
function discardDraft(body: string): void {
  if (text.value.trim() !== body) return
  text.value = ''
  void nextTick(autogrow)
}

// FE-70: the dashboard's one-tap add-entry action needs the diary's
// composer to ENTER write mode on arrival. Exposing the existing focusField()
// (optimistic composing + focus, draft-preview un-hide) rather than a new
// focus path keeps the collapse/autogrow/preview behaviour singular.
defineExpose({ focus: focusField, discardDraft })
</script>

<style scoped>
.composer {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}

/* [Apple Liquid Glass, owner spec] Multi-layer glass -- NOT plain
   glassmorphism: translucent white surface + backdrop blur/saturate (on a
   ::before layer of its own -- the field itself never carries
   backdrop-filter on iOS WebKit, that shimmered), crisp top / soft bottom
   edge highlights, a floating drop shadow, and a separate ::after
   refraction sheen in soft-light. NOTHING animates on scroll: the glass is
   static, only the content moves under it. */
.composer__field {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  /* [voice stub] The field FLEXES (no longer width:100%): the outside side
     disc (mic stub) claims its own column to the right, the field takes
     everything else. Flag off -> no sibling -> full width, byte-identical
     to the pre-stub layout. */
  flex: 1;
  min-width: 0;
  min-height: var(--velo-size-50);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
  box-sizing: border-box;
  position: relative;
  /* Owns the ::before/::after layers (relative anchor) and their stacking
     context (translateZ) -- the frost child's z:-1 stays contained. */
  transform: translateZ(0);
  border: 1px solid var(--velo-frost-border);
  border-radius: var(--velo-radius-22);
  background: transparent;
  box-shadow: var(--velo-shadow-glass);
  cursor: text;
  /* [owner spec] Focus glow transition: box-shadow / border-color ONLY --
     non-layout properties, zero geometry change, zero layout shift.
     [owner pass] border-radius + padding joined in: the capsule <-> card
     swap (below) animates the same way, still non-composite-cheap and
     layout-stable -- the field's height never animates, only its shape. */
  transition:
    box-shadow 0.2s ease,
    border-color 0.2s ease,
    border-radius 0.25s ease,
    padding 0.25s ease;
}

/* [owner pass] ONE line = a slim CAPSULE: fully round ends (999px clamps to
   height/2 = a perfect semicircle on the 44px band) and a tight gut -- the
   left padding pushes the text clear of the round end, the right collapses
   so the send disc nests INTO the capsule's cap (Telegram's own collapsed
   bar). The band is genuinely SLIM now: 4px paddings + a 36px disc = 44px
   total (the multi-line card runs ~60px natural). From the second line the
   field is the spacious 22px card above -- driven by the measured
   singleLine state, not newline counting. Glass layers need no touch:
   ::before/::after inherit the radius, so the frost and the sheen follow
   the capsule on their own. */
.composer--single .composer__field {
  min-height: var(--velo-size-44);
  border-radius: var(--velo-radius-pill);
  padding: var(--space-1) var(--space-1) var(--space-1) var(--velo-gap-21);
}

/* [owner pass] The discs shrink with the CAPSULE -- scoped to the root's
   --single state so BOTH discs follow: the send disc inside the field AND
   the outside mic disc. 36px on the 44px band, disc centre on the cap's
   centre circle; the slot reservation follows the send disc (no width jump
   when the line count flips -- everything swaps together with the shape). */
.composer--single .composer__slot {
  width: 36px;
  height: 36px;
}

.composer--single .composer__btn {
  width: 36px;
  height: 36px;
}

/* Optical balance in the small disc: the 20px icon that reads right in the
   44px disc crowds the 36px one -- a hair smaller keeps the same weight. */
.composer--single .composer__btn svg {
  width: 18px;
  height: 18px;
}

/* FE-26 is not sacrificed for the slim look: the visible discs are 36px,
   but a -4px transparent skirt grows each TAPPABLE target back to 44px.
   The buttons are already position:relative (the z:1 glass fix), so the
   skirt is pure hit area -- no visuals, no layout. */
.composer--single .composer__btn::after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--space-1));
}

/* The frost layer: white 12% surface over blur(18) saturate(180). On its own
   child layer (z -1) so the field's text repaints never race the backdrop
   sampling -- the iOS-stable shape for glass over moving content. Its fill
   brightens with focus (below) -- transition lives here, on the base. */
.composer__field::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--velo-frost-bg);
  transition: background-color 0.2s ease;
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  z-index: -1;
}

/* The refraction sheen: a diagonal light gradient blended soft-light over
   the surface -- the highlight that reads as bent glass. */
.composer__field::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: linear-gradient(
    135deg,
    var(--velo-glass-white-35),
    var(--velo-glass-white-05) 45%,
    var(--velo-glass-white-18)
  );
  mix-blend-mode: soft-light;
}

/* [owner spec] FOCUS = the glass LIGHTS UP FROM INSIDE, not a ring: brighter
   rim (.7), the frost fill lifts 0.12 -> 0.16, the inset top highlight
   sharpens, a hairline white halo and a SOFT COLD glow breathe around the
   pill -- no bright blue border, no neon, no geometry change. */
.composer__field:focus-within {
  border-color: var(--velo-frost-border-active);
  box-shadow: var(--velo-write-shadow-active);
}

.composer__field:focus-within::before {
  background: var(--velo-frost-bg-active);
}

/* Accessibility, same language: keyboard navigation (:focus-visible) gets a
   TOUCH stronger glass -- a firmer hairline and a larger cool glow, still
   Liquid Glass, never a blue ring. :has() degrades gracefully: engines
   without it simply keep the :focus-within glow above. */
.composer__field:has(.composer__input:focus-visible) {
  box-shadow: var(--velo-write-shadow-focus);
}

/* [FE-9 kept verbatim below] The send slot lives INSIDE the field; the
   FIXED-PIXEL radius principle (no --radius-full capsule-growth) carries over
   to the 22px Liquid Glass radius above. The old displacement-recipe blocks
   (glass-defs, black frost dial, url() distortion) are retired in favour of
   the owner's Apple Liquid Glass spec at the top of this file. */

.composer__input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  /* [owner spec] No browser focus chrome on the textarea itself -- the glass
     field's :focus-within glow (above) IS the focus state, one surface, no
     double indication. */
  -webkit-appearance: none;
  appearance: none;
  resize: none;
  background: transparent;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  letter-spacing: 0.32px;
  line-height: 1.3;
  color: var(--velo-text-primary);
  /* [FE-33] Explicit caret colour: without it some engines fall back to a
     computed/inherit chain that renders the caret barely visible on the white
     field. Same token as the text -- dark enough to read at a glance. */
  caret-color: var(--velo-text-primary);
  padding: var(--space-2) 0;
  /* [FE-9] Vertical centring belongs to the FIELD, not the container: the
     field row is flex-end (the send button pins to the bottom edge at every
     height), which used to slam the one-line textarea DOWN -- placeholder
     sat 8px off the bottom with ~13px of dead air above (34px text band vs
     20.8px line). auto margins re-centre the text vertically in the band
     while flex-end keeps the button pinned; when the text grows past the
     band the margins collapse to 0 and the field fills as before. */
  margin: auto 0;
  /* [FE-9] No user text may break the geometry: unbreakable strings (a 2k
     "word", a pasted URL) used to force a horizontal scroll inside the field.
     Wrapping ANYWHERE keeps every glyph inside the column; pre-wrap preserves
     the author's own line breaks; overflow-x is hidden so nothing can ever
     stick out sideways. Vertical growth is capped (B40 below) -> internal
     scroll, never a taller container. */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: hidden;
  /* B40: bounded growth, then internal scroll -- token by default, `growCap`
     overrides via inline style (see template). */
  max-height: var(--velo-textarea-autogrow-max);
  overflow-y: auto;
  transition: color var(--transition-fast);
}

/* [FE-25] Readable placeholder token. Was --velo-text-primary + opacity 0.6
   (≈2.57:1 on the white composer bar) -- readable now, and one source of
   truth with VInput/VTextarea instead of a hand-rolled fade. */
.composer__input::placeholder {
  color: var(--velo-text-placeholder);
}

/* FE-249: the textarea is a tap target too. In the capsule it fills the whole
   44px band, over the field's 4px padding; the text stays centered (12px above
   it, 4px below, the rest of the band is the 44px floor). The paddings sum to
   the 16px of the base rule, so autogrow() reads the same text height. */
.composer--single .composer__input {
  min-height: var(--velo-size-44);
  margin-block: calc(-1 * var(--space-1));
  padding-block: calc(var(--space-2) + var(--space-1)) var(--space-1);
}

.composer__preview {
  flex: 1;
  min-width: 0;
  align-self: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  letter-spacing: 0.32px;
  color: var(--velo-text-primary);
  opacity: 0.85;
}

/* Fixed-width wrapper around the one action slot -- reserves the button's own
   footprint even when the button isn't rendered, so the row never jumps when
   it appears (B48). */
.composer__slot {
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  flex-shrink: 0;
}

.composer__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-full);
  cursor: pointer;
  background: var(--velo-nav-active-bg);
  color: var(--velo-on-accent);
  /* [Liquid Glass fix] position + z 1 lift the disc ABOVE the field's ::after
     soft-light sheen: a positioned pseudo paints over non-positioned
     children, and the white sheen was washing the slate disc out to
     "lost". It renders on top of the glass light now -- and clicks were never
     affected (::after is pointer-events: none). */
  position: relative;
  z-index: 1;
  transition:
    opacity var(--transition-fast),
    background var(--transition-fast);
}

.composer__btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.composer__btn:not(:disabled):hover {
  opacity: 0.85;
}

/* -- FE-303, the alt layout of the diary: the mic nests in the pill (Figma
   "Diary / Composer": a 50 px band, 40 px discs 8 px apart, 6 px from
   the right edge, the text in the Body role). The mic stays a sibling of the
   field; it is laid over the field's right end, and the textarea keeps clear
   of it. Only the diary asks for it (the `inlineMic` prop). -- */
.composer--inline-mic {
  position: relative;
}

/* FE-324: 16 px, not the design's 14 px Body role. iOS magnifies a focused field whose
   computed font size is below 16 px; in the Telegram webview that scaling pans the page (the
   header scrolls away, the pill runs past the right edge, the screen jumps while it settles).
   Same floor as EntryView's fields (VV-PAN). The collapsed preview keeps the size, so a draft
   does not change size on blur. */
.composer--inline-mic .composer__input,
.composer--inline-mic .composer__preview {
  font-size: var(--velo-fs-16);
  letter-spacing: 0;
}

.composer--inline-mic .composer__input {
  /* One 16 px line is 20.8 px; with 11 px above and below the text is 42.8 px tall, under
     the pill's 50 px floor. Two lines measure 63.6 px, over the 51 px that turns the capsule
     into the card. */
  padding-block: var(--velo-gap-11);
  /* the mic disc (40) and its gap to the send disc (8) */
  padding-right: calc(var(--velo-size-40) + var(--space-2));
}

.composer--inline-mic.composer--single .composer__field {
  min-height: var(--velo-size-50);
  padding: var(--velo-gap-5) var(--velo-gap-6) var(--velo-gap-5) var(--space-5);
}

.composer--inline-mic.composer--single .composer__slot,
.composer--inline-mic.composer--single .composer__btn {
  width: var(--velo-size-40);
  height: var(--velo-size-40);
}

/* FE-310: the textarea is a tap target (FE-249), so it fills the whole 50 px inside of the
   pill, over the field's 5 px paddings (the negative margin keeps the pill at its height).
   The text stays centred: 14 px above its 20.8 px line, the rest below (FE-324: the line of
   a 16 px text; it was 16 px above an 18 px one; now 0.6 px off the centre). The paddings
   keep the 22 px sum of the base rule above, so autogrow() reads the same text height: one
   line measures the 50 px floor (under its 51 px cut), two lines 63.6. */
.composer--inline-mic.composer--single .composer__input {
  min-height: var(--velo-size-50);
  margin-block: calc(-1 * var(--velo-gap-5));
  padding-block: calc(var(--velo-gap-11) + var(--velo-gap-5) - var(--velo-gap-2))
    calc(var(--velo-gap-11) - var(--velo-gap-5) + var(--velo-gap-2));
  align-self: center;
}

.composer--inline-mic.composer--single .composer__btn svg {
  width: 20px;
  height: 20px;
}

.composer--inline-mic .composer__btn--side {
  position: absolute;
  right: calc(var(--velo-gap-6) + var(--velo-size-40) + var(--space-2));
  bottom: var(--velo-gap-5);
}
</style>
