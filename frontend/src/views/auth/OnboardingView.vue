<!--
  VELO Frontend -- Onboarding View (onboarding 05-07 + FE-101)

  Five-step welcome flow, shown once to new users (those whose
  onboarding_completed flag is still false). App.vue mounts it after the
  enter button (i18n:auth.enter) on WelcomeView; the school-join flow
  (SchoolJoinView) mounts the same flow AFTER a successful join (FE-83) --
  the invitation comes first.

  Steps (slide titles by catalog key):
    0  i18n:auth.onboarding.find.title    (intro)
    1  i18n:auth.onboarding.diary.title   (intro)
    2  i18n:auth.onboarding.map.title     (intro)
    3  i18n:auth.onboarding.birth.title   (FE-101, form)
    4  i18n:auth.onboarding.goals.title   (FE-101, form, finish)

  FE-101 reloaded the earlier screens' progress indicator for the new total:
  the dots (VPaginationDots) count every step of the flow, so the three intro
  slides now show five dots -- the indicator was already dots, what changed
  is the count it must reflect.

  The former timezone step is gone: the timezone is taken automatically from
  the user's DEVICE (Intl auto-detect, IANA-validated, UTC fallback) and
  persisted together with the onboarding flag on finish. It stays editable
  after onboarding: Profile -> Timezone (TimezoneSettingsView).

  Navigation:
    - The intro slides (0-2) turn by a swipe and by a tap or the arrow keys on the
      dots (FE-300: no Next button there); a swipe on the last slide leads to the
      date step, and the dots reach as far as that step. The form steps keep Next
      (i18n:auth.onboarding.next), which on the last step turns into Done
      (i18n:auth.onboarding.done).
    - Skip (i18n:common.skip) finishes onboarding outright (same persistence
      as Done); visible on every step but the last, exactly as before FE-101.
    - The round back arrow (steps 3-4, per the operator mockup) steps back
      one screen; the collected answers stay in memory -- nothing persists
      until the finish.
    - Done on the last step persists { timezone, onboarding_completed:
      true, birth_date?, goals?, goals_custom? } via authStore.updateProfile,
      then emits `done`. The FE-101 answers ride the SAME single PATCH --
      there is no per-step save, so a user who skips never leaves half an
      answer behind. Empty answers are simply not sent (the backend's
      "not sent leaves untouched" semantics).

  Single outward event: `done`. App.vue switches to the dashboard on it.
  Persistence happens here so App.vue stays a simple state machine.

  Illustrations come from the skin package on /onboarding/ (the core ships
  neutral ones on the same paths; utils/skinAssets.ts):
    /onboarding/onboarding-practice.svg
    /onboarding/onboarding-diary.svg
    /onboarding/onboarding-masters.svg
-->

