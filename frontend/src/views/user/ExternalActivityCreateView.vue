<!--
  VELO Frontend -- ExternalActivityCreateView (FE-70 / BE-27, name hints FE-77)

  Hand-entry screen for an activity that happened OUTSIDE velo (a home
  meditation, a massage, a dance class). Reached from the dashboard's
  quick-access block (i18n:user.screens.userDashboard.quickAccess.title) ->
  its add-activity item (i18n:user.screens.userDashboard.quickAccess.addActivity).
  NOT a FormShell form: the shared
  shell is built around a practice card + one question, while this screen is
  a plain fill-route column (own header, scrolling body, floating save pill).

  Owner amendments (2026-09-10):
    - The save control (i18n:ui.save) is a FLOATING GLASS PILL -- the diary
      composer's Liquid
      Glass recipe hovering over the scrolling body (the body reserves the
      bottom clearance), not an in-flow footer bar. While the soft keyboard
      is open the pill steps into the column as its last row (FE-261), so
      the scroll region ends above it and a focused field is revealed
      clear of the pill instead of under it;
    - required seals hug their field's right edge (FE-80 product correction,
      supersedes the 2026-09-10 screen-edge hang): 22px marker + --space-1
      gap into the 33px layout padding, clear of the screen edge; fields
      keep the full rail;
    - the header carries no right-hand "..." placeholder;
    - the mood-after block
      (i18n:user.screens.externalActivityCreate.section.moodAfter) is the
      FE-85 unified MoodSlider (PM-9
      branch 1, owner 2026-10-12): the same 1..10 deck as Check-in/Feedback,
      gated
      by EXTERNAL_ACTIVITY_MOOD_HIDDEN in utils/constants.ts -- ONE flag
      also drives the feed card's «· N/10» suffix.

  Everything a person TYPES here deliberately starts EMPTY: no prefilled
  "now", no draft text -- an autofill would invent a plausible-but-wrong
  diary entry. The mood scale is the one exception: it opens on the VISIBLE
  MOOD_SCALE_DEFAULT_SCORE (5, i18n:mood.neutral), the same untouched-form
  canon
  as Check-in/Feedback -- a default the person can see is an answer they
  can correct, not a fabricated one.

  Submit is the real POST /api/v1/diary/external-activities through
  diaryStore.submitExternalActivity; the store refreshes the feed (the
  backend writes the activity and its diary event in one transaction), the
  view only toasts and navigates. Field-level 422s bind to their controls --
  the backend answers with SEVERAL at once on purpose.
-->

