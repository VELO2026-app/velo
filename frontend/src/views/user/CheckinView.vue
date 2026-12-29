<!--
  VELO Frontend -- CheckinView (Phase F9.1, updated back-button, WARNING-9)

  Full-screen pre-practice check-in form.
  Uses FormShell for shared layout/CSS. Only mood-specific logic stays here.

  Route: /user/checkin/:practiceId
  Param: practiceId (practice UUID)
-->

<template>
  <FormShell
    v-model:comment="comment"
    :plain-skip="altLayout"
    back-label="Check-in"
    :practice="practice"
    :practice-loading="practiceLoading"
    :load-error="screenError"
    :question-title="t('user.screens.checkin.question.title')"
    :question-subtitle="t('user.screens.checkin.question.subtitle')"
    :submitting="diaryStore.checkinSubmitting"
    :submit-disabled="windowClosed || bookingsLoading || bookingSearch.searching.value"
    :disabled-hint="practice && windowClosed ? t('user.screens.checkin.windowClosedHint') : ''"
    :submit-label="t('common.submitSend')"
    :show-skip="true"
    :voice-input="voiceInput"
    :submitted="submitted"
    :success-title="t('user.screens.checkin.toast.sent')"
    :success-text="t('user.screens.checkin.toast.recorded')"
    @back="onBack"
    @retry="reload"
    @submit="onSubmit"
    @skip="onSkip"
  >
    <!-- Practice meta — two columns (Figma 2266:716): master | date. -->
    <template #practice-meta="{ practice: shown }">
      <span class="form-shell__practice-meta-cell">
        {{ t('shared.form.hostLine', { name: shown.master_name }) }}
      </span>
      <span class="form-shell__practice-meta-cell">
        <IconCalendar :size="14" /> {{ formattedDate }}
      </span>
    </template>

    <!-- Mood selector: the FE-85 unified 1..10 scale (five faces + exact
         range). Inert while the form submits, like the rest of the shell. -->
    <template #selection>
      <div class="checkin__mood">
        <MoodSlider
          v-model="moodScore"
          :aria-label="t('mood.ariaScale')"
          :disabled="diaryStore.checkinSubmitting"
          :center-neutral="altLayout"
        />
      </div>
    </template>

    <!-- Success icon: reused IconCheck in a teal circle (Figma 13) -->
    <template #success-icon>
      <span class="checkin__success-check">
        <IconCheck :size="48" />
      </span>
    </template>

    <!-- Success actions -->
    <template #success-actions>
      <VButton variant="primary" size="lg" block @click="goToPracticeLive">
        {{ t('user.screens.checkin.start') }}
      </VButton>
      <VButton variant="ghost" block @click="goToDashboard">{{ t('common.backHome') }}</VButton>
    </template>
  </FormShell>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { usePracticesStore } from '@/stores/practices'
import { useBookingsStore } from '@/stores/bookings'
import { useMyBookings, useSkipCheckin } from '@/composables/queries/bookings'
import { useBookingSearch } from '@/composables/queries/bookingSearch'
import { useDiaryStore } from '@/stores/diary'
import { useToast } from '@/composables/useToast'
import { platform } from '@/platform'
import { VButton } from '@/components/ui'
import FormShell from '@/components/shared/FormShell.vue'
import MoodSlider from '@/components/shared/MoodSlider.vue'
import { IconCalendar, IconCheck } from '@/components/icons'
import { formatDate } from '@/utils/format'
import { MOOD_SCALE_DEFAULT_SCORE } from '@/utils/moodScale'
import { TEXTAREA_VOICE_INPUT } from '@/utils/constants'
import { useLayoutMode } from '@/composables/useLayoutMode'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const route = useRoute()
const router = useRouter()
const practicesStore = usePracticesStore()
const bookingsStore = useBookingsStore()
const myBookings = useMyBookings()
const { bookings, loading: bookingsLoading, failed: bookingsFailed } = myBookings
const skipCheckin = useSkipCheckin()
const diaryStore = useDiaryStore()
const toast = useToast()

const practiceId = routeParam(route, 'practiceId')

// FE-472: `has_checkin` is on the practice's booking, which may be older than the
// loaded pages. A loaded practice that is not booked has none to look for.
const bookingSearch = useBookingSearch(myBookings, () => {
  const loaded = practicesStore.selected
  return loaded?.id === practiceId && !loaded.is_booked ? null : practiceId
})

