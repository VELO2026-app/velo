<!--
  VELO Frontend -- Onboarding View (onboarding 05-07 + FE-101 + FE-195)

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
    4  i18n:auth.onboarding.goals.title   (FE-101, BE-390: the request; form)
  then, outside the dots, a screen of its own:
    5  i18n:legal.signUp.title            (FE-195: the legal documents, finish)

  FE-195: nobody finishes without the user's set of documents accepted in the
  versions in force. The step is LegalSignUpStep; the consent goes to the
  backend on its button, then the finish PATCH below. Whoever has accepted them
  already (the sign-up by email asks before its code, EmailRegisterForm) does
  not meet the step: the goals step is the last one then and says Done. While
  that is not known, or cannot be, the step is shown.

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
      (i18n:auth.onboarding.next), which turns into Done (i18n:auth.onboarding.done)
      when the goals step is the last one.
    - The birth date is required (FE-449, PM-44): Next on the date step stays
      disabled until one is chosen, and nothing finishes the flow before the
      last step (there is no Skip).
    - The round back arrow (steps 3-4, per the operator mockup) steps back
      one screen; the collected answers stay in memory -- nothing persists
      until the finish.
    - The finish persists { timezone, onboarding_completed:
      true, birth_date, request_topic_ids, request_text } via
      authStore.updateProfile, then emits `done`. The answers ride the SAME
      single PATCH -- there is no per-step save, so an abandoned flow never
      leaves half an answer behind.
    - The request (BE-390, ruling 77) is ALWAYS sent, an empty one too
      ([] and ""): the step's answer is the whole answer. A reset account
      ("delete" keeps the profile, users/service.py) goes through this flow
      again, and its old request must be replaced, not left standing because
      a key was not sent. (The sewn goals were sent only when picked.) The
      topics come from GET /topics, asked when the flow mounts so the step
      has them; a topic hidden meanwhile is refused (422 topic_unavailable):
      the list is asked again, the picks it no longer names drop out, and
      the generic toast asks to try again.

  Single outward event: `done`. App.vue switches to the dashboard on it.
  Persistence happens here so App.vue stays a simple state machine.

  Illustrations come from the skin package on /onboarding/ (the core ships
  neutral ones on the same paths; utils/skinAssets.ts):
    /onboarding/onboarding-practice.svg
    /onboarding/onboarding-diary.svg
    /onboarding/onboarding-masters.svg
-->

<template>
  <div v-if="step === DOCUMENTS_STEP" class="onboarding">
    <LegalSignUpStep
      :key="legalStepTry"
      v-model="acceptedDocuments"
      :saving="submitting"
      :error="consentFailed ? t('legal.consent.saveFailed') : ''"
      @back="goBack"
      @submit="acceptAndFinish"
      @retry="legalStepTry += 1"
    />
  </div>

  <div v-else class="onboarding">
    <!-- Top row: the back arrow on the FE-101 form steps. The intro slides keep
         the row empty at its reserved height, the back pill (in its 44px band)
         sizes it on the form steps. -->
    <div class="onboarding__top">
      <VBackButton v-if="step >= FIRST_FORM_STEP" class="onboarding__back" @click="goBack" />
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

    <!-- ================= GOALS STEP (4, FE-101) ================= -->
    <div v-else class="onboarding__body velo-kbd-scroll">
      <OnboardingGoalStep
        v-model:selected="selectedTopics"
        v-model:custom-on="customOn"
        v-model:custom="customText"
        :topics="topics"
      />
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

      <!-- No date, no way on (FE-449, PM-44): the goals step is only reached through the date step. -->
      <button
        v-if="!onIntro"
        type="button"
        class="onboarding__button"
        :disabled="submitting || !birthDate"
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
import { getLocale, t } from '@/locales'
import { ref, computed, defineAsyncComponent, nextTick, onMounted, watch } from 'vue'
import { VBackButton, VPaginationDots } from '@/components/ui'
import { useHorizontalSwipe, type SwipeDirection } from '@/composables/useHorizontalSwipe'
import LegalStepFailed from '@/components/onboarding/LegalStepFailed.vue'
import OnboardingDateStep from '@/components/onboarding/OnboardingDateStep.vue'
import OnboardingGoalStep from '@/components/onboarding/OnboardingGoalStep.vue'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import { useQuery } from '@pinia/colada'
import { shownTopicsQuery } from '@/composables/queries/topics'
import { useAcceptLegalDocuments, useLegalSetAccepted } from '@/composables/queries/legal'
import { ApiResponseError } from '@/api/client'
import { dropWarmupChunkError } from '@/platform/chunk-reload'
import { SKIN_IMAGE } from '@/utils/skinAssets'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'
import type { UserUpdate } from '@/api/types'
import type { AcceptedDocument } from '@/api/legal'

// FE-195: this view is in the startup bundle; the reader of the documents is not.
const loadLegalStep = () => import('@/components/onboarding/LegalSignUpStep.vue')
const LegalSignUpStep = defineAsyncComponent({
  loader: loadLegalStep,
  errorComponent: LegalStepFailed,
})
// A new mount asks for the code again.
const legalStepTry = ref(0)

const emit = defineEmits<{
  /** Onboarding finished; the flag is already persisted. */
  done: []
}>()

const authStore = useAuthStore()
const toast = useToast()

// The steps the dots count: 3 intro slides + the FE-101 date and goal screens.
const TOTAL_STEPS = 5
const GOALS_STEP = TOTAL_STEPS - 1
// FE-195: the documents, a screen of its own after them.
const DOCUMENTS_STEP = TOTAL_STEPS
const LAST_INTRO_STEP = 2
const DATE_STEP = 3
const FIRST_FORM_STEP = DATE_STEP