<template>
  <div class="ea">
    <header class="ea__header">
      <VBackButton
        :aria-label="t('user.screens.externalActivityCreate.backAria')"
        @click="goBack"
      />
      <h1 class="ea__title">{{ t('user.screens.externalActivityCreate.title') }}</h1>
    </header>

    <div ref="bodyEl" class="ea__body">
      <!-- Required-fields legend: HIDDEN for now (owner 2026-10-01) -- the
           section-title asterisk reads without an explanation. Restore the
           block below when an explanation is needed again. -->
      <!--
      <div class="ea__legend">
        <IconRequired class="ea__legend-seal" :size="22" />
        <span>— {{ t('ui.legendRequired') }}</span>
      </div>
      -->

      <!-- ================= When-the-event-occurred section (i18n:user.screens.externalActivityCreate.section.when) ================= -->
      <section class="ea__section">
        <h2 class="velo-section-title">
          {{ t('user.screens.externalActivityCreate.section.when') }}<span class="ea__req">*</span>
        </h2>

        <div class="ea__field" data-field="date">
          <button
            type="button"
            class="ea__picker velo-field-trigger"
            :class="{ 'ea__picker--empty': !date }"
            :aria-invalid="!!errors.date || undefined"
            :aria-describedby="errors.date ? 'err-date' : undefined"
            @click="openDate"
          >
            {{ date ? dateDisplay : t('ui.pickerDate') }}
          </button>
          <VFieldError id="err-date" :message="errors.date" />
        </div>

        <div class="ea__field" data-field="time">
          <button
            type="button"
            class="ea__picker velo-field-trigger"
            :class="{ 'ea__picker--empty': !time }"
            :aria-invalid="!!(errors.time || errors.future) || undefined"
            :aria-describedby="errors.time || errors.future ? 'err-time' : undefined"
            @click="openTime"
          >
            {{ time || t('ui.pickerTime') }}
          </button>
          <VFieldError id="err-time" :message="errors.time || errors.future" />
        </div>
      </section>

      <!-- ================= Activity choice section (i18n:user.screens.externalActivityCreate.section.activity) ================= -->
      <section class="ea__section">
        <h2 class="velo-section-title">
          {{ t('user.screens.externalActivityCreate.section.activity')
          }}<span class="ea__req">*</span>
        </h2>

        <div class="ea__activity" data-field="activity">
          <div class="ea__chips">
            <VChip
              v-for="opt in ACTIVITY_OPTIONS"
              :key="opt.value"
              class="ea__chip"
              size="md"
              clickable
              :active="selectedActivity === opt.value"
              :aria-pressed="selectedActivity === opt.value"
              @click="selectActivity(opt.value)"
            >
              {{ opt.label }}
            </VChip>
            <!-- The committed custom variant: its OWN text on the board with
                 an × to remove it (owner 2026-09-14: one custom chip at a
                 time -- while it is on the board the input is unavailable;
                 removing the chip brings the input back). -->
            <span v-if="customChip" class="ea__chip ea__chip--custom">
              {{ customChip }}
              <button
                type="button"
                class="ea__chip-remove"
                :aria-label="t('user.screens.externalActivityCreate.custom.remove')"
                @click="removeCustomChip"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </span>
          </div>

          <!-- FE-77 / BE-37: the person's OWN past custom names, served by the
               backend most-recent-first (at most eight). A tap only FILLS the
               input below -- the commit stays the person's own act, same as
               typing. There is NO × on these chips: the backend has no
               deletion and the owner ruled hints are not removable. An empty
               list is the normal «never used custom» state -- the whole row
               stays away, the field alone is a complete screen. -->
          <div v-if="myNames.length > 0" class="ea__mine" data-field="mine">
            <span class="ea__mine-caption">
              {{ t('user.screens.externalActivityCreate.mine.caption') }}
            </span>
            <div class="ea__mine-chips">
              <VChip
                v-for="name in myNames"
                :key="name"
                class="ea__mine-chip"
                size="md"
                clickable
                @click="applyMyName(name)"
              >
                {{ name }}
              </VChip>
            </div>
          </div>

          <div
            class="ea__custom"
            data-field="custom"
            :class="{ 'ea__custom--error': !!errors.custom }"
          >
            <input
              ref="customInputEl"
              v-model="customInput"
              class="ea__custom-input"
              type="text"
              :placeholder="t('practice.customVariant')"
              :maxlength="CUSTOM_NAME_MAX"
              :aria-label="t('user.screens.externalActivityCreate.custom.title')"
              :aria-invalid="!!errors.custom || undefined"
              :aria-describedby="errors.custom ? 'err-custom' : undefined"
              :disabled="!!customChip"
              @focus="onFieldFocus"
              @input="onCustomInput"
              @keydown.enter.prevent="commitCustom"
            />
            <button
              type="button"
              class="ea__custom-commit velo-tap-target"
              :aria-label="t('user.screens.externalActivityCreate.custom.pick')"
              :disabled="!!customChip"
              @click="commitCustom"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 17L17 7" />
                <path d="M8 7h9v9" />
              </svg>
            </button>
          </div>
          <VFieldError id="err-custom" :message="errors.custom" />
        </div>
        <VFieldError id="err-activity" :message="errors.activity" />
      </section>

      <!-- ================= Mood-after section (i18n:user.screens.externalActivityCreate.section.moodAfter) =================
           The FE-85 unified 1..10 scale -- the same MoodSlider deck as
           Check-in/Feedback (PM-9 branch 1 + the owner's unification
           ruling, 2026-10-12; the three-button 2/6/9 picker is gone).
           Untouched it stands on the visible DEFAULT_SCORE (5, the neutral
           label i18n:mood.neutral);
           the exact number travels to the backend as `mood`. The error
           span is not client validation -- it is the only sink for a
           backend mood 422 (contract drift), which no interaction on this
           screen can otherwise produce. -->
      <section v-if="!EXTERNAL_ACTIVITY_MOOD_HIDDEN" class="ea__section">
        <h2 class="velo-section-title">
          {{ t('user.screens.externalActivityCreate.section.moodAfter') }}
        </h2>

        <div class="ea__state-block" data-field="state">
          <MoodSlider
            v-model="moodScore"
            :aria-label="t('user.screens.externalActivityCreate.moodAria')"
            :disabled="diaryStore.externalActivitySubmitting"
          />
        </div>
        <VFieldError id="err-state" :message="errors.state" />
      </section>

      <!-- ================= Thoughts section (i18n:user.screens.externalActivityCreate.section.thoughts) ================= -->
      <section class="ea__section">
        <h2 class="velo-section-title">
          {{ t('user.screens.externalActivityCreate.section.thoughts') }}
        </h2>
        <div class="ea__thoughts" data-field="thoughts">
          <VoiceTextarea
            :label="t('user.screens.externalActivityCreate.thoughts.label')"
            hide-label
            :rows="5"
            :maxlength="THOUGHTS_MAX"
            :error="errors.thoughts"
            :model-value="thoughts"
            :placeholder="THOUGHTS_PLACEHOLDER"
            :voice-input="TEXTAREA_VOICE_INPUT"
            @update:model-value="onThoughtsInput"
          />
        </div>
      </section>
    </div>

    <!-- Floating glass save pill (owner 2026-09-10): the diary composer's
         Liquid Glass recipe -- an overlay hovering OVER the scrolling body,
         not an in-flow bar. The body reserves bottom clearance, so the pill
         never covers the last field. -->
    <div class="ea__save-wrap">
      <button
        type="button"
        class="ea__save"
        :disabled="diaryStore.externalActivitySubmitting"
        @click="onSubmit"
      >
        <span
          v-if="diaryStore.externalActivitySubmitting"
          class="ea__save-spinner"
          aria-hidden="true"
        />
        <span class="ea__save-label">{{ t('ui.save') }}</span>
      </button>
    </div>

    <DatePickerSheet
      :open="showDate"
      :model-value="date"
      :max="todayIso"
      :title="t('user.screens.externalActivityCreate.fields.date')"
      @update:model-value="onDatePicked"
      @close="showDate = false"
    />
    <TimePickerSheet
      :open="showTime"
      :model-value="time"
      :title="t('user.screens.externalActivityCreate.fields.time')"
      @update:model-value="onTimePicked"
      @close="showTime = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { DateTime } from 'luxon'