// Voice dictation in the comment (FE-305). The `alt` layout of this screen draws the mic
// inside the comment plate; the classic one (the neutral core, and any skin that names none) keeps the plain field --
// the skin's `layouts.checkin` picks (contract 2.6, platform/layout.ts). Both gates must
// hold: the layout, and the instance's `llm` option (TEXTAREA_VOICE_INPUT): the mic needs
// POST /api/v1/ai/transcribe.
const altLayout = useLayoutMode('checkin') === 'alt'
const voiceInput = TEXTAREA_VOICE_INPUT && altLayout
const viewerTz = useViewerTimezone()

const practice = computed(() => practicesStore.selected)
const practiceLoading = computed(() => practicesStore.selectedLoading)
// `has_checkin` lives in the bookings list: while it has not answered (first
// visit, or a retry in flight) submit is held, and a failed list is an error rung
// with Retry, like a failed practice -- a form drawn on an unread list would offer
// a check-in that may already exist, and the upsert would overwrite its mood and
// comment (FE-242).
const screenError = computed(
  () =>
    practicesStore.selectedError ??
    (bookingsFailed.value || bookingSearch.unresolved.value ? t('common.loadError') : null),
)

// Slider score 1..10. Default is the EXACT 5, the neutral mood label (i18n:mood.neutral,
// tz-mood-scale §2.4): submitting without touching the scale sends 5, not a zone's click value (6).
const moodScore = ref<number>(MOOD_SCALE_DEFAULT_SCORE)
const comment = ref('')
const submitted = ref(false)

// Tick `now` once a minute so submit auto-disables when the practice starts
// while the user is sitting on this screen. Backend rejects late check-ins
// ("Window has closed") -- we mirror the same boundary client-side to avoid
// the error screen.
const nowMs = ref<number>(Date.now())
let tickHandle: ReturnType<typeof setInterval> | null = null

const windowClosed = computed<boolean>(() => {
  const s = practice.value?.scheduled_at
  // FAIL CLOSED (№444): no practice, no submit. This used to return false --
  // "the window is open" -- on the strength of data we did not have, so a
  // deep link whose fetch failed offered a live button for a POST the backend
  // was always going to refuse. The hint is gated on `practice` in the template
  // for the same reason: while we have no data, the button is disabled because
  // we do not KNOW, and claiming t('user.screens.checkin.restrict.started') would be a guess.
  if (!s) return true
  return nowMs.value > new Date(s).getTime()
})

// A cancelled booking keeps its check-in, and booking again creates a new one
// (FE-551), so the screen reads the booking that is not cancelled -- the one the
// check-in endpoint takes.
const myBooking = computed(() =>
  bookings.value.find((b) => b.practice_id === practiceId && b.status !== 'cancelled'),
)

// One check-in per booking -- OUR product decision, NOT an API constraint. The
// endpoint is an upsert and would happily accept a second one, overwriting the
// mood/comment already recorded (api/diary.ts:50-55). We block it because a
// check-in is a moment, not a document: it says how you felt before the
// practice, and letting it be rewritten later makes it worth less.
//
// So this is a UI gate over a permissive API, and the backend will NOT catch a
// bug here. Do not read it as "the server enforces one" -- an earlier version of
// this comment called it a "hard rule" and that wording alone got the screen's
// risk scored wrong (№443).
//
// The booking list already carries `has_checkin`, so we read it from there
// instead of an extra request. When true, the form is replaced by the success
// screen and submit is blocked.
const alreadyCheckedIn = computed<boolean>(() => !!myBooking.value?.has_checkin)

// SW4: viewer's own profile timezone, matching flow siblings
// PracticeDetailView.vue and EntryView.vue -- not the practice's own.
const formattedDate = computed(() =>
  practice.value ? formatDate(practice.value.scheduled_at, viewerTz.value) : '',
)

