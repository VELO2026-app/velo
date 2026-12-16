<!--
  VELO Frontend -- FeedbackView

  Full-screen post-practice feedback form.
  Uses FormShell for shared layout/CSS. Only rating-specific logic stays here.

  Standalone F4: the Meeting SDK's leaveUrl lands a student here the moment
  he leaves the practice -- before Zoom's report has confirmed he was there.
  The backend accepts a feedback only for an ATTENDED booking (upsert_feedback,
  diary/service.py), so a form shown then would only end in an error. The
  screen says what is true instead (feedbackGate below):
    attended                -> the form;
    pending / confirmed     -> the waiting notice
                               (i18n:user.screens.feedback.waiting.text)
                               -- and a way back;
    no_show / only cancelled -> feedback is not available here, and why;
    not in the loaded list  -> the form, as before F4 (the list is one page;
                               the server stays the judge);
    the list failed         -> the load error with Retry (i18n:common.loadError):
                               the verdicts above and the one-feedback guard
                               all read the list, so no answer is not "open".

  Route: /user/feedback/:practiceId
  Param: practiceId (practice UUID)
-->

<template>
  <!-- F4: honest state instead of a form the server would refuse. -->
  <div v-if="feedbackGate !== 'open'" class="feedback-gate">
    <VHeader show-back back-label="Feedback" @back="onBack" />
    <div v-if="feedbackGate === 'loading'" class="feedback-gate__loader">
      <VLoader />
    </div>
    <LoadErrorState v-else-if="feedbackGate === 'error'" variant="primary" @retry="retryBookings" />
    <VEmptyState
      v-else-if="feedbackGate === 'waiting'"
      icon="calendar"
      :title="t('user.screens.feedback.waiting.title')"
      :description="t('user.screens.feedback.waiting.text')"
    >
      <VButton size="sm" @click="goToDashboard">{{ t('common.backHome') }}</VButton>
    </VEmptyState>
    <VEmptyState
      v-else
      icon="warning"
      :title="t('user.screens.feedback.unavailable')"
      :description="
        feedbackGate === 'not_attended'
          ? t('user.screens.feedback.gate.notAttended')
          : t('user.screens.feedback.gate.cancelled')
      "
    >
      <VButton size="sm" @click="goToDashboard">{{ t('common.backHome') }}</VButton>
    </VEmptyState>
  </div>
  <FormShell
    v-else
    v-model:comment="comment"
    back-label="Feedback"
    :practice="practice"
    :practice-loading="practiceLoading"
    :load-error="practiceLoadError"
    :question-title="t('user.screens.feedback.question.title')"
    :question-subtitle="t('user.screens.feedback.question.subtitle')"
    :submitting="diaryStore.feedbackSubmitting"
    :submit-disabled="false"
    :submit-label="t('user.screens.feedback.submit')"
    :submitted="submitted"
    success-icon=""
    :success-title="t('user.screens.feedback.toast.thanks')"
    :success-text="t('user.screens.feedback.thanks.text')"
    @back="onBack"
    @retry="loadPractice"
    @submit="onSubmit"
  >
    <!-- Practice meta — two columns (Figma 2266:2988): master | status. -->
    <template #practice-meta>
      <span class="form-shell__practice-meta-cell">
        {{
          t('shared.form.hostLine', {
            name: practice?.master_name ?? t('shared.form.hostFallback'),
          })
        }}
      </span>
      <span class="form-shell__practice-meta-cell">
        <IconCalendar :size="14" />{{ t('user.screens.feedback.state.completed') }}</span
      >
    </template>

    <!-- Rating: the same FE-85 unified scale as Check-in (one component, one
         contract). Inert while the form submits. -->
    <template #selection>
      <div class="feedback__rating">
        <MoodSlider
          v-model="ratingScore"
          :aria-label="t('user.screens.feedback.moodAria')"
          :disabled="diaryStore.feedbackSubmitting"
        />
      </div>
    </template>

    <!-- Success icon: teal heart (Figma 2266:2305, 93x87 native viewBox) -->
    <template #success-icon>
      <span class="feedback__success-heart">
        <IconHeart :size="80" />
      </span>
    </template>

    <!-- Success actions: primary to-the-diary CTA (i18n:user.screens.feedback.toDiary)
         + the home text link (i18n:common.backHome) (Figma 2266:2296) -->
    <template #success-actions>
      <VButton variant="primary" size="lg" block @click="goToDiary">{{
        t('user.screens.feedback.toDiary')
      }}</VButton>
      <button type="button" class="feedback__success-link" @click="goToDashboard">
        {{ t('common.backHome') }}
      </button>
    </template>
  </FormShell>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { historyHasBack } from '@/platform/history'
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { usePracticesStore } from '@/stores/practices'
import { useMyBookings } from '@/composables/queries/bookings'
import { useBookingSearch } from '@/composables/queries/bookingSearch'
import { useDiaryStore } from '@/stores/diary'
import { useToast } from '@/composables/useToast'
import { platform } from '@/platform'
import { VButton, VEmptyState, VLoader } from '@/components/ui'
import { VHeader } from '@/components/layout'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { IconHeart, IconCalendar } from '@/components/icons'
import FormShell from '@/components/shared/FormShell.vue'
import MoodSlider from '@/components/shared/MoodSlider.vue'
import { MOOD_SCALE_DEFAULT_SCORE } from '@/utils/moodScale'

const route = useRoute()
const router = useRouter()
const practicesStore = usePracticesStore()
const myBookings = useMyBookings()
const {
  bookings,
  settled: bookingsSettled,
  loading: bookingsLoading,
  failed: bookingsFailed,
} = myBookings
const diaryStore = useDiaryStore()
const toast = useToast()

const practiceId = routeParam(route, 'practiceId')