import { VBackButton, VChip, VFieldError } from '@/components/ui'
import DatePickerSheet from '@/components/shared/DatePickerSheet.vue'
import TimePickerSheet from '@/components/shared/TimePickerSheet.vue'
import MoodSlider from '@/components/shared/MoodSlider.vue'
import VoiceTextarea from '@/components/shared/VoiceTextarea.vue'
import { getExternalActivityCustomNames } from '@/api/diary'
import { useDiaryStore, type ExternalActivityFieldErrors } from '@/stores/diary'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { EXTERNAL_ACTIVITY_MOOD_HIDDEN, TEXTAREA_VOICE_INPUT } from '@/utils/constants'
import { MOOD_SCALE_DEFAULT_SCORE } from '@/utils/moodScale'
import { formatShortDate } from '@/utils/format'
import { focusPressedTrigger } from '@/utils/focusPressedTrigger'
import type { ExternalActivityType } from '@/api/types'

const router = useRouter()
const diaryStore = useDiaryStore()
const toast = useToast()
const timezone = useViewerTimezone()
// Keyboard-aware reveal of the custom-variant input. The thoughts field
// (VoiceTextarea -> the kit's VTextarea) binds the same seam on its own.
const { onFieldFocus } = useKeyboardFieldScroll()

// -- Closed option sets --------------------------------------------------------
// The values ARE the backend enum (generated ExternalActivityType), so the
// "UI key -> backend enum" adapter the task doc planned is this table itself:
// one place to read, nothing to drift.
const ACTIVITY_OPTIONS: ReadonlyArray<{ value: ExternalActivityType; label: string }> = [
  { value: 'vocal', label: t('user.screens.externalActivityCreate.activity.vocal') },
  { value: 'nail_standing', label: t('user.screens.externalActivityCreate.activity.nailStanding') },
  { value: 'meditation', label: t('user.screens.externalActivityCreate.activity.meditation') },
  { value: 'massage', label: t('user.screens.externalActivityCreate.activity.massage') },
  { value: 'yoga', label: t('user.screens.externalActivityCreate.activity.yoga') },
  { value: 'dance', label: t('user.screens.externalActivityCreate.activity.dance') },
]

// The mood-after section (i18n:user.screens.externalActivityCreate.section.moodAfter)
// is the FE-85 unified MoodSlider (PM-9 branch 1 + the
// owner's unification ruling, 2026-10-12) -- the same deck as
// Check-in/Feedback. Untouched it stands on the VISIBLE default (5,
// the neutral label i18n:mood.neutral),
// the untouched-form canon of those screens; the exact number
// travels to the backend as `mood`. The flag in utils/constants.ts remains
// the one switch shared with the feed card's «· N/10» suffix.

// Backend contract caps (CreateExternalActivityRequest): custom name <= 120,
// thoughts <= 10000. Enforced here so a 422 length error is unreachable.
const CUSTOM_NAME_MAX = 120
const THOUGHTS_MAX = 10000
const THOUGHTS_PLACEHOLDER = t('user.screens.externalActivityCreate.thoughts.hint')