<template>
  <div class="onboarding">
    <!-- Top row: back arrow on the FE-101 form steps (left), Skip
         (i18n:common.skip) on
         every step but the last (right). The intro slides keep the row at
         skip-height via the left spacer; the form steps' back pill (in its
         44px band) sizes it. No step hides BOTH controls anymore (the last step keeps
         its back arrow), so the old collapse-to-zero on the final step is
         gone with the jump it existed to prevent. -->
    <div class="onboarding__top">
      <VBackButton v-if="step >= FIRST_FORM_STEP" class="onboarding__back" @click="goBack" />
      <span v-else class="onboarding__top-spacer" aria-hidden="true" />

      <button v-if="!isFinalStep" type="button" class="onboarding__skip" @click="onSkip">
        {{ t('common.skip') }}
      </button>
    </div>

    <!-- ================= INTRO STEPS (0-2) ================= -->
    <div
      v-if="step <= LAST_INTRO_STEP"
      class="onboarding__body onboarding__body--swipe velo-kbd-scroll"
      @pointerdown="swipe.onPointerdown"
      @pointerup="swipe.onPointerup"
      @pointercancel="swipe.onPointercancel"
      @pointerleave="swipe.onPointerleave"
    >
      <img
        :src="currentSlide.image"
        :alt="currentSlide.title"
        class="onboarding__illustration"
        decoding="async"
      />
      <h2 class="onboarding__title">{{ currentSlide.title }}</h2>
      <p class="onboarding__text">{{ currentSlide.text }}</p>
    </div>

    <!-- ================= DATE STEP (3, FE-101) ================= -->
    <div
      v-else-if="step === DATE_STEP"
      ref="dateStepEl"
      class="onboarding__body velo-kbd-scroll"
      tabindex="-1"
    >
      <OnboardingDateStep v-model="birthDate" />
    </div>

    <!-- ================= GOALS STEP (4, FE-101, finish) ================= -->
    <div v-else class="onboarding__body velo-kbd-scroll">
      <OnboardingGoalStep v-model:selected="selectedGoals" v-model:custom="customGoal" />
    </div>

    <!-- ================= FOOTER: dots + action ================= -->
    <div class="onboarding__footer">
      <!-- [FE-300] The intro slides have no «Next»: they turn by a swipe and by a tap
           (or the arrow keys) on the dots. The form steps keep their button. -->
      <VPaginationDots
        :total="TOTAL_STEPS"
        :active="step"
        :interactive="onIntro"
        :max="FIRST_FORM_STEP"
        :label="t('auth.onboarding.dotsLabel')"
        @select="onDotsSelect"
      />

      <button
        v-if="!onIntro"
        type="button"
        class="onboarding__button"
        :disabled="submitting"
        @click="onPrimaryAction"
      >
        {{ isFinalStep ? t('auth.onboarding.done') : t('auth.onboarding.next') }}
      </button>
      <!-- Holds the button's place on the intro slides (the design keeps the footer's
           height), so the dots do not jump when the form steps begin. -->
      <span v-else class="onboarding__button-room" aria-hidden="true" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, nextTick } from 'vue'
import { VBackButton, VPaginationDots } from '@/components/ui'
import { useHorizontalSwipe, type SwipeDirection } from '@/composables/useHorizontalSwipe'
import OnboardingDateStep from '@/components/onboarding/OnboardingDateStep.vue'
import OnboardingGoalStep from '@/components/onboarding/OnboardingGoalStep.vue'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import { GOAL_CUSTOM } from '@/utils/userGoals'
import { SKIN_IMAGE } from '@/utils/skinAssets'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'
import type { UserUpdate } from '@/api/types'

const emit = defineEmits<{
  /** Onboarding finished (completed or skipped); flag is already persisted. */
  done: []
}>()

const authStore = useAuthStore()
const toast = useToast()

// Total steps: 3 intro slides + the FE-101 date and goal screens. The last
// one (goals) is also the finish step.
const TOTAL_STEPS = 5
const FINAL_STEP_INDEX = TOTAL_STEPS - 1
const LAST_INTRO_STEP = 2
const DATE_STEP = 3
const FIRST_FORM_STEP = DATE_STEP

const step = ref(0)
const submitting = ref(false)
// Present only while the date step is on screen: the dots hand the focus to it.
const dateStepEl = ref<HTMLElement | null>(null)
// Guards against a fast multi-click slipping past the date step.
//
// The naive "step += 1" lets click 1 land on the final index (isFinalStep
// turns true synchronously) and click 2 immediately hit finish() -- the user
// never sees the last slide and a stray double-tap ends onboarding.
//
// Two flags fix it deterministically:
//   advancing   -- blocks re-entrant slide->slide advances.
//   finishArmed -- finish() only fires once the final step has been
//                  ENTERED and settled (armed on the next microtask). A click
//                  that races the transition onto the final step finds
//                  finishArmed=false and is ignored; a deliberate later tap
//                  finds it true and proceeds.
const advancing = ref(false)
const finishArmed = ref(false)

const isFinalStep = computed(() => step.value === FINAL_STEP_INDEX)
// The intro slides (0-2) turn by a swipe and by the dots; the form steps (3-4) keep their button.
const onIntro = computed(() => step.value <= LAST_INTRO_STEP)

