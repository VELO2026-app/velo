<!--
  VELO Frontend -- PracticeLiveView (screen 14, Practice-Live)

  The practice screen: where a person ENTERS the practice, inside VELO,
  whatever service holds the call; no link of a service is ever opened. ONE
  view, two zones (the SchoolPageView pattern): the user zone mounts it as
  'practice-live', the master zone as 'master-practice-live'. The zone only
  picks the back target and hides the student-only actions; WHAT the person may
  do is the server's answer.

  Layout (top -> bottom):
    - Video placeholder (the call takes the whole page once entered)
    - Info card: title + master + the live badge
      (i18n:user.screens.practiceLive.liveBadge), the badge only while the
      practice runs (FE-403)
    - Actions, by the server's answer (GET /practices/{id}/entry):
        personal  -- join (i18n:user.screens.practiceLive.join): join (sets
                     joined_at), then the call
        host      -- start (i18n:user.screens.practiceLive.start): the call as
                     its host (the practice's own master)
        guest     -- not booked: the not-booked notice
                     (i18n:user.screens.practiceLive.notBooked) and the way to
                     the practice
                     (owner decision 12: no guest entry from the app)
        pending / failed / no_place / unavailable / cancelled / none --
                     honest states
      A viewer the practice is closed to (its card answers 403 / 404 while
      the answer is guest / pending / failed) gets the explanation in place of
      all of the above (FE-447): whose it is and the way to write to them
      (i18n:user.screens.practiceClosed.title), or, on a plain 404,
      i18n:user.screens.practiceUnavailable.text. Until the card has answered
      such a viewer sees no action at all.
      + Check-in -- the student action, user zone only; drawn inside the
        check-in window (FE-546), a sent note
        (i18n:user.screens.checkin.sentNote) in its place once done, nothing
        once the practice has started (the start is the card's, or the
        booking's when the card did not load; FE-49, product decision 2026-11-02 --
        the same decision removed the leave control: it only ever left the
        screen, which the back control above already does). When neither gave
        the start, a retry (i18n:common.retry) stands in its place and reads
        both again
      + the camera hint where the host app blocks the camera (Telegram iOS)

  Entering: `connector` of the server's answer picks the call screen
  (calls/registry.ts), which does the rest: marks the booking (`prepare`), asks
  for the entry, and draws the call over this page or gives the page to the
  service's library. The student goes on to the feedback screen, the master to
  his dashboard; closed before the call, it gives this screen back. A connector
  this build has no screen for asks to update the app
  (i18n:user.screens.practiceLive.unknownCall.title).

  A practice may go on at another service (FE-505, BE-422): its master moves it
  when the call does not work. From the call both the master and the person
  booked come straight into the new one through this screen; whoever opens it
  later sees that it moved (i18n:user.screens.practiceMove.moved.title).

  This screen is also the DEEP LINK target (startapp=meeting__<22>). A code of
  valid shape can name a practice that no longer exists; the client cannot
  know that locally, so the resolve call 404s and this screen shows an honest
  error instead of an empty state.

  Routes: /user/practice-live/:practiceId, /master/practice-live/:practiceId
-->

<template>
  <div class="live">
    <!-- Back -> the zone's dashboard (router.back() looped check-in <-> live).
         Uses the shared DS back button (arrow-only pill, same as the diary). -->
    <VBackButton class="live__back" @click="goBack" />

    <component
      :is="callScreen"
      v-if="callOpen && callScreen && entry"
      :practice-id="practiceId"
      :title="practice?.title ?? t('user.screens.practiceLive.titleFallback')"
      :is-host="entry.kind === 'host'"
      :generation="entry.meeting_generation ?? 0"
      :can-move="entry.meeting_can_move === true"
      :self-name="selfName"
      :self-avatar-url="authStore.user?.avatar_url ?? undefined"
      :host-avatar-url="practice?.master_avatar_url ?? undefined"
      :is-private="practice?.practice_type === 'one_on_one'"
      :after="router.resolve(after).href"
      :prepare="markJoined"
      @close="onCallClosed"
      @moved="onCallMoved"
    />

    <!-- Themed direction placeholder until the meeting takes over the page. -->
    <PracticePlaceholder
      v-if="!cardHidden"
      class="live__video"
      :direction="practice?.direction"
      :title="practice?.title"
    />

    <!-- Info card -->
    <VCard v-if="!cardHidden" class="live__info">
      <h2 class="live__title">
        {{ practice?.title ?? t('user.screens.practiceLive.titleFallback') }}
      </h2>
      <p class="live__master">
        {{
          t('shared.form.hostLine', {
            name: practice?.master_name ?? t('shared.form.hostFallback'),
          })
        }}
      </p>
      <span v-if="isLive" class="live__badge">
        <span class="live__badge-dot" />
        {{ t('user.screens.practiceLive.liveBadge') }}
      </span>
    </VCard>

    <!-- Actions -->
    <div class="live__actions">
      <Banner v-if="movedHere" :title="t('user.screens.practiceMove.moved.title')" />

      <!-- T-35: a well-formed deep link can name a practice that no longer
           exists -- the client cannot tell locally (it has no database), so
           the resolve call 404s and lands here. An honest error, never an
           empty screen. -->
      <VEmptyState
        v-if="resolveFailed && resolveGone"
        icon="warning"
        :title="t('user.screens.practiceLive.notFound.title')"
        :description="t('user.screens.practiceLive.notFound.text')"
      />

      <!-- Network / 5xx: not "no such practice" (FE-242) -- retryable. -->
      <VEmptyState v-else-if="resolveFailed" icon="warning" :title="t('common.loadError')">
        <VButton size="sm" :loading="resolving" @click="retryLoad">{{ t('common.retry') }}</VButton>
      </VEmptyState>

      <!-- FE-447: who the viewer is here is not known yet -- no action that
           the next answer would take away. -->
      <VSkeleton v-else-if="undecided" shape="pill" data-testid="live-undecided" />

      <!-- FE-447: the meeting__ link of a closed practice lands here. Explain at
           once, not after a tap on the way to a card that refuses. -->
      <VEmptyState
        v-else-if="closedToViewer && practicesStore.selectedClosed"
        icon="group"
        :title="t('user.screens.practiceClosed.title')"
        :description="closedPracticeText(practicesStore.selectedClosed)"
      >
        <WriteToMasterButton
          :master-id="practicesStore.selectedClosed.masterId"
          :name="practicesStore.selectedClosed.masterName"
          variant="primary"
        />
      </VEmptyState>
      <VEmptyState
        v-else-if="closedToViewer"
        icon="group"
        :title="t('user.screens.practiceUnavailable.title')"
        :description="t('user.screens.practiceUnavailable.text')"
      />

      <!-- A service newer than this page: said, not a button that cannot work. -->
      <VEmptyState
        v-else-if="unknownCall"
        icon="warning"
        :error="false"
        :title="t('user.screens.practiceLive.unknownCall.title')"
        :description="t('user.screens.practiceLive.unknownCall.text')"
      />

      <VEmptyState
        v-else-if="entry?.kind === 'cancelled'"
        icon="warning"
        :error="false"
        :title="t('user.screens.practiceLive.cancelled.title')"
        :description="t('user.screens.practiceLive.cancelled.text')"
      />

      <!-- 'unavailable': the meeting exists and there is no way in for this
           person -- his own entry could not be made, or its service is not
           connected any more. Waiting changes nothing: say so, no join button
           (i18n:user.screens.practiceLive.join). -->
      <VEmptyState
        v-else-if="entry?.kind === 'unavailable'"
        icon="warning"
        :title="t('user.screens.practiceLive.entryUnavailable')"
        :description="t('user.screens.practiceLive.entryUnavailableText')"
      />

      <!-- The practice has no call at all: the calls were off when it was
           published. -->
      <VEmptyState
        v-else-if="entry?.kind === 'none'"
        icon="warning"
        :error="false"
        :title="t('common.onlineUnavailable')"
      />

      <!-- F4, owner decision 12: no guest entry from inside the app. A person
           without a live booking is told so and sent to the practice, where
           booking is. -->
      <VEmptyState
        v-else-if="entry?.kind === 'guest'"
        icon="calendar"
        :title="t('user.screens.practiceLive.notBooked')"
        :description="t('user.screens.practiceLive.notBookedHint')"
      >
        <VButton size="sm" @click="goToPractice">{{
          t('user.screens.practiceLive.toPractice')
        }}</VButton>
      </VEmptyState>

      <!-- The practice's own master: he starts the meeting as host, inside
           VELO. Reached from his dashboard (master zone) or by his own
           published link (user zone) -- either way the same start button
           (i18n:user.screens.practiceLive.start). -->
      <template v-else-if="entry?.kind === 'host'">
        <p v-if="cameraHint" class="live__camera-hint">{{ CAMERA_HINT }}</p>
        <VButton
          variant="primary"
          size="lg"
          block
          :disabled="busy"
          :loading="busy"
          @click="enterCall"
        >
          {{ t('user.screens.practiceLive.start') }}
        </VButton>
      </template>

      <template v-else>
        <!-- A4 V2 (PROMPT №572): honest permanent-failure state, distinct from
             "still preparing". A participant has no retry action (only the
             master does, MasterDashboardView) -- this just tells the truth. -->
        <VBadge v-if="notMade" variant="error" class="live__entry-note">
          {{ notMadeText }}
        </VBadge>

        <p v-if="cameraHint" class="live__camera-hint">{{ CAMERA_HINT }}</p>

        <VButton
          variant="primary"
          size="lg"
          block
          :disabled="!canJoin || busy"
          :loading="busy"
          @click="enterCall"
        >
          <template v-if="notMade">{{ t('user.screens.practiceLive.entryPreparing') }}</template>
          <template v-else-if="entry?.kind === 'pending'">{{
            t('user.screens.practiceLive.entryPreparing2')
          }}</template>
          <template v-else>{{ t('user.screens.practiceLive.join') }}</template>
        </VButton>
      </template>

      <!-- FE-505: the call did not open; the master need not wait for it. -->
      <VButton
        v-if="canMove"
        variant="secondary"
        size="lg"
        block
        data-testid="live-move"
        @click="askToMove"
      >
        {{ t('user.screens.practiceMove.action') }}
      </VButton>
      <MoveMeetingDialog :move="move" />

      <!-- Student action -- the user zone only, and not for the practice's
           own master (he checks no one in to his own practice).
           FE-49 (product decision 2026-11-02): HIDDEN, not locked, once the
           practice has started. FE-546: nothing before the check-in window
           either, and once the check-in is done a note says so in the
           button's place. The leave button used to sit here and is gone
           entirely: it never cancelled anything, and the back control above
           already leaves the screen. -->
      <VButton
        v-if="checkinSlot === 'button'"
        variant="secondary"
        size="lg"
        block
        @click="onCheckin"
      >
        Check-in
      </VButton>
      <CheckinSentNote v-else-if="checkinSlot === 'sent'" />
      <!-- FE-546: the start is unknown, so no Check-in: another read instead. -->
      <VButton
        v-else-if="checkinSlot === 'retry'"
        variant="secondary"
        size="lg"
        block
        data-testid="live-reread"
        :loading="rereading"
        @click="rereadStart"
      >
        {{ t('common.retry') }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted, onScopeDispose, shallowRef, watch, type Component } from 'vue'
import { useNow } from '@/composables/useNow'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { useAuthStore } from '@/stores/auth'
import { useCallOutageStore } from '@/stores/callOutage'
import { usePracticesStore } from '@/stores/practices'
import { useJoinBooking, useMyBookings } from '@/composables/queries/bookings'
import { useBookingSearch } from '@/composables/queries/bookingSearch'
import { useMoveMeeting } from '@/composables/useMoveMeeting'
import { usePracticeWindows } from '@/composables/usePracticeWindows'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import { platform } from '@/platform'
import { knowsConnector, loadCallScreen } from '@/calls/registry'
import { practiceHasEnded } from '@/utils/practiceStatus'
import { closedPracticeText } from '@/utils/closedPractice'
import { VButton, VBackButton, VCard, VBadge, VEmptyState, VSkeleton } from '@/components/ui'
import Banner from '@/components/shared/Banner.vue'
import CheckinSentNote from '@/components/shared/CheckinSentNote.vue'
import MoveMeetingDialog from '@/components/shared/MoveMeetingDialog.vue'
import PracticePlaceholder from '@/components/shared/PracticePlaceholder.vue'
import WriteToMasterButton from '@/components/shared/WriteToMasterButton.vue'
import { resolveEntry } from '@/api/practices'
import { ApiResponseError, isGoneError } from '@/api/client'
import type { EntryResolveResponse } from '@/api/types'

/** The screen of the meeting's connector; it comes with the first press. */
const callScreen = shallowRef<Component | null>(null)

/** Owner decision 11, verbatim. */
const CAMERA_HINT = t('user.screens.practiceLive.desktopCameraHint')

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const practicesStore = usePracticesStore()
// The user's booking for this practice: its id for the join, joined_at, has_checkin.
const myBookings = useMyBookings()
const bookings = myBookings.bookings
const joinBooking = useJoinBooking()
const toast = useToast()

const practiceId = routeParam(route, 'practiceId')
/** The master zone mounts this same view (router: 'master-practice-live'). */
const isMasterZone = route.name === 'master-practice-live'

const entering = ref(false)

/** Reactive clock (60s tick -- the PracticeDetailView pattern) so the check-in
 * button and the live badge follow the start and end while the screen is
 * open. */
const now = useNow(60_000)

/** The route's practice only: the store may still hold the one another screen
 * opened until this one has loaded. */
const practice = computed(() =>
  practicesStore.selected?.id === practiceId ? practicesStore.selected : null,
)

/** The current user's booking for this practice (any active-ish status). */
const myBooking = computed(() =>
  bookings.value.find((b) => b.practice_id === practiceId && b.status !== 'cancelled'),
)

/** One check-in per practice: once the booking has it, the button gives way
 * to the sent note (FE-546). */
const alreadyCheckedIn = computed(() => !!myBooking.value?.has_checkin)

/**
 * FE-403: whether the practice is running now. The way here is open long
 * before the start (the dashboard's button, check-in, meeting__ links), so
 * being on this screen says nothing about the time. The window is the
 * dashboard card's (utils/bookingStatus.isLiveNow): start `<=` now `<` start +
 * duration by the client clock, since the server's 'live' status may lag it.
 * The status only rules out a practice that is cancelled or already closed.
 */
const isLive = computed((): boolean => {
  const p = practice.value
  if (!p || (p.status !== 'scheduled' && p.status !== 'live')) return false
  return new Date(p.scheduled_at).getTime() <= now.value && !practiceHasEnded(p, now.value)
})

/**
 * T-35: the server's answer for THIS user on THIS practice. null until the
 * resolve call returns; resolveFailed when it 404s (no such practice, or
 * draft/deleted -- reachable from a stale deep link). The choice is
 * deliberately NOT made here.
 */
const entry = ref<EntryResolveResponse | null>(null)
const resolveFailed = ref(false)
/** The failure is a 404/403: the practice is gone, a retry cannot help. */
const resolveGone = ref(false)
/** The resolve call is in flight (a retry shows it on the button). */
const resolving = ref(false)

/** The join button (i18n:user.screens.practiceLive.join) is enabled only
 * for 'personal' -- the one answer that carries an entry for this
 * person. */
const canJoin = computed(() => entry.value?.kind === 'personal')

/** The answers GET .../entry, which checks no audience, gives a stranger too:
 * 'guest', or 'pending' / 'failed' / 'none' while there is no meeting. */
const strangerEntry = computed((): boolean => {
  const kind = entry.value?.kind
  return kind === 'guest' || kind === 'pending' || kind === 'failed' || kind === 'none'
})

/**
 * The practice is closed to this viewer: its card is refused (BE-374), and the
 * entry is one a stranger gets. An answer that carries an entry ('personal',
 * 'host') is never taken away.
 */
const closedToViewer = computed(() => practicesStore.selectedGone && strangerEntry.value)

/** The card has nothing to say to this viewer: closed, or cancelled and refused. */
const cardHidden = computed(
  () => closedToViewer.value || (practicesStore.selectedGone && entry.value?.kind === 'cancelled'),
)

/**
 * The viewer may still turn out to be one the practice is closed to: the card
 * is not known, and either the entry or the card has not answered yet. A card
 * that failed otherwise (network, 5xx) decides nothing and holds nobody.
 */
const undecided = computed((): boolean => {
  if (practice.value || resolveFailed.value) return false
  return !entry.value || (strangerEntry.value && practicesStore.selectedError === null)
})

/** Check-in belongs to a student in the user zone; never to the practice's own
 * master, nor to a viewer the practice is closed to, nor to a cancelled
 * practice (the server refuses it). */
const studentActions = computed(
  () =>
    !isMasterZone &&
    !resolveFailed.value &&
    !closedToViewer.value &&
    !undecided.value &&
    entry.value?.kind !== 'cancelled' &&
    entry.value?.kind !== 'host',
)

// FE-472: the booking may be older than the loaded pages. Looked for when the
// server says there is one (a personal entry, or the practice's own flag), and,
// for a viewer with student actions whose entry is not 'guest', when the card
// failed: the booking is then the only source of the start (FE-546).
const bookingSearch = useBookingSearch(myBookings, () => {
  if (isMasterZone) return null
  const saidBooked = entry.value?.kind === 'personal' || practice.value?.is_booked
  const startMissing =
    practicesStore.selectedError !== null && studentActions.value && entry.value?.kind !== 'guest'
  return saidBooked || startMissing ? practiceId : null
})

const { checkinSlot: checkinSlotAt } = usePracticeWindows()

/** A retry is reading the card and the bookings again. */
const rereading = ref(false)

/** No read in flight will tell the start: the card failed and the bookings are
 *  read as far as they went. It stays so while a retry reads. A 'guest' has no
 *  check-in to read for. */
const startLost = computed((): boolean => {
  if (entry.value?.kind === 'guest') return false
  if (rereading.value) return true
  return (
    practicesStore.selectedError !== null &&
    myBookings.settled.value &&
    !bookingSearch.searching.value
  )
})

/** What stands in the check-in place (usePracticeWindows.checkinSlot). The
 *  start is the card's; a card that did not load leaves the booking's copy.
 *  With neither there is nothing to judge by: a retry, never the button. */
const checkinSlot = computed((): 'button' | 'sent' | 'retry' | null => {
  if (!studentActions.value) return null
  const start = practice.value?.scheduled_at ?? myBooking.value?.practice.scheduled_at
  if (!start) return startLost.value ? 'retry' : null
  return checkinSlotAt(new Date(start).getTime(), alreadyCheckedIn.value, now.value)
})

/** The meeting is one this build has no screen for. */
const unknownCall = computed((): boolean => {
  const connector = entry.value?.connector
  return typeof connector === 'string' && !knowsConnector(connector)
})

/** The meeting was not made: an attempt failed, or no service had a place. */
const notMade = computed(() => entry.value?.kind === 'failed' || entry.value?.kind === 'no_place')
/** That there was no place its own master alone is told. */
const notMadeText = computed(() => {
  if (entry.value?.kind === 'no_place') return t('masterScreens.masterDashboard.meetingNoPlace')
  return t('user.screens.practiceLive.meetingFailed')
})

/** The practice went on at another service, and this person takes part in it. */
const movedHere = computed(() => {
  const kind = entry.value?.kind
  return (kind === 'personal' || kind === 'pending') && entry.value?.meeting_fallback === true
})

const outage = useCallOutageStore()
/** The move leaves the master here, in front of the button that starts the new call. */
const move = useMoveMeeting(
  (moved) => {
    entry.value = moved
  },
  () => void loadEntry(),
)

function askToMove(): void {
  move.ask({ practiceId, generation: entry.value?.meeting_generation ?? 0 }, 'choice')
}

/** The practice's own master, and its call does not open: tried, or said by the server. */
const canMove = computed(() => {
  const kind = entry.value?.kind
  if (resolveFailed.value || entry.value?.meeting_can_move !== true) return false
  if (practice.value?.master_id !== authStore.user?.id) return false
  return kind === 'unavailable' || (kind === 'host' && outage.isDown(practiceId))
})

/** What follows the call: the feedback, or the dashboard of its own master. */
const after = computed(() =>
  entry.value?.kind === 'host'
    ? { name: 'master-dashboard' }
    : { name: 'user-feedback', params: { practiceId } },
)

/** The call screen is open: over this one, or on its way to take the page. */
const callOpen = ref(false)
/** The way in is held, with its spinner. */
const busy = computed(() => entering.value || callOpen.value)

/** How the others in the call see this person. */
const selfName = computed(() => {
  const user = authStore.user
  const own = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  const asMaster = entry.value?.kind === 'host' ? practice.value?.master_name : null
  return asMaster || own || t('user.screens.meetCall.guest')
})

/** The camera hint: where an entry button is on screen and the host app is
 * known to black out the camera (platform.cameraBlockedByHost). */
const cameraHint = computed(() => {
  const kind = entry.value?.kind
  const entryOnScreen = kind === 'personal' || kind === 'pending' || kind === 'host'
  return entryOnScreen && !unknownCall.value && platform.cameraBlockedByHost()
})

// -- Actions --

/**
 * Check in to the booking if not joined yet: joined_at is set by the press
 * that enters. A 409 "Already joined" is not an error, and no failure here
 * keeps the person out -- entering is still the right action. The practice's
 * own master has no booking to mark.
 */
async function markJoined(): Promise<void> {
  if (!canJoin.value) return
  await bookingSearch.ensure()
  const booking = myBooking.value
  if (bookingSearch.unresolved.value) toast.error(t('storeErrors.bookings.join'))
  if (booking && booking.joined_at === null) {
    try {
      await joinBooking.mutateAsync(booking.id)
    } catch (e) {
      // FE-78.2: the gate keys on the machine status (the join endpoint's
      // only 409 is "already joined"), never on the human-readable text.
      if (!(e instanceof ApiResponseError && e.status === 409)) {
        toast.error(extractApiError(e, t('storeErrors.bookings.join')))
      }
    }
  }
}

/** The call screen is done: on to what follows a practice, or back here. */
async function onCallClosed(attended: boolean): Promise<void> {
  if (attended) {
    try {
      await router.push(after.value)
    } finally {
      // The next page did not come: this screen is better than an empty one.
      callOpen.value = false
    }
    return
  }
  callOpen.value = false
  // Whatever turned the person back may have changed the entry too.
  void loadEntry()
}

/**
 * The practice goes on in another meeting: from the call straight into it. The
 * master brings his own way in; anybody else is asked about anew, and until the
 * answer the button here is held: it would still open the call that was left.
 */
async function onCallMoved(moved: EntryResolveResponse | null): Promise<void> {
  const left = entry.value?.meeting_generation ?? 0
  callOpen.value = false
  await holdEntering(async () => {
    if (moved) entry.value = moved
    else await loadEntry()
    if (gone || resolveFailed.value) return
    if ((entry.value?.meeting_generation ?? 0) > left) await openCall()
  })
}

/** The new service may take a moment to register everybody booked. */
const REGISTERING_ASK_MS = 5_000
let registering: ReturnType<typeof setTimeout> | null = null

async function askOnce(): Promise<void> {
  const answer = await resolveEntry(practiceId).catch(() => null)
  // Told otherwise meanwhile, or the screen is gone.
  if (registering === null) return
  if (answer) entry.value = answer
  else askRegistered()
}

function askRegistered(): void {
  registering = setTimeout(() => void askOnce(), REGISTERING_ASK_MS)
}

function stopAsking(): void {
  if (registering !== null) clearTimeout(registering)
  registering = null
}

watch(entry, (now) => {
  stopAsking()
  if (now?.kind === 'pending' && movedHere.value) askRegistered()
})
onScopeDispose(stopAsking)

/**
 * Open the call screen of the meeting's connector. Its code loads under the
 * button's own spinner; when it does not come, the button is there again and
 * says why. (chunk-reload.ts reloads the page first, once a minute at most.)
 */
async function openCall(): Promise<void> {
  const connector = entry.value?.connector
  if (!connector || unknownCall.value) return
  if (entry.value?.kind !== 'personal' && entry.value?.kind !== 'host') return
  try {
    callScreen.value = await loadCallScreen(connector)
    if (!gone) callOpen.value = true
  } catch {
    toast.error(t('user.screens.practiceLive.toast.entryFailed'))
  }
}

/** The screen is gone: nothing may take the page over on its behalf. */
let gone = false
onScopeDispose(() => {
  gone = true
})

/** Keep the way in held, with its spinner, until `work` is done. */
async function holdEntering(work: () => Promise<void>): Promise<void> {
  entering.value = true
  try {
    await work()
  } finally {
    entering.value = false
  }
}

/** The button: join (i18n:user.screens.practiceLive.join) or, for the
 *  practice's own master, start (i18n:user.screens.practiceLive.start). */
async function enterCall(): Promise<void> {
  if (busy.value) return
  await holdEntering(openCall)
}

/** Read the two sources of the practice's start again (FE-546): the card, and
 *  the bookings with the pages a failed search left unread. */
async function rereadStart(): Promise<void> {
  rereading.value = true
  try {
    await Promise.all([practicesStore.fetchPractice(practiceId), myBookings.refetch()])
    await bookingSearch.ensure()
  } finally {
    rereading.value = false
  }
}

/** The load error's retry: the entry, and both sources of the start. */
function retryLoad(): void {
  void rereadStart()
  void loadEntry()
}

function onCheckin(): void {
  void router.push({ name: 'user-checkin', params: { practiceId } })
}

/** Not booked: the practice screen, where booking is. */
function goToPractice(): void {
  void router.push({ name: 'practice-detail', params: { id: practiceId } })
}

/** `Back arrow -> the zone's dashboard` (breaks the check-in `<->` live loop). */
function goBack(): void {
  void router.push({ name: isMasterZone ? 'master-dashboard' : 'user-dashboard' })
}

/** T-35: how THIS user enters. Failure here is not a toast -- this screen's
 * whole purpose is entering the practice, so it becomes the screen's state. */
async function loadEntry(): Promise<void> {
  resolving.value = true
  try {
    entry.value = await resolveEntry(practiceId)
    resolveFailed.value = false
  } catch (e) {
    resolveFailed.value = true
    resolveGone.value = isGoneError(e)
  } finally {
    resolving.value = false
  }
}

onMounted(async () => {
  // Always refetched (a cached copy shows meanwhile): the live badge reads the
  // time and status, and a copy an earlier screen left may predate a move or a
  // cancellation (FE-403).
  void practicesStore.fetchPractice(practiceId)
  await loadEntry()
})
</script>

<style scoped>
.live {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  /* Horizontal rail comes from MobileLayout (--velo-rail-pad-x); only vertical
     padding here so content sits on the single 24px rail (no double inset).
     NO top padding: this route is headerless (FE-48), so MobileLayout already
     clears the top by --velo-fog-headerless-top -- the ONE shared default
     every headerless screen sits on. Our own padding here is how the back
     button ended up 61px down (34 shared + 27 local); the shared token is
     the single knob for the top clearance across all screens. */
  padding: 0 0 var(--space-5);
  min-height: 100%;
}

/* Back button: arrow-only DS pill, top-left (not stretched by the flex column). */
.live__back {
  align-self: flex-start;
}

/* Direction placeholder: PracticePlaceholder already carries the
   336x199 aspect, glass-blue background, white border and glow shadow.
   Layout-only overrides here. */
.live__video {
  align-self: center;
}

/* Info card */
.live__info {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2);
}

.live__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.live__master {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* t('user.screens.practiceLive.liveBadge') badge */
.live__badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-xl);
  background: var(--velo-glass-teal-30);
  border: 1px solid var(--velo-teal-400);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-teal-700);
}

.live__badge-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  background: var(--velo-teal-400);
}

/* Actions */
.live__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: auto;
}

.live__entry-note {
  align-self: center;
  /* FE-240: the long error wraps on a narrow screen instead of running past
     its edge (the kit's VBadge is white-space: nowrap). */
  max-width: 100%;
  white-space: normal;
  text-align: center;
}

/* F4: the camera hint (owner decision 11) -- plain secondary text above the
   entry button, not a warning badge: nothing is broken, the camera just
   lives in the home-screen app. */
.live__camera-hint {
  margin: 0;
  text-align: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