// -- Draft: everything empty at start (no prefilled now / default state) ------
const date = ref('') // YYYY-MM-DD, the viewer's own calendar
const time = ref('') // HH:mm
const selectedActivity = ref<ExternalActivityType | null>(null)
// The custom text stays an editable draft while typing; the arrow/Enter
// commits it onto the board as a chip (customChip) and clears the draft.
// Preset selection or the chip's × removes the chip.
const customInput = ref('')
// FE-70 owner rule 2026-09-14: the committed custom chip text -- null means
// no custom chip is on the board (the input is available again).
const customChip = ref<string | null>(null)
// The input element itself -- a suggestion tap (applyMyName) focuses it, the
// same "move the person to the next act" job focusFirstError does.
const customInputEl = ref<HTMLInputElement | null>(null)
const moodScore = ref(MOOD_SCALE_DEFAULT_SCORE)
const thoughts = ref('')

// -- FE-77 / BE-37: the person's own past custom names -----------------------
// The backend serves them most-recent-first, at most eight, case-folded.
// EMPTY is the normal «never used custom» state (the row simply does not
// render); any failure -- 401 is the only coded one, and the client handles
// it globally -- leaves the hints off the same way: suggestions are a
// courtesy and must never break or block the form.
const myNames = ref<string[]>([])

onMounted(() => {
  getExternalActivityCustomNames()
    .then((response) => {
      myNames.value = response.items
    })
    .catch(() => {
      // Hints stay away; the form is fully usable without them.
    })
})

const errors = ref({
  date: '',
  time: '',
  future: '',
  activity: '',
  custom: '',
  state: '',
  thoughts: '',
})

const showDate = ref(false)
const showTime = ref(false)

function openDate(event: MouseEvent): void {
  focusPressedTrigger(event)
  showDate.value = true
}

function openTime(event: MouseEvent): void {
  focusPressedTrigger(event)
  showTime.value = true
}
const bodyEl = ref<HTMLElement | null>(null)

// Every clock in this screen runs in the PROFILE timezone: a browser-local
// "today" would hand a (+tz) user their own tomorrow as pickable.
const zone = computed(() => timezone.value ?? 'UTC')
const todayIso = computed(() => DateTime.now().setZone(zone.value).toISODate() ?? '')

// Friendly date for the trigger field, e.g. a short month-day date plus the
// year -- the same recipe
// CreatePracticeView's own date trigger uses.
const dateDisplay = computed((): string =>
  date.value ? `${formatShortDate(`${date.value}T12:00:00`)} ${date.value.slice(0, 4)}` : '',
)

function clearError(key: keyof typeof errors.value): void {
  errors.value[key] = ''
}

function onDatePicked(value: string): void {
  date.value = value
  clearError('date')
  clearError('future')
}

function onTimePicked(value: string): void {
  time.value = value
  clearError('time')
  clearError('future')
}

function selectActivity(value: ExternalActivityType): void {
  selectedActivity.value = value
  // A preset choice replaces the custom chip entirely (single-select board).
  customChip.value = null
  clearError('activity')
  clearError('custom')
}

function onCustomInput(): void {
  if (customInput.value.trim().length > 0) clearError('custom')
}

// Typing alone never selects «custom»: the choice is an explicit commit -- the
// arrow button or Enter on a non-empty value. The commit puts the variant's
// OWN text on the chip board (with its ×), clears the input, and hides the
// input: one custom chip at a time, the next one only after removing it.
function commitCustom(): void {
  const name = customInput.value.trim()
  if (name.length === 0) {
    errors.value.custom = t('practice.customVariant')
    return
  }
  customChip.value = name
  customInput.value = ''
  selectedActivity.value = 'custom'
  clearError('custom')
  clearError('activity')
}

// The chip's ×: removes the custom variant from the board and returns the
// input -- only then can a new custom variant be added.
function removeCustomChip(): void {
  customChip.value = null
  selectedActivity.value = null
  clearError('custom')
  clearError('activity')
}

// FE-77: a mine-hint tap (i18n:user.screens.externalActivityCreate.mine.caption)
// is ONE keystroke's worth of help, not a choice.
// It puts the name into the input as an EDITABLE DRAFT -- the commit (arrow /
// Enter) stays the person's own act, exactly like typed text. If a custom
// chip is already on the board it comes off first (the same as its ×): the
// single-select board must be free before the field can hold a draft.
function applyMyName(name: string): void {
  if (customChip.value !== null) removeCustomChip()
  customInput.value = name
  clearError('custom')
  customInputEl.value?.focus()
}

