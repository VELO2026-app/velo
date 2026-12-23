<!--
  VELO Frontend -- PracticeLiveView (screen 14, Practice-Live)

  The practice screen: where a person ENTERS the practice. Since Standalone
  F4 Zoom runs inside VELO -- the Meeting SDK (client view) -- and no Zoom
  link is ever opened. ONE view, two zones (the SchoolPageView
  pattern): the user zone mounts it as 'practice-live', the master zone as
  'master-practice-live'. The zone only picks the back target and hides the
  student-only actions; WHAT the person may do is the server's answer.

  Layout (top -> bottom):
    - Video placeholder (the meeting itself takes over the whole page once
      entered -- client view draws its own full-page UI)
    - Info card: title + master + the live badge
      (i18n:user.screens.practiceLive.liveBadge), the badge only while the
      practice runs (FE-403)
    - Actions, by the server's answer (GET /practices/{id}/entry):
        personal  -- join (i18n:user.screens.practiceLive.join): join (sets
                     joined_at), then the SDK as attendee
        host      -- start (i18n:user.screens.practiceLive.start): the SDK as
                     host (the practice's own master)
        guest     -- not booked: the not-booked notice
                     (i18n:user.screens.practiceLive.notBooked) and the way to
                     the practice
                     (owner decision 12: no guest entry from the app)
        pending / failed / unavailable / cancelled -- honest states
      A viewer the practice is closed to (its card answers 403 / 404 while
      the answer is guest / pending / failed) gets the explanation in place of
      all of the above (FE-447): whose it is and the way to write to them
      (i18n:user.screens.practiceClosed.title), or, on a plain 404,
      i18n:user.screens.practiceUnavailable.text. Until the card has answered
      such a viewer sees no action at all.
      + Check-in -- the student action, user zone only; hidden once done or
        once the practice has started (FE-49, product decision 2026-11-02 --
        the same decision removed the leave control: it only ever left the
        screen, which the back control above already does)
      + the camera hint where the host app blocks the camera (Telegram iOS)

  Entering (onEnter / onStart): POST .../zoom/sdk-join for the parameters,
  then platform/zoom-sdk.ts loads the SDK and joins. Leaving is the SDK's
  own leaveUrl -- a full page load: the student lands on the feedback
  screen, the master on his dashboard. The back control (i18n:ui.back) while
  in the meeting leaves it the same way.

  A practice on meet (entry.platform, BE-400) is entered through our own call
  screen instead (FE-197): the same buttons open meetCall/MeetCall.vue over
  the page, which checks the camera first and asks for the entry itself. It
  lands on the same two screens afterwards; closed before the call, it gives
  this screen back.

  A session on meet may go on in Zoom (FE-505, BE-407): its master moves it
  when the call does not work. From the call both the master and the person
  booked come straight into Zoom through this screen; whoever opens it later
  sees where the session went (i18n:user.screens.meetCall.end.moved.title).

  This screen is also the DEEP LINK target (startapp=zoom__<22>). A code of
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
      :is="MeetCall"
      v-if="callOpen && MeetCall"
      :practice-id="practiceId"
      :title="practice?.title ?? t('user.screens.practiceLive.titleFallback')"
      :is-host="zoomEntry?.kind === 'host'"
      :self-name="selfName"
      :self-avatar-url="authStore.user?.avatar_url ?? undefined"
      :host-avatar-url="practice?.master_avatar_url ?? undefined"
      :is-private="practice?.practice_type === 'one_on_one'"
      :prepare="markJoined"
      @close="onCallClosed"
      @zoom="onCallMoved"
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
      <Banner v-if="movedHere" :title="t('user.screens.meetCall.end.moved.title')" />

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
        <VButton size="sm" :loading="resolving" @click="loadEntry">{{ t('common.retry') }}</VButton>
      </VEmptyState>

      <!-- FE-447: who the viewer is here is not known yet -- no action that
           the next answer would take away. -->
      <VSkeleton v-else-if="undecided" shape="pill" data-testid="live-undecided" />

      <!-- FE-447: the zoom__ link of a closed practice lands here. Explain at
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

      <!-- F4: the server has no Meeting SDK keys (or runs the Zoom stub).
           Said out loud instead of a button that cannot work. -->
      <VEmptyState
        v-else-if="sdkNotConfigured"
        icon="warning"
        :error="false"
        :title="t('user.screens.practiceLive.zoomNotConfigured')"
        :description="t('user.screens.practiceLive.zoomServerBroken')"
      />

      <VEmptyState
        v-else-if="zoomEntry?.kind === 'cancelled'"
        icon="warning"
        :error="false"
        :title="t('user.screens.practiceLive.cancelled.title')"
        :description="t('user.screens.practiceLive.cancelled.text')"
      />

      <!-- Links (3 October): 'unavailable' -- the meeting exists and this
           person holds a live booking, but their personal entry could not be
           made (resolve_zoom_entry: nothing retries it, so «ask the master to
           retry» would be a lie). No way in -- say so, no join button
           (i18n:user.screens.practiceLive.join). -->
      <VEmptyState
        v-else-if="zoomEntry?.kind === 'unavailable'"
        icon="warning"
        :title="
          onMeet
            ? t('user.screens.meetCall.entry.unavailable')
            : t('user.screens.practiceLive.entryUnavailable')
        "
        :description="
          onMeet
            ? t('user.screens.meetCall.entry.unavailableText')
            : t('user.screens.practiceLive.registrationFailed')
        "
      />

      <!-- F4, owner decision 12: no guest entry from inside the app. A person
           without a live booking is told so and sent to the practice, where
           booking is. -->
      <VEmptyState
        v-else-if="zoomEntry?.kind === 'guest'"
        icon="calendar"
        :title="t('user.screens.practiceLive.notBooked')"
        :description="
          onMeet
            ? t('user.screens.meetCall.entry.notBookedHint')
            : t('user.screens.practiceLive.notBookedHint')
        "
      >
        <VButton size="sm" @click="goToPractice">{{
          t('user.screens.practiceLive.toPractice')
        }}</VButton>
      </VEmptyState>

      <!-- The practice's own master: he starts the meeting as host, inside
           VELO. Reached from his dashboard (master zone) or by his own
           published link (user zone) -- either way the same start button
           (i18n:user.screens.practiceLive.start). -->
      <template v-else-if="zoomEntry?.kind === 'host'">
        <p v-if="cameraHint" class="live__camera-hint">{{ CAMERA_HINT }}</p>
        <VButton
          variant="primary"
          size="lg"
          block
          :disabled="entering"
          :loading="entering"
          @click="onStart"
        >
          {{ t('user.screens.practiceLive.start') }}
        </VButton>
      </template>

      <template v-else>
        <!-- A4 V2 (PROMPT №572): honest permanent-failure state, distinct from
             "still preparing". A participant has no retry action (only the
             master does, MasterDashboardView) -- this just tells the truth. -->
        <VBadge v-if="zoomEntry?.kind === 'failed'" variant="error" class="live__zoom-note">
          {{ t('user.screens.practiceLive.zoomFailed') }}
        </VBadge>

        <p v-if="cameraHint" class="live__camera-hint">{{ CAMERA_HINT }}</p>

        <VButton
          variant="primary"
          size="lg"
          block
          :disabled="!canJoin || entering"
          :loading="entering"
          @click="onEnter"
        >
          <template v-if="zoomEntry?.kind === 'failed'">{{
            t('user.screens.practiceLive.entryPreparing')
          }}</template>
          <template v-else-if="zoomEntry?.kind === 'pending'">{{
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
        @click="move.ask(practiceId, 'choice')"
      >
        {{ t('user.screens.meetCall.move.action') }}
      </VButton>
      <MoveToZoomDialog :move="move" />

      <!-- Student action -- the user zone only, and not for the practice's
           own master (he checks no one in to his own practice).
           FE-49 (product decision 2026-11-02): HIDDEN, not locked, once the
           check-in is done or the practice has started -- a locked
           "checked-in" plate told a person what he already knew. The leave
           button used to sit here and is gone entirely: it never cancelled
           anything, and the back control above already leaves the screen. -->
      <VButton
        v-if="studentActions && !alreadyCheckedIn && !practiceStarted"
        variant="secondary"
        size="lg"
        block
        @click="onCheckin"
      >
        Check-in
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted, onScopeDispose, shallowRef, watch } from 'vue'
import { useNow } from '@/composables/useNow'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { useAuthStore } from '@/stores/auth'
import { useMeetOutageStore } from '@/stores/meetOutage'
import { usePracticesStore } from '@/stores/practices'
import { useJoinBooking, useMyBookings } from '@/composables/queries/bookings'
import { useBookingSearch } from '@/composables/queries/bookingSearch'
import { useMoveToZoom } from '@/composables/useMoveToZoom'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import { platform } from '@/platform'
import { isOptionEnabled } from '@/platform/instance'
import {
  appUrl,
  enterZoomMeeting,
  leaveZoomMeeting,
  setZoomInsetTop,
  zoomSdkLoaded,
} from '@/platform/zoom-sdk'
import { useSafeArea } from '@/composables/useSafeArea'
import { practiceHasEnded } from '@/utils/practiceStatus'
import { closedPracticeText } from '@/utils/closedPractice'
import { wentToZoom } from '@/utils/zoomEntryState'
import { VButton, VBackButton, VCard, VBadge, VEmptyState, VSkeleton } from '@/components/ui'
import Banner from '@/components/shared/Banner.vue'
import MoveToZoomDialog from '@/components/shared/MoveToZoomDialog.vue'
import PracticePlaceholder from '@/components/shared/PracticePlaceholder.vue'
import WriteToMasterButton from '@/components/shared/WriteToMasterButton.vue'
import { joinZoomSdk, resolveEntry } from '@/api/practices'
import { ApiResponseError, isGoneError } from '@/api/client'
import type { EntryResolveResponse } from '@/api/types'

/** The call screen comes with the first press: a Zoom practice never loads it. */
const MeetCall = shallowRef<typeof import('./meetCall/MeetCall.vue').default | null>(null)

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

/** F4 fix: the top safe area the meeting's root keeps clear -- the SAME
 * source as every screen of ours (Telegram fullscreen controls, or
 * env(safe-area-inset-top) in the installed app). */
const { contentSafeTopCss } = useSafeArea()
/** True from the moment the SDK is handed the page until a failure takes
 * it back -- while true, a changed inset follows into the meeting. */
let inMeeting = false
watch(contentSafeTopCss, (value) => {
  if (inMeeting) setZoomInsetTop(value)
})

/** The route's practice only: the store may still hold the one another screen
 * opened until this one has loaded. */
const practice = computed(() =>
  practicesStore.selected?.id === practiceId ? practicesStore.selected : null,
)

/** The current user's booking for this practice (any active-ish status). */
const myBooking = computed(() =>
  bookings.value.find((b) => b.practice_id === practiceId && b.status !== 'cancelled'),
)

/** One check-in per practice: once the booking has it, the button hides
 * (FE-49 -- it used to lock with a "checked-in" label). */
const alreadyCheckedIn = computed(() => !!myBooking.value?.has_checkin)

/**
 * FE-49 (product decision 2026-11-02): true once the practice's start time has passed -- the
 * check-in button hides with it, the same boundary CheckinView's submit
 * fail-closes on (№444). Same predicate as PracticeDetailView.practiceStarted.
 */
const practiceStarted = computed((): boolean => {
  if (!practice.value) return false
  return new Date(practice.value.scheduled_at).getTime() <= now.value
})

/**
 * FE-403: whether the practice is running now. The way here is open long
 * before the start (the dashboard's Zoom button, check-in, zoom__ links), so
 * being on this screen says nothing about the time. The window is the
 * dashboard card's (utils/bookingStatus.isLiveNow): start `<=` now `<` start +
 * duration by the client clock, since the server's 'live' status may lag it.
 * The status only rules out a practice that is cancelled or already closed.
 */
const isLive = computed((): boolean => {
  const p = practice.value
  if (!p || (p.status !== 'scheduled' && p.status !== 'live')) return false
  return practiceStarted.value && !practiceHasEnded(p, now.value)
})

/**
 * T-35: the server's answer for THIS user on THIS practice. null until the
 * resolve call returns; resolveFailed when it 404s (no such practice, or
 * draft/deleted -- reachable from a stale deep link). The choice is
 * deliberately NOT made here.
 */
const zoomEntry = ref<EntryResolveResponse | null>(null)
const resolveFailed = ref(false)
/** The failure is a 404/403: the practice is gone, a retry cannot help. */
const resolveGone = ref(false)
/** The resolve call is in flight (a retry shows it on the button). */
const resolving = ref(false)
/** F4: sdk-join answered zoom_sdk_not_configured -- no SDK keys here. */
const sdkNotConfigured = ref(false)

// FE-472: the booking may be older than the loaded pages. Looked for only when
// the server says there is one -- a personal entry, or the practice's own flag.
const bookingSearch = useBookingSearch(myBookings, () =>
  !isMasterZone && (zoomEntry.value?.kind === 'personal' || practice.value?.is_booked)
    ? practiceId
    : null,
)

/** The join button (i18n:user.screens.practiceLive.join) is enabled only
 * for 'personal' -- the one answer that carries an entry for this
 * person. */
const canJoin = computed(() => zoomEntry.value?.kind === 'personal')

/** The answers GET .../entry, which checks no audience, gives a stranger too:
 * 'guest', or 'pending' / 'failed' while there is no meeting yet. */
const strangerEntry = computed((): boolean => {
  const kind = zoomEntry.value?.kind
  return kind === 'guest' || kind === 'pending' || kind === 'failed'
})

/**
 * The practice is closed to this viewer: its card is refused (BE-374), and the
 * entry is one a stranger gets. An answer that carries an entry ('personal',
 * 'host') is never taken away.
 */
const closedToViewer = computed(() => practicesStore.selectedGone && strangerEntry.value)

/** The card has nothing to say to this viewer: closed, or cancelled and refused. */
const cardHidden = computed(
  () =>
    closedToViewer.value || (practicesStore.selectedGone && zoomEntry.value?.kind === 'cancelled'),
)

/**
 * The viewer may still turn out to be one the practice is closed to: the card
 * is not known, and either the entry or the card has not answered yet. A card
 * that failed otherwise (network, 5xx) decides nothing and holds nobody.
 */
const undecided = computed((): boolean => {
  if (practice.value || resolveFailed.value) return false
  return !zoomEntry.value || (strangerEntry.value && practicesStore.selectedError === null)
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
    zoomEntry.value?.kind !== 'cancelled' &&
    zoomEntry.value?.kind !== 'host',
)

/** The meeting of this practice is on meet, not on Zoom. */
const onMeet = computed(() => zoomEntry.value?.platform === 'meet')

/** The session went to Zoom in place of meet, and this person takes part in it. */
const movedHere = computed(() => {
  const entry = zoomEntry.value
  if (entry?.kind !== 'personal' && entry?.kind !== 'pending') return false
  return wentToZoom({
    meeting_platform: entry.platform,
    meeting_fallback: entry.meeting_fallback,
  })
})

const outage = useMeetOutageStore()
/** The move leaves the master here, in front of the button that starts Zoom. */
const move = useMoveToZoom(
  (entry) => {
    zoomEntry.value = entry
  },
  () => void loadEntry(),
)

/** The practice's own master, and its call does not open: tried, or said by the server. */
const canMove = computed(() => {
  const kind = zoomEntry.value?.kind
  if (!onMeet.value || resolveFailed.value || !isOptionEnabled('zoom')) return false
  if (practice.value?.master_id !== authStore.user?.id) return false
  return (
    kind === 'failed' || kind === 'unavailable' || (kind === 'host' && outage.isDown(practiceId))
  )
})

/** The call screen (meet) is open over this one. */
const callOpen = ref(false)

/** How the others in the call see this person. */
const selfName = computed(() => {
  const user = authStore.user
  const own = [user?.first_name, user?.last_name].filter(Boolean).join(' ')
  const asMaster = zoomEntry.value?.kind === 'host' ? practice.value?.master_name : null
  return asMaster || own || t('user.screens.meetCall.guest')
})

/** The camera hint: where an entry button is on screen and the host app is
 * known to black out the camera (platform.cameraBlockedByHost). */
const cameraHint = computed(() => {
  const kind = zoomEntry.value?.kind
  const entryOnScreen = kind === 'personal' || kind === 'pending' || kind === 'host'
  return entryOnScreen && !sdkNotConfigured.value && platform.cameraBlockedByHost()
})

// -- Actions --

/**
 * Ask the server for this person's SDK parameters and enter. Resolves once
 * the SDK has joined (it then owns the page until leaveUrl reloads it).
 * Every refusal is shown, none is swallowed:
 *   `zoom_sdk_not_configured -> the screen says so instead of the button;`
 *   `zoom_entry_not_joinable -> the state changed under us: re-resolve;`
 *   `anything else          -> its phrase, or a plain «try again».`
 */
async function enterThroughSdk(): Promise<void> {
  let params
  try {
    params = await joinZoomSdk(practiceId)
  } catch (e) {
    if (e instanceof ApiResponseError && e.code === 'zoom_sdk_not_configured') {
      sdkNotConfigured.value = true
      return
    }
    if (e instanceof ApiResponseError && e.code === 'zoom_entry_not_joinable') {
      toast.info(t('user.screens.practiceLive.toast.stateChanged'))
      await loadEntry()
      return
    }
    toast.error(extractApiError(e, t('user.screens.practiceLive.toast.zoomOpenFailed')))
    return
  }
  if (gone) return
  // The student leaves to his feedback screen; the master to his dashboard
  // (he has no feedback screen of his own).
  const leaveTo =
    params.role === 1
      ? router.resolve({ name: 'master-dashboard' })
      : router.resolve({ name: 'user-feedback', params: { practiceId } })
  inMeeting = true
  try {
    await enterZoomMeeting(params, appUrl(leaveTo.href), {
      insetTop: contentSafeTopCss.value,
    })
  } catch {
    // enterZoomMeeting has already taken its style off again.
    inMeeting = false
    toast.error(t('user.screens.practiceLive.toast.zoomOpenFailed'))
  }
}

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
      await router.push(
        zoomEntry.value?.kind === 'host'
          ? { name: 'master-dashboard' }
          : { name: 'user-feedback', params: { practiceId } },
      )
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
 * The session goes on in Zoom: from the call straight into it. The master
 * brings his own way in; anybody else is asked about anew, and until the answer
 * the button here is held: it would still open the call that was left.
 */
async function onCallMoved(entry: EntryResolveResponse | null): Promise<void> {
  callOpen.value = false
  await holdEntering(async () => {
    if (entry) zoomEntry.value = entry
    else await loadEntry()
    if (gone || resolveFailed.value || onMeet.value) return
    if (canJoin.value || zoomEntry.value?.kind === 'host') await intoZoom()
  })
}

/** Zoom takes a moment to register everybody booked after a move. */
const REGISTERING_ASK_MS = 5_000
let registering: ReturnType<typeof setTimeout> | null = null

async function askOnce(): Promise<void> {
  const entry = await resolveEntry(practiceId).catch(() => null)
  // Told otherwise meanwhile, or the screen is gone.
  if (registering === null) return
  if (entry) zoomEntry.value = entry
  else askRegistered()
}

function askRegistered(): void {
  registering = setTimeout(() => void askOnce(), REGISTERING_ASK_MS)
}

function stopAsking(): void {
  if (registering !== null) clearTimeout(registering)
  registering = null
}

watch(zoomEntry, (entry) => {
  stopAsking()
  if (entry?.kind === 'pending' && movedHere.value) askRegistered()
})
onScopeDispose(stopAsking)

/**
 * Open the call screen. Its code loads under the button's own spinner; when it
 * does not come, the button is there again and says why. (chunk-reload.ts
 * reloads the page first, once a minute at most.)
 */
async function openCall(): Promise<void> {
  entering.value = true
  try {
    MeetCall.value ??= (await import('./meetCall/MeetCall.vue')).default
    callOpen.value = true
  } catch {
    toast.error(t('user.screens.meetCall.end.failed.title'))
  } finally {
    entering.value = false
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

/** Mark the booking, if there is one to mark, and enter Zoom. */
async function intoZoom(): Promise<void> {
  await markJoined()
  try {
    platform.hapticFeedback('medium')
  } catch {
    /* silent fallback */
  }
  await enterThroughSdk()
}

/**
 * Enter (the join button, i18n:user.screens.practiceLive.join, personal):
 * mark the booking, then enter. On meet the call screen opens first and marks
 * it when the person goes in from there.
 */
async function onEnter(): Promise<void> {
  if (!canJoin.value || entering.value) return
  if (onMeet.value) {
    await openCall()
    return
  }
  await holdEntering(intoZoom)
}

/** Start (the host button, i18n:user.screens.practiceLive.start): the
 *  practice's own master starts the meeting in VELO. */
async function onStart(): Promise<void> {
  if (zoomEntry.value?.kind !== 'host' || entering.value) return
  if (onMeet.value) {
    await openCall()
    return
  }
  await holdEntering(intoZoom)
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
    zoomEntry.value = await resolveEntry(practiceId)
    resolveFailed.value = false
  } catch (e) {
    resolveFailed.value = true
    resolveGone.value = isGoneError(e)
  } finally {
    resolving.value = false
  }
}

// Inside the meeting the SDK owns the page; any in-app navigation away
// (the arrow, the system back gesture) leaves the meeting instead, and the
// SDK's leaveUrl then reloads the app where it belongs.
onBeforeRouteLeave(() => {
  if (zoomSdkLoaded()) {
    leaveZoomMeeting()
    return false
  }
  return true
})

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

.live__zoom-note {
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