async function onSubmit(): Promise<void> {
  if (
    diaryStore.checkinSubmitting ||
    windowClosed.value ||
    bookingsLoading.value ||
    bookingSearch.searching.value ||
    bookingSearch.unresolved.value ||
    alreadyCheckedIn.value
  )
    return

  const result = await diaryStore.submitCheckin(practiceId, {
    mood: moodScore.value,
    comment: comment.value.trim() || null,
  })

  if (result.ok) {
    try {
      platform.hapticFeedback('medium')
    } catch {
      /* silent fallback */
    }
    submitted.value = true
    // `has_checkin` (the dashboard banner and button, the practice-detail
    // button) comes back with the booking keys: the submit made them stale
    // (INVALIDATES.submitCheckin), and the lists on screen refetch.
  } else {
    toast.error(closedPracticeMessage(result.code) ?? result.error)
  }
}

// P5 (PROMPT №594): the check-in gate (audience_service.py, via
// upsert_checkin) rejects a viewer who is blocked, or no longer in the
// practice's audience (the retroactive case -- a booking made before the
// master narrowed the audience or blocked this viewer). Maps the backend's
// machine code to the app's own Russian message; the groups case is
// composed from the practice response's own audience_group_names (already
// loaded, no second round-trip) -- never a raw backend string.
function closedPracticeMessage(code: string | undefined): string | null {
  if (code === 'blocked_by_master') {
    return t('user.screens.checkin.restrict.blockedByMaster')
  }
  if (code === 'not_a_student') {
    return t('user.screens.checkin.restrict.studentsOnly')
  }
  if (code === 'not_in_audience') {
    const names = practice.value?.audience_group_names ?? []
    return names.length
      ? t('user.screens.checkin.restrictGroupNames', { names: names.join('», «') })
      : t('user.screens.checkin.restrict.groupOnly')
  }
  return null
}

function onSkip(): void {
  // Optimistic: hide the dashboard t('user.screens.checkin.banner.checkinTime') banner instantly this
  // session, so navigation feels immediate.
  bookingsStore.dismissCheckin(practiceId)
  // Persist the skip (B2) so the prompt stays hidden across sessions/devices.
  // Fire-and-forget: the search finishes loading up to the booking first; if
  // it is missing or a request fails, the session dismiss above still hides
  // the banner this session.
  void persistSkip()
  toast.info(t('user.screens.checkin.toast.skipped'))
  void router.push({ name: 'user-dashboard' })
}

async function persistSkip(): Promise<void> {
  await bookingSearch.ensure()
  const booking = myBooking.value
  if (booking) await skipCheckin.mutateAsync(booking.id).catch(() => undefined)
}

function onBack(): void {
  // Always return to the dashboard. Using router.back() here sent the user
  // back into the practice detail card (which itself uses router.back()),
  // creating a check-in <-> detail loop.
  void router.push({ name: 'user-dashboard' })
}

function goToDashboard(): void {
  void router.push({ name: 'user-dashboard' })
}

// Navigate to the live practice screen (route exists, see router/index.ts).
function goToPracticeLive(): void {
  void router.push({ name: 'practice-live', params: { practiceId } })
}

// If the user has already checked in for this booking, show the success
// screen straight away (hard one-time rule) instead of an editable form.
// Skip while the user is mid-success from a fresh submit this session.
watch(
  alreadyCheckedIn,
  (done) => {
    if (done) submitted.value = true
  },
  // The bookings list may already be in the cache (arriving from the
  // dashboard), or land later (a deep link) -- both cases end here.
  { immediate: true },
)

// Named so the error rung's retry button (i18n:common.retry) can re-run exactly what onMounted ran.
// Unconditional: the guard below is a cache check for the mount path, but a retry
// means the last attempt FAILED, so there is nothing cached to skip for.
function reload(): void {
  void practicesStore.fetchPractice(practiceId)
  if (bookingsFailed.value) void myBookings.refetch()
  else void bookingSearch.ensure()
}

onMounted(() => {
  if (practicesStore.selected?.id !== practiceId) {
    reload()
  }
  tickHandle = setInterval(() => {
    nowMs.value = Date.now()
  }, 60_000)
})

onBeforeUnmount(() => {
  if (tickHandle) clearInterval(tickHandle)
})
</script>

<style scoped>
/* Mood slider wrapper -- the slider itself carries its own styles. */
.checkin__mood {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  width: 100%;
}

/* Success check icon in a teal circle (reused IconCheck, Figma 13) */
.checkin__success-check {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 93px;
  height: 93px;
  border-radius: var(--radius-full);
  background: var(--velo-glass-teal-30);
  color: var(--velo-teal-600);
}
</style>