// -- Intro slides (0-2). Illustrations: /onboarding/ (the skin's, or the core's neutral ones). --
const SLIDES = [
  {
    image: SKIN_IMAGE.onboardingPractice,
    get title(): string {
      return t('auth.onboarding.find.title')
    },
    get text(): string {
      return t('auth.onboarding.find.text')
    },
  },
  {
    image: SKIN_IMAGE.onboardingDiary,
    get title(): string {
      return t('auth.onboarding.diary.title')
    },
    get text(): string {
      return t('auth.onboarding.diary.text')
    },
  },
  {
    image: SKIN_IMAGE.onboardingMasters,
    get title(): string {
      return t('auth.onboarding.map.title')
    },
    get text(): string {
      return t('auth.onboarding.map.text')
    },
  },
] as const

// step is capped at LAST_INTRO_STEP inside the intro branch, so SLIDES[step]
// is always defined there. The ?? SLIDES[0] is a defensive fallback for an
// impossible state, not a normal-flow branch.
const currentSlide = computed(() => SLIDES[step.value] ?? SLIDES[0])

// -- FE-101 answers: kept in memory until the single finish PATCH. ---------
const birthDate = ref('')
const selectedGoals = ref<string[]>([])
const customGoal = ref('')

// -- Timezone: taken from the DEVICE, there is no manual step. ---------------
// We do NOT clamp to the curated TIMEZONE_OPTIONS set and do NOT prefer the
// profile zone: everyone reaching this screen is a NEW user whose profile
// zone is just the server default ('UTC') -- preferring it would shadow the
// real device zone. The backend accepts any known IANA id in either spelling
// and stores it canonical ("Asia/Katmandu" -> "Asia/Kathmandu", users/schemas.py
// validate_timezone -> app/core/timezones.py), so the detected zone is sent
// as-is. Only a missing / invalid detection falls back, and the fallback is UTC
// (utils/deviceTimezone.ts). Detected once per mount; finish() persists it as-is.
const deviceTimezone = detectDeviceTimezone()

// -- Navigation --------------------------------------------------------------

/**
 * Enter the final step and arm finish() only after the change settles.
 * Arming on the next microtask is what prevents a click that raced the
 * transition from immediately triggering finish().
 */
async function enterFinalStep(): Promise<void> {
  step.value = FINAL_STEP_INDEX
  finishArmed.value = false
  await Promise.resolve()
  finishArmed.value = true
}

/** The back arrow on the FE-101 form steps: one step back, floor at zero. */
function goBack(): void {
  if (advancing.value) return
  step.value = Math.max(step.value - 1, 0)
}

// -- FE-300: an intro slide turns by a swipe or by a tap on the dots --------------

/** A swipe on an intro slide: one slide back or on; from the last slide on, the first form step. */
function onSwipe(direction: SwipeDirection): void {
  step.value =
    direction === 'prev' ? Math.max(step.value - 1, 0) : Math.min(step.value + 1, FIRST_FORM_STEP)
}

/**
 * A tap (or a key) on the dots of an intro slide: another slide, or the date step. On the date
 * step the dots stop being a control, so the focus moves to the step instead of being lost.
 */
async function onDotsSelect(index: number): Promise<void> {
  step.value = index
  await nextTick()
  dateStepEl.value?.focus()
}

const swipe = useHorizontalSwipe({ onSwipe })

/** t('common.skip') -- finish onboarding outright with the device timezone. */
function onSkip(): void {
  void finish()
}

async function onPrimaryAction(): Promise<void> {
  if (isFinalStep.value) {
    // Ignore clicks that raced the transition onto the final step.
    if (!finishArmed.value) return
    await finish()
    return
  }
  // Non-final steps: block re-entrant advances; cap at the final index.
  if (advancing.value) return
  advancing.value = true
  // try/finally so advancing is always released. Nothing here throws today
  // (assignments + a microtask await), but the finally guards against a
  // future change introducing a throw and leaving the button permanently
  // locked (every click would hit the `if (advancing.value) return` above).
  try {
    const next = Math.min(step.value + 1, FINAL_STEP_INDEX)
    if (next === FINAL_STEP_INDEX) {
      await enterFinalStep()
    } else {
      step.value = next
    }
  } finally {
    advancing.value = false
  }
}