function onThoughtsInput(value: string): void {
  thoughts.value = value
  clearError('thoughts')
}

// Timestamp in the PROFILE timezone (never the browser's), offset-aware --
// exactly what the backend's occurred_at expects.
function occurredAt(): DateTime | null {
  if (!date.value || !time.value) return null
  const ts = DateTime.fromISO(`${date.value}T${time.value}`, { zone: zone.value })
  return ts.isValid ? ts : null
}

// The scroll/focus order of the invalid-submit pass. The future-timestamp
// error rides the time field -- the finer of the two controls to fix.
const FIELD_ORDER = ['date', 'time', 'activity', 'custom', 'state', 'thoughts'] as const

function fieldHasError(key: (typeof FIELD_ORDER)[number]): boolean {
  if (key === 'time') return errors.value.time !== '' || errors.value.future !== ''
  return errors.value[key] !== ''
}

function validate(): boolean {
  errors.value.date = date.value ? '' : t('ui.pickerChooseDate')
  errors.value.time = time.value ? '' : t('user.screens.externalActivityCreate.picker.time')
  errors.value.activity = selectedActivity.value
    ? ''
    : t('user.screens.externalActivityCreate.picker.activity')
  errors.value.custom =
    selectedActivity.value === 'custom' && customChip.value === null
      ? t('practice.customVariant')
      : ''
  // The mood never blocks: the slider stands on the visible default, so
  // errors.state exists only as the sink for a backend mood 422
  // (applyFieldErrors) -- no interaction on this screen can set it.
  errors.value.future = ''
  const ts = occurredAt()
  if (ts && ts > DateTime.now()) {
    errors.value.future = t('user.screens.externalActivityCreate.validation.future')
  }
  return !FIELD_ORDER.some(fieldHasError)
}

// Invalid submit: every error is set at once, the body scrolls to the first
// one and its control takes focus. The legend stays a legend, the entered
// values survive.
function focusFirstError(): void {
  for (const key of FIELD_ORDER) {
    if (!fieldHasError(key)) continue
    const field = bodyEl.value?.querySelector<HTMLElement>(`[data-field="${key}"]`)
    field?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    field?.querySelector<HTMLElement>('button, input, textarea')?.focus()
    return
  }
}

// Field-attributed 422s bind to their controls -- several at once, because the
// backend answers that way on purpose.
function applyFieldErrors(fieldErrors: ExternalActivityFieldErrors): void {
  if (fieldErrors.occurred_at) errors.value.future = fieldErrors.occurred_at
  if (fieldErrors.custom_activity_name) {
    // The backend refused the name: pull the chip off the board and give the
    // person their text back in the input to edit and re-commit.
    errors.value.custom = fieldErrors.custom_activity_name
    customInput.value = customChip.value ?? ''
    customChip.value = null
    selectedActivity.value = null
  }
  if (fieldErrors.thoughts) errors.value.thoughts = fieldErrors.thoughts
  if (fieldErrors.activity_type) errors.value.activity = fieldErrors.activity_type
  if (fieldErrors.mood) errors.value.state = fieldErrors.mood
  focusFirstError()
}

function goBack(): void {
  // Always the dashboard, never router.back(): a deep link may have no
  // in-app history to return to.
  void router.push({ name: 'user-dashboard' })
}

async function onSubmit(): Promise<void> {
  // Double submit is blocked by the store's re-entrancy guard and by the
  // button's own :loading state -- the second tap changes nothing.
  if (diaryStore.externalActivitySubmitting) return
  if (!validate()) {
    focusFirstError()
    return
  }
  const ts = occurredAt()
  const activity = selectedActivity.value
  if (!ts || activity === null) return
  const occurredIso = ts.toISO()
  if (occurredIso === null) return

  const result = await diaryStore.submitExternalActivity({
    occurred_at: occurredIso,
    activity_type: activity,
    // The custom name travels only with the custom choice; whitespace-only
    // thoughts become null -- both per the backend contract. The mood is
    // the slider's exact score (the visible default 5 when untouched), the
    // FE-85 canon shared with Check-in/Feedback.
    custom_activity_name: activity === 'custom' ? customChip.value : null,
    mood: moodScore.value,
    thoughts: thoughts.value.trim() || null,
  })

  if (result.ok) {
    toast.success(t('user.screens.externalActivityCreate.toast.saved'))
    void router.push({ name: 'user-diary' })
    return
  }
  if (result.fieldErrors) {
    applyFieldErrors(result.fieldErrors)
    return
  }
  // Unknown/network failure: stay on the form, keep the draft, one honest
  // toast -- never a success and never a navigation.
  toast.error(t('user.screens.externalActivityCreate.toast.saveFailed'))
}
</script>