// FE-472: the verdict and `has_feedback` are on the practice's booking, which
// may be older than the loaded pages.
const bookingSearch = useBookingSearch(myBookings, () => practiceId)

const practice = computed(() => practicesStore.selected)
const practiceLoading = computed(() => practicesStore.selectedLoading)
const practiceLoadError = computed(() => practicesStore.selectedError)

// Rating score 1..10. Default is the EXACT 5, the neutral mood label (i18n:mood.neutral,
// tz-mood-scale §2.4): both forms open identically and an untouched submit sends 5, not 6.
const ratingScore = ref<number>(MOOD_SCALE_DEFAULT_SCORE)
const comment = ref('')
const submitted = ref(false)

// One feedback per practice -- OUR product decision, NOT an API constraint. The
// endpoint is an upsert and would accept a second one, overwriting the rating
// already recorded. We block it because the overwrite is SILENT: it happens by
// navigating back into this screen, and the person never learns they erased their
// own earlier review. Feedback also feeds the master's analytics, so a "three
// stars" a master already read can quietly become five with no trace.
//
// So this is a UI gate over a permissive API and the backend will NOT catch a bug
// here -- its tests are the only thing holding it. Revisable reviews, if we ever
// want them, are a deliberate feature with an honest "edit your review" button and
// a warning, not a side effect of pressing back.
//
// Mirrors CheckinView:148 exactly, down to reading the flag off the already-loaded
// booking list rather than an extra request. Sibling screens diverging is the habit
// that has bitten this repo four times; matching the shape IS the fix.
const alreadyGaveFeedback = computed<boolean>(() =>
  bookings.value.some((b) => b.practice_id === practiceId && b.has_feedback),
)

/**
 * F4: whether this screen may offer the form right now -- see the header.
 * Keys on this practice's booking in the list, read page by page until it is
 * found: a live one (not cancelled) decides; only a cancelled one means none
 * is left. Absent from the whole `list -> 'open'`: the server, not a guess,
 * then says whether the feedback lands. A list (or a page of it) that FAILED
 * is none of those: with no list there is no verdict and no one-feedback guard, so the
 * gate is 'error' (a retry in flight is 'loading' again).
 */
type FeedbackGate = 'loading' | 'error' | 'open' | 'waiting' | 'not_attended' | 'cancelled'
const feedbackGate = computed<FeedbackGate>(() => {
  // Until the booking list answered, the gate cannot know: neither a form nor
  // a verdict. `bookingsLoading` also covers a retry after a failed first load
  // (the query stays in its error status while the retry runs).
  if (bookingsLoading.value || !bookingsSettled.value || bookingSearch.searching.value)
    return 'loading'
  if (bookingsFailed.value || bookingSearch.unresolved.value) return 'error'
  const ofPractice = bookings.value.filter((b) => b.practice_id === practiceId)
  const live = ofPractice.find((b) => b.status !== 'cancelled')
  if (live) {
    if (live.status === 'attended') return 'open'
    if (live.status === 'no_show') return 'not_attended'
    return 'waiting'
  }
  return ofPractice.length > 0 ? 'cancelled' : 'open'
})

async function onSubmit(): Promise<void> {
  if (diaryStore.feedbackSubmitting || alreadyGaveFeedback.value) return

  const result = await diaryStore.submitFeedback(practiceId, {
    rating: ratingScore.value,
    comment: comment.value.trim() || null,
  })

  if (result.ok) {
    try {
      platform.hapticFeedback('medium')
    } catch {
      /* silent fallback */
    }
    submitted.value = true
    // `has_feedback` (the dashboard banner, the practice-detail button) comes
    // back with the booking keys the submit made stale (INVALIDATES.submitFeedback).
  } else {
    toast.error(result.error)
  }
}

function onBack(): void {
  // Return to the screen the user arrived from (dashboard, practice
  // detail, and so on). Fall back to the dashboard when there is no
  // history -- for example, after a reload or a direct Telegram link.
  const hasHistory = historyHasBack()
  if (hasHistory) {
    router.back()
  } else {
    void router.push({ name: 'user-dashboard' })
  }
}

function goToDiary(): void {
  void router.push({ name: 'user-diary' })
}

function goToDashboard(): void {
  void router.push({ name: 'user-dashboard' })
}

// Retry of the failed booking list (the load-error state of the gate).
function retryBookings(): void {
  if (bookingsFailed.value) void myBookings.refetch()
  else void bookingSearch.ensure()
}

// Named so the error rung's retry button (i18n:common.retry) can re-run exactly what onMounted ran.
// Unconditional: the guard below is a cache check for the mount path, but a retry
// means the last attempt FAILED, so there is nothing cached to skip for.
function loadPractice(): void {
  void practicesStore.fetchPractice(practiceId)
}

// If the flag is set -- already in the cached list, or flipped while the form
// is open (another screen's refetch, the post-submit invalidation) -- swap to
// the success screen rather than leave a live form over a review that already
// exists. Mirrors CheckinView.
watch(
  alreadyGaveFeedback,
  (done) => {
    if (done) submitted.value = true
  },
  { immediate: true },
)

onMounted(() => {
  if (practicesStore.selected?.id !== practiceId) {
    loadPractice()
  }
})
</script>

<style scoped>
/* Rating slider wrapper -- the slider carries its own styles. */
.feedback__rating {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  width: 100%;
}

.feedback__success-heart {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--velo-teal-400);
}

.feedback__success-link {
  background: none;
  border: none;
  padding: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  cursor: pointer;
}

.feedback__success-link:hover {
  opacity: 0.7;
}

.feedback__success-link:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 4px;
  border-radius: var(--radius-md);
}

/* F4: the honest states that stand in for the form. */
.feedback-gate {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-height: 100%;
}

.feedback-gate__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}
</style>