// -- Finish: persist device timezone + FE-101 answers + the onboarding flag,
//    then emit done. Empty answers are not sent at all -- the backend treats
//    an absent key as "leave untouched", and a first-run profile has nothing
//    older to protect, so this is purely "send what was actually chosen". --

function finishPayload(): UserUpdate {
  const payload: UserUpdate = {
    timezone: deviceTimezone,
    onboarding_completed: true,
  }
  if (birthDate.value) {
    payload.birth_date = birthDate.value
  }
  if (selectedGoals.value.length > 0) {
    payload.goals = selectedGoals.value
    // The free text travels only with its pick: an unchecked own-variant
    // option (i18n:auth.onboarding.goals.options.custom) must not save a
    // stale answer typed before the toggle went off.
    if (selectedGoals.value.includes(GOAL_CUSTOM)) {
      const custom = customGoal.value.trim()
      if (custom) payload.goals_custom = custom
    }
  }
  return payload
}

async function finish(): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  try {
    await authStore.updateProfile(finishPayload())
    emit('done')
  } catch (error) {
    toast.error(extractApiError(error, t('auth.onboarding.saveFailed')))
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.onboarding {
  display: flex;
  flex-direction: column;
  /* Fill AppFrame's content area (it owns viewport height + safe-area once,
     app-wide). A fresh 100dvh here double-applies and makes content jump. */
  min-height: 100%;
  padding: var(--space-5);
  background: transparent;
}

.onboarding__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  /* Reserve the skip row's height so the body below does not reflow between
     the intro steps (the FE-101 steps carry the taller back button). */
  min-height: 24px;
}

.onboarding__top-spacer {
  width: 44px;
}

.onboarding__skip {
  /* The button keeps its size: the 44px tap target is an invisible layer. */
  position: relative;
  background: transparent;
  border: none;
  cursor: pointer;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  padding: var(--space-1) var(--space-2);
}

.onboarding__skip::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) 0;
}

.onboarding__body {
  flex: 1;
  /* ROOT-LOCK: own the scroll so the top row/footer stay pinned while long
     slide text (or the goal list) scrolls (html/body/#app no longer absorb
     overflow). */
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: var(--space-4);
}

/* [FE-300] Vertical scroll stays with the browser; a sideways move reaches the swipe handlers. */
.onboarding__body--swipe {
  touch-action: pan-y;
}

/* The date step takes the focus from the dots by script only: it is not a control. */
.onboarding__body:focus {
  outline: none;
}

.onboarding__illustration {
  width: 180px;
  height: 180px;
  object-fit: contain;
}

.onboarding__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.onboarding__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
  margin: 0;
  max-width: var(--velo-content-width-narrow);
  line-height: 1.5;
}

.onboarding__footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding-top: var(--space-3);
}

.onboarding__button-room {
  display: block;
  width: 100%;
  height: var(--velo-size-50);
}

.onboarding__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: var(--velo-content-width);
  height: var(--velo-size-50);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  cursor: pointer;
  border-radius: var(--radius-full);
  border: 1px solid var(--velo-glass-border);
  background: var(--velo-primary);
  color: var(--velo-white);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  box-shadow: var(--velo-shadow-glow);
  transition: opacity var(--transition-fast);
}

.onboarding__button:hover {
  opacity: 0.9;
}

.onboarding__button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.onboarding__button:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

/* === FE-36: keyboard-open compaction ===
   When the keyboard opens, global.css shrinks .app-frame to --velo-vvh, so
   the whole column (footer included) must fit the VISIBLE area. While typing
   anywhere: halve the gaps, slim the frame paddings. The button and dots stay
   put -- only their breathing room shrinks. Inert at rest:
   html.is-keyboard-open exists only while the keyboard is open
   (useViewportGeometry). No `:global()` here: scoped-global.test.ts forbids
   it with a descendant in a scoped style. */
html.is-keyboard-open .onboarding {
  padding-top: var(--space-3);
  padding-bottom: var(--space-3);
}

html.is-keyboard-open .onboarding__footer {
  gap: var(--space-2);
  padding-top: var(--space-2);
}
</style>