<style scoped>
/* Three-row fill contract (EntryView's): fixed header, scrolling body, fixed
   footer -- the save button (i18n:ui.save) stays at the bottom edge while only the form scrolls.
   Safe-area insets belong to AppFrame; nothing here re-applies them. */
.ea {
  position: relative; /* anchors the floating glass save pill + header */
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  /* Header fog (owner 2026-09-14, "like on the home screen"): the header floats OVER
     the scroll body and content dissolves beneath it. --ea-fog-top = the
     header's full footprint (top pad + 44px row + bottom pad); the mask holds
     content transparent through --ea-fog-hard, then fades to opaque exactly
     at the header's bottom edge -- same shape as MobileLayout's fog mask. */
  --ea-fog-hard: 40px;
  --ea-fog-top: calc(var(--space-5) + var(--velo-size-44) + var(--space-3));
  /* [FE-79] SCREEN-SCOPED placeholder tint: inside .ea every placeholder --
     the thoughts field (i18n:user.screens.externalActivityCreate.section.thoughts),
     the custom-variant hint (i18n:practice.customVariant), the empty
     date/time pickers (i18n:ui.pickerDate / i18n:ui.pickerTime) --
     resolves --velo-text-placeholder to the paler faint sibling,
     visibly greyer than the typed text while holding №679's 4.5:1 bar
     (4.79:1). The GLOBAL token keeps №679's value: fading the app's other
     ~10 placeholder consumers is the owner's pending global-vs-screen call,
     not this screen's. If the owner rules global, delete this declaration --
     the faint token and its contract test are already in place. */
  --velo-text-placeholder: var(--velo-text-placeholder-faint);
}

.ea__header {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2; /* stays crisp above the masked, scrolling body */
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-5) var(--space-8) var(--space-3);
}

.ea__title {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-18);
  letter-spacing: 0.36px;
  color: var(--velo-text-primary);
  /* Clipped by overflow: hidden: keeps a line box taller than its glyphs (see .v-header__title),
     not the heading token. */
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ea__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  /* Top padding = the header's footprint: at rest the legend starts exactly
     below the fog, scrolled content dissolves into it (MobileLayout's fog
     mask recipe, applied to OUR scroll body -- the shell's fog class is
     fill-incompatible). The bottom step clears the glass pill (50px + one
     gap) and the home indicator under it (FE-240): the overlay hovers OVER
     the scroll, the last field stays reachable. */
  padding: var(--ea-fog-top) var(--space-8)
    calc(var(--velo-size-50) + var(--space-5) + var(--velo-safe-bottom));
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0,
    transparent var(--ea-fog-hard),
    var(--velo-fog-color) var(--ea-fog-top)
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0,
    transparent var(--ea-fog-hard),
    var(--velo-fog-color) var(--ea-fog-top)
  );
}

/* [FE-261] KEYBOARD OPEN: the overlay pill would cover the focused field.
   While typing, `.app-frame` (src/components/layout/AppFrame.vue) shrinks to
   the visible area. The rule is `html.is-keyboard-open .app-frame` in
   src/styles/global.css (tagged FE-7): it sets `height: var(--velo-vvh, ...)`
   and `min-height: 0`. --velo-vvh is the live visual-viewport height, and the
   `is-keyboard-open` class on <html> comes with it: useViewportGeometry
   (src/composables/useViewportGeometry.ts) publishes both. `.ea` fills the
   frame (`height: 100%`, see .ea above), so it shrinks with it and the pill
   hangs at its bottom -- directly above the keyboard -- but the scroll
   region still reaches under it. The "scroll the focused field into view"
   step (useKeyboardFieldScroll, nearest edge) then parks the field's lower
   edge AT the region's bottom, i.e. under the pill: the field and the text
   being typed stay hidden. So the pill steps into the column as its last
   row: the region (and with it the reveal) now ends above the pill (rule on
   .ea__save-wrap below), and the region's own bottom clearance shrinks to a
   plain gap because the pill no longer overlays it. Inert at rest: the
   class is absent. */
html.is-keyboard-open .ea__body {
  padding-bottom: var(--space-5);
}

/* Required-fields legend: CreatePracticeView's DS plate (pink glass, rose
   border, 12px radius) -- the shared Banner is too tall for a one-line
   legend. */
.ea__legend {
  display: flex;
  align-items: center;
  gap: var(--velo-banner-gap-icon-text);
  background: var(--velo-glass-pink-40);
  border: 1px solid var(--velo-pink-300);
  border-radius: var(--velo-radius-12);
  padding: var(--velo-gap-11) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-pink-700);
}