const step = ref(0)
const submitting = ref(false)
// Present only while the date step is on screen: the dots hand the focus to it.
const dateStepEl = ref<HTMLElement | null>(null)
// Guards against a fast multi-click slipping past the date step.
//
// The naive "step += 1" lets click 1 land on the goals step and click 2
// immediately leave it -- the user never sees it and a stray double-tap ends
// the onboarding (or opens the documents).
//
// Two flags fix it deterministically:
//   advancing   -- blocks re-entrant slide->slide advances.
//   goalsArmed  -- the goals step is left only once it has been ENTERED and
//                  settled (armed on the next microtask). A click that races
//                  the transition onto it finds goalsArmed=false and is
//                  ignored; a deliberate later tap finds it true and proceeds.
const advancing = ref(false)
const goalsArmed = ref(false)

// -- The legal documents (FE-195) --
// Accepted already, so there is nothing to ask: false until that is known.
const documentsAccepted = useLegalSetAccepted('user')
const acceptedDocuments = ref<AcceptedDocument[] | null>(null)
const consentFailed = ref(false)
const { mutateAsync: recordConsent } = useAcceptLegalDocuments()
// Its code comes while the person is on the slides. A warm-up: a failure must not
// reload the page under the answers, and the step asks for its code again.
onMounted(() => {
  loadLegalStep().catch(dropWarmupChunkError)
})

const isFinalStep = computed(() => step.value === GOALS_STEP && documentsAccepted.value)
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
// The request (BE-390): the picked topic ids, the own-variant pick, its text.
const selectedTopics = ref<string[]>([])
const customOn = ref(false)
const customText = ref('')

// The shown topics, asked as the flow mounts (the step is four screens on).
// The query itself, not useTopics(): that one follows the masters' setting
// (master_topics_enabled), and the client's request does not depend on it.
// A failed or empty answer leaves the own-variant pick alone. A pick the list
// no longer names (hidden meanwhile) drops out.
const topicsQuery = useQuery(shownTopicsQuery)
const topics = computed(() => topicsQuery.data.value ?? [])
const reloadTopics = (): Promise<unknown> => topicsQuery.refetch()
watch(topics, (list) => {
  const shown = new Set(list.map((topic) => topic.id))
  selectedTopics.value = selectedTopics.value.filter((id) => shown.has(id))
})

// -- Timezone: taken from the DEVICE, there is no manual step. ---------------
// We do NOT clamp to a curated list of zones and do NOT prefer the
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
 * Enter the goals step and let it be left only after the change settles.
 * Arming on the next microtask is what prevents a click that raced the
 * transition from immediately leaving it.
 */
async function enterGoalsStep(): Promise<void> {
  step.value = GOALS_STEP
  goalsArmed.value = false
  await Promise.resolve()
  goalsArmed.value = true
}

/** The back arrow on the form steps and the documents: one step back, floor at zero. */
function goBack(): void {
  if (advancing.value || submitting.value) return
  consentFailed.value = false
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

async function onPrimaryAction(): Promise<void> {
  if (step.value === GOALS_STEP) {
    // Ignore clicks that raced the transition onto this step.
    if (!goalsArmed.value) return
    if (isFinalStep.value) await finish()
    else step.value = DOCUMENTS_STEP
    return
  }
  // The steps before: block re-entrant advances; cap at the goals step.
  if (advancing.value) return
  advancing.value = true
  // try/finally so advancing is always released. Nothing here throws today
  // (assignments + a microtask await), but the finally guards against a
  // future change introducing a throw and leaving the button permanently
  // locked (every click would hit the `if (advancing.value) return` above).
  try {
    const next = Math.min(step.value + 1, GOALS_STEP)
    if (next === GOALS_STEP) {
      await enterGoalsStep()
    } else {
      step.value = next
    }
  } finally {
    advancing.value = false
  }
}

// -- Finish: persist device timezone + the answers + the onboarding flag,
//    then emit done. The birth date is always chosen by now; the request is
//    always sent, an empty one too (header). --

function finishPayload(): UserUpdate {
  return {
    timezone: deviceTimezone,
    onboarding_completed: true,
    birth_date: birthDate.value,
    // In the list's order, and only what it shows.
    request_topic_ids: topics.value
      .filter((topic) => selectedTopics.value.includes(topic.id))
      .map((topic) => topic.id),
    // The text travels only with its pick: an unchecked own-variant option
    // (i18n:auth.onboarding.goals.options.custom) sends "" -- no stale
    // answer typed before the toggle went off.
    request_text: customOn.value ? customText.value.trim() : '',
  }
}

async function finish(): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  await saveProfile()
}

/**
 * The button of the documents step: the consent first, then the finish. After a
 * finish that failed the next press sends the consent again, which changes
 * nothing: the backend keeps the first record of a version.
 */
async function acceptAndFinish(): Promise<void> {
  const documents = acceptedDocuments.value
  if (submitting.value || !documents) return
  submitting.value = true
  consentFailed.value = false
  try {
    await recordConsent({ language: getLocale(), documents })
  } catch {
    consentFailed.value = true
    submitting.value = false
    return
  }
  await saveProfile()
}

/** The finish PATCH; the caller holds `submitting`, which is released here. */
async function saveProfile(): Promise<void> {
  try {
    await authStore.updateProfile(finishPayload())
    emit('done')
  } catch (error) {
    // A topic hidden since the list was read: ask the list again (the watch
    // above drops the picks it no longer names) and let the user retry.
    if (error instanceof ApiResponseError && error.code === 'topic_unavailable') {
      void reloadTopics()
    }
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
  /* Keeps the body below from reflowing between the intro steps (the FE-101
     steps carry the taller back button). */
  min-height: 24px;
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