.ea__legend-seal {
  flex-shrink: 0;
  color: var(--velo-rating-good);
}

.ea__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* -- Date/time trigger fields: CreatePracticeView's picker recipe. Fields
     keep the FULL rail; the required seal hangs off the field's right edge
     into the layout padding (FE-80) -- pressed to the component, not the
     screen edge. -- */
.ea__field {
  position: relative;
  display: flex;
  flex-direction: column;
}

.ea__picker {
  width: 100%;
  box-sizing: border-box;
  /* A field: the VInput height and rim (FE-249). */
  height: var(--velo-size-44);
  text-align: left;
  padding: 0 calc(var(--space-4) + var(--velo-border-width));
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  background: var(--velo-bg-card-solid);
  border: var(--velo-border-width) solid var(--velo-border-input-rest);
  border-radius: var(--velo-radius-badge);
  cursor: pointer;
}

/* [FE-79] An empty picker IS this screen's placeholder: it rides the DS
   placeholder token like the thoughts field and the custom-variant hint
   (i18n:practice.customVariant) -- one muted
   style for every hint on the screen, visibly paler than the picked value
   (--velo-text-primary above). The former --velo-text-muted ride composited
   2.15:1, under the №679 bar the token is held to. */
.ea__picker--empty {
  color: var(--velo-text-placeholder);
}

/* Required sections (owner 2026-10-01): the rosette is gone -- the red *
   rides the section heading (.ea__req). Error lines are VFieldError rows
   (owner TZ 2026-11-01): 0px while closed, expanding smoothly on appear. */
.ea__req {
  color: var(--velo-error);
}

/* -- Activity card: solid white plate, chips wrap naturally (no grid).
     position:relative anchors its seal, which hugs the card's right edge. -- */
.ea__activity {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border-radius: var(--radius-md);
  padding: var(--space-3);
}

.ea__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* Owner (2026-09-14): chips a touch narrower than the DS md default
   (--space-4 -> --space-3 horizontal padding). Selector carries .ea__chips
   so the override wins the specificity tie with .v-chip--md's own padding;
   applies to selected, unselected and the filled custom chip
   (i18n:user.screens.externalActivityCreate.custom.title) alike. */
.ea__chips .ea__chip {
  padding: var(--space-2) var(--space-3);
}

/* Unselected preset chips read blue-on-white (reference); VChip's clickable
   rest state is grey-on-glass, so ONLY the two colours are overridden --
   geometry and the selected state remain VChip's own. The custom chip is
   excluded: it styles itself below. */
.ea__chip:not(.v-chip--active):not(.ea__chip--custom) {
  background: var(--velo-white);
  border-color: var(--velo-primary);
  color: var(--velo-primary);
}

/* The committed custom variant: filled primary pill carrying its OWN text
   and the × that removes it from the board. */
.ea__chip--custom {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  background: var(--velo-primary);
  border: 1px solid var(--velo-primary);
  border-radius: var(--radius-full);
  color: var(--velo-white);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
}

.ea__chip-remove {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-glass-white-25);
  color: var(--velo-white);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.ea__chip-remove:active {
  opacity: 0.85;
}

.ea__chip-remove:focus-visible {
  outline: 2px solid var(--velo-white);
  outline-offset: 1px;
}

.ea__chip-remove svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.5;
  stroke-linecap: round;
}

/* -- FE-77 mine hints (i18n:user.screens.externalActivityCreate.mine.caption):
      the person's own past custom names as muted glass chips directly above
      the custom field. Deliberately NOT the preset look (blue-on-white
      outlined): these are fill-hints, not choices -- VChip's own clickable
      rest state (grey-on-glass) is exactly the secondary read, so only the
      geometry follows the board (the same --space-3 horizontal padding the
      owner gave the preset chips). -- */
.ea__mine {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.ea__mine-caption {
  font-family: var(--font-body);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.ea__mine-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* The board's own owner geometry (2026-09-14): the selector carries
   .ea__mine-chips so it wins the specificity tie with .v-chip--md's own
   padding, same trick as the preset chips above. */
.ea__mine-chips .ea__mine-chip {
  padding: var(--space-2) var(--space-3);
}

/* -- Custom activity (i18n:user.screens.externalActivityCreate.custom.title):
      capsule on the white card with the commit disc nested
      into its right cap (the composer's send-disc pattern). Focus follows
      the VInput canon: the field's ring on the border (quiet --velo-border
      at rest -> --velo-border-input-ring, FE-556) plus a soft glass ring --
      never a second outline frame (owner 2026-09-10), but on an error. -- */
.ea__custom {
  position: relative;
  display: flex;
  align-items: center;
}

.ea__custom-input {
  flex: 1 1 auto;
  min-width: 0;
  height: var(--velo-size-44);
  /* Right padding reserves the nested disc's seat (36px + breathing). */
  padding: 0 var(--size-field-disc-clearance) 0 var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  background: transparent;
  border: 1.5px solid var(--velo-border);
  border-radius: var(--radius-full);
  transition:
    border-color var(--transition-base),
    box-shadow var(--transition-base);
}

.ea__custom-input::placeholder {
  color: var(--velo-text-placeholder);
}

/* While the custom chip is on the board the whole row is disabled (owner
   2026-09-14: the input stays VISIBLE, just muted -- one custom chip at a
   time; the chip's × re-enables it). */
.ea__custom-input:disabled,
.ea__custom-commit:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ea__custom-input:focus {
  outline: none;
  border-color: var(--velo-border-input-ring);
  box-shadow: var(--velo-shadow-field-focus), var(--velo-effect-focus-glass);
}

.ea__custom--error .ea__custom-input {
  border-color: var(--velo-error);
  box-shadow: var(--velo-shadow-field-error);
}

/* The red rim stays while focused: the ring goes outside it (FE-556). */
.ea__custom--error .ea__custom-input:focus-visible {
  outline: 2px solid var(--velo-border-input-ring);
  outline-offset: 2px;
}

/* The arrow is a CONTROL, not decoration: it commits the custom choice.
   36px disc nested in the capsule's right cap -- the composer's own
   send-disc size (.composer--single .composer__btn). */
.ea__custom-commit {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-primary);
  color: var(--velo-white);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.ea__custom-commit:active {
  opacity: 0.85;
}

.ea__custom-commit:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.ea__custom-commit svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* -- Mood-after section (i18n:user.screens.externalActivityCreate.section.moodAfter):
      the FE-85 MoodSlider deck (the same component as
      Check-in/Feedback) -- the section owns only the field wrapper; the
      deck's own look lives in the component. -- */
.ea__state-block {
  min-width: 0;
}

/* -- Thoughts section (i18n:user.screens.externalActivityCreate.section.thoughts):
      the DS textarea as a solid white plate (its rest state is
      transparent); rows=5 gives the ~120px reference height, text starts
      top-left, resize is already off in the DS. -- */
.ea__thoughts :deep(.v-textarea__field) {
  background: var(--velo-bg-card-solid);
  border-radius: var(--radius-md);
}

/* -- Floating glass save pill (owner 2026-09-10) -----------------------------
   The diary composer's Liquid Glass recipe, verbatim values: an overlay
   hovering OVER the scrolling body (wrap is pointer-transparent; only the
   pill is tappable), rim + inset edge highlights + floating shadow from
   .composer__field, the 20% white frost of the diary's glass BUTTON surface
   (VBackButton) over blur(18) saturate(180), and the composer's refraction
   sheen. translateZ keeps the label's repaints from racing the backdrop
   sampling (the iOS-stable shape for glass over moving content). -- */
.ea__save-wrap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2; /* above the masked body, like the header */
  display: flex;
  justify-content: center;
  /* FE-240: clear the home indicator (--velo-safe-bottom, global.css); the
     body's bottom padding (.ea__body) grows by the same amount. */
  padding: 0 var(--space-8) calc(var(--space-4) + var(--velo-safe-bottom));
  pointer-events: none;
}

/* [FE-261] Keyboard open: the wrap joins the column as its last row (see the
   .ea__body note above). Its top padding keeps a field revealed flush with
   the scroll region's end off the pill's edge; the pill keeps its look and
   its spot above the keyboard. */
html.is-keyboard-open .ea__save-wrap {
  position: static;
  flex: none;
  padding-top: var(--space-2);
}

.ea__save {
  pointer-events: auto;
  position: relative;
  width: 100%;
  height: var(--velo-size-50);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  border: 1px solid var(--velo-frost-border);
  border-radius: var(--radius-full);
  background: transparent;
  transform: translateZ(0);
  box-shadow: var(--velo-shadow-glass);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-heading);
  color: var(--velo-text-primary);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.ea__save::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--velo-glass-white-20);
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  z-index: -1;
}

.ea__save::after {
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

.ea__save:active:not(:disabled) {
  opacity: 0.85;
}

.ea__save:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.ea__save:disabled {
  cursor: default;
}

.ea__save-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: var(--radius-full);
  animation: ea-save-spin 0.7s linear infinite;
}

@keyframes ea-save-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
