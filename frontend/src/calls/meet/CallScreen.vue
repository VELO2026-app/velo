<!--
  VELO Frontend -- the screen of a call on meet (FE-197; calls/registry.ts)

  Everything from the check of the camera to "the meeting is over", in the
  instance's own look: the skin's page background stays, the app under it is
  hidden and out of reach while the call is open.

  What happens is decided in composables/useMeetCall.ts (the connection) and
  composables/useMeetMedia.ts (this device); this file maps their state to one
  of three places:
    lobby -- the check, the entry, waiting for the host (MeetLobby)
    stage -- the people, also while the connection is being restored (MeetStage)
    end   -- why the call is over or did not start, and the way on

  The voices are played here, not in the tiles: a change of arrangement must
  not cut anybody's sound.

  When the call does not work the session may go on at the next service
  (FE-505), when there is one. The host
  is asked about it once the call has been gone for half a minute, and can ask
  for it himself from the settings and from the end screen; the others see the
  end screen turn into the way there.

  The host also has a timer in the header (MeetTimer, FE-517): it is theirs
  alone, nothing of it goes to the others. When the time is out a line says so
  in the middle of a dimmed and blurred screen for a few seconds (FE-557): the
  counter, the controls and the line about what is wrong stay above it, and
  presses go through. It is not drawn under a dialog or a sheet of the call,
  and a line that is due waits for them to go. The timer's own sheet is closed
  when the time is out; opened again, it hides the line, and the seconds run on
  under it.

  Beside the timer is the background music (FE-547), which everybody hears:
  useMeetMusic stands between the devices and the call and puts the music into
  the microphone's track. A card under the header says what it does
  (MeetMusicStrip), and a panel holds its controls (MeetMusic). The panel is no
  dialog (FE-560, DSGN-83): on a phone it lies over the people, who are dimmed
  and out of reach, while the header, the card and the controls of the call stay
  in use; on a computer it stands beside them.

  Emits `close`: `attended` says whether the person was in the call, the
  practice screen decides where they go next. Emits `moved` when they go on to
  the new meeting: with the host's own way in when it was he who moved it.
-->

<template>
  <Teleport to="body">
    <div
      ref="root"
      class="meet"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      tabindex="-1"
      data-testid="meet-call"
      :data-phase="place === 'lobby' ? step : phase"
      :style="{ '--meet-top': contentSafeTopCss }"
    >
      <header class="meet__header" :class="{ 'meet__header--stage': place === 'stage' }">
        <VBackButton v-if="!gone && step === 'check' && place === 'lobby'" @click="close" />
        <!-- DSGN-83: on the stage the header carries the brand's app icon, the
             logo lockup cannot be read at this size. -->
        <img
          v-else-if="place === 'stage'"
          :src="SKIN_IMAGE.favicon"
          :alt="t('common.brandName')"
          class="meet__logo"
          width="36"
          height="36"
        />
        <!-- The end screen carries the logo itself, large. -->
        <VeloLogo v-else-if="place !== 'end'" :size="56" class="meet__logo" />
        <div class="meet__heading">
          <p class="meet__title">{{ title }}</p>
          <p v-if="place === 'stage'" class="meet__count">
            {{
              call.people.value.length > 0
                ? t('user.screens.meetCall.inCall', { n: call.people.value.length + 1 })
                : t('user.screens.meetCall.onlyYou')
            }}
          </p>
        </div>
        <div v-if="isHost && place === 'stage'" class="meet__tools">
          <MeetTimer
            v-model:open="timerOpen"
            :speaker-id="media.speakerId.value"
            :covered="covered"
            @telling="timeUp = $event"
          />
          <MeetMusicButton
            ref="musicButton"
            :open="musicOpen"
            :panel="MUSIC_PANEL"
            :on="music.on.value"
            @toggle="toggleMusic"
          />
        </div>
      </header>

      <div class="meet__lines">
        <Transition name="meet-note">
          <div v-if="note" class="meet__note" role="status" data-testid="meet-note">
            <VLoader v-if="note.spins" class="meet__note-icon" size="sm" aria-hidden="true" />
            <IconWarning v-else class="meet__note-icon" :size="18" />
            <span>{{ note.text }}</span>
            <VButton v-if="note.action" size="sm" @click="note.action.run">{{
              note.action.label
            }}</VButton>
          </div>
        </Transition>
      </div>

      <MeetMusicStrip
        v-if="isHost && place === 'stage'"
        class="meet__strip"
        :music="music"
        :heard="heard"
        :mic="media.mic.on.value"
        :open="musicShown"
      />

      <div v-if="!gone" class="meet__body">
        <main class="meet__place" :inert="musicOver">
          <Transition name="meet-place" mode="out-in">
            <MeetLobby
              v-if="place === 'lobby'"
              :step="step"
              :name="selfName"
              :avatar-url="selfAvatarUrl"
              :is-host="isHost"
              :media="media"
              :wide="wide"
              :entering="preparing"
              @enter="enter"
            />
            <MeetStage
              v-else-if="place === 'stage'"
              :class="{ 'meet__stage--away': phase === 'reconnecting' }"
              :people="call.people.value"
              :me="me"
              :is-host="isHost"
              :host-avatar-url="hostAvatarUrl"
              :view="view"
              :pinned="pinned"
              :speaking="call.speaking.value"
              :self-speaking="call.selfSpeaking.value"
              :main-speaker="call.mainSpeaker.value"
              @pin="pin"
              @picture="call.setPicture"
            />
            <MeetEnd
              v-else
              :phase="phase"
              :opens-at="call.opensAt.value"
              :attended="attended"
              :is-host="isHost"
              :may-move="canMove"
              @retry="enter"
              @close="close"
              @move="askMove"
              @follow="goOn(null)"
            />
          </Transition>
        </main>
        <template v-if="musicShown">
          <div
            v-if="musicOver"
            class="meet__scrim"
            aria-hidden="true"
            data-testid="meet-music-scrim"
            @click="shutMusic"
          />
          <MeetMusic
            :id="MUSIC_PANEL"
            class="meet__music"
            :class="{ 'meet__music--over': musicOver }"
            :music="music"
            :heard="heard"
            @close="shutMusic"
          />
        </template>
      </div>

      <footer v-if="!gone && place !== 'end'" class="meet__footer">
        <MeetBar
          :media="media"
          :view="view"
          :can-arrange="place === 'stage' && call.people.value.length > 1"
          :can-settle="!wide || step !== 'check'"
          :can-leave="step !== 'check'"
          @arrange="arrange"
          @settings="settingsOpen = true"
          @leave="askLeave"
        />
      </footer>

      <!-- MeetTimer says it to a screen reader: this is for the eye alone. -->
      <div
        v-if="timeUp && !covered && !timerOpen"
        class="meet__done"
        aria-hidden="true"
        data-testid="meet-timer-done"
      >
        <div class="meet__note meet__note--done">
          <IconClock class="meet__note-icon" :size="24" />
          <span>{{ t('user.screens.meetCall.timer.done') }}</span>
        </div>
      </div>

      <MeetSink
        v-for="person in voices"
        :key="person.id"
        ref="sinks"
        kind="audio"
        :track="person.audio"
        @blocked="soundBlocked = true"
      />
    </div>
  </Teleport>

  <VBottomSheet
    :open="settingsOpen"
    :title="t('user.screens.meetCall.devices')"
    @close="settingsOpen = false"
  >
    <MeetDevices :media="media" />
    <p v-if="!hasChoice" class="meet__only">{{ t('user.screens.meetCall.oneDevice') }}</p>
    <VButton
      v-if="mayMove"
      class="meet__move"
      variant="secondary"
      block
      data-testid="meet-move-menu"
      @click="askMove"
    >
      {{ t('user.screens.practiceMove.action') }}
    </VButton>
  </VBottomSheet>

  <MoveMeetingDialog :move="move" />

  <VModal :open="leaveOpen" :show-close="false" :dismissible="!ending" @close="leaveOpen = false">
    <div class="meet__leave" data-testid="meet-leave-dialog">
      <h2 class="meet__leave-title">{{ t('user.screens.meetCall.leave.title') }}</h2>
      <p class="meet__leave-text">
        {{
          canEnd ? t('user.screens.meetCall.leave.hostText') : t('user.screens.meetCall.leave.text')
        }}
      </p>
      <p v-if="endFailed" class="meet__leave-error" role="alert">
        {{ t('user.screens.meetCall.leave.endFailed') }}
      </p>
      <VButton v-if="canEnd" variant="danger" block :loading="ending" @click="endForAll">{{
        t('user.screens.meetCall.leave.endForAll')
      }}</VButton>
      <VButton
        :variant="canEnd ? 'secondary' : 'danger'"
        block
        :disabled="ending"
        @click="leaveNow"
        >{{ t('user.screens.meetCall.leave.action') }}</VButton
      >
      <VButton variant="ghost" block :disabled="ending" @click="leaveOpen = false">{{
        t('user.screens.meetCall.leave.stay')
      }}</VButton>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '@/locales'
import { VBackButton, VBottomSheet, VButton, VeloLogo, VLoader, VModal } from '@/components/ui'
import { IconClock, IconWarning } from '@/components/icons'
import MoveMeetingDialog from '@/components/shared/MoveMeetingDialog.vue'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { useMeetCall } from '@/composables/useMeetCall'
import { useMeetMedia } from '@/composables/useMeetMedia'
import { useMeetMusic } from '@/composables/useMeetMusic'
import { useMoveMeeting } from '@/composables/useMoveMeeting'
import { useSafeArea } from '@/composables/useSafeArea'
import { platform } from '@/platform'
import { setAppHidden } from '@/platform/dom'
import type { MeetTrack, MeetVoice } from '@/platform/meet-call'
import { MeetUnavailableError } from '@/platform/meet-lib'
import { keepScreenAwake } from '@/platform/meet-media'
import { useCallOutageStore } from '@/stores/callOutage'
import { SKIN_IMAGE } from '@/utils/skinAssets'
import type { EntryResolveResponse } from '@/api/types'
import type { CallScreenEmits, CallScreenProps } from '@/calls/registry'
import MeetBar from './MeetBar.vue'
import MeetDevices from './MeetDevices.vue'
import MeetEnd from './MeetEnd.vue'
import MeetLobby from './MeetLobby.vue'
import MeetMusic from './MeetMusic.vue'
import MeetMusicButton from './MeetMusicButton.vue'
import MeetMusicStrip from './MeetMusicStrip.vue'
import MeetSink from './MeetSink.vue'
import MeetStage from './MeetStage.vue'
import MeetTimer from './MeetTimer.vue'

const props = defineProps<Omit<CallScreenProps, 'after'>>()
const emit = defineEmits<CallScreenEmits>()

const { contentSafeTopCss } = useSafeArea()

/** The same width the lobby turns into two columns at. */
const wide = useMediaQuery('(min-width: 900px)')
/** A computer's window: there is room for the music beside the people. A phone
 *  on its side is wide too, and too low for it. */
const roomy = useMediaQuery('(min-width: 900px) and (min-height: 481px)')
const MUSIC_PANEL = 'meet-music-panel'

const media = useMeetMedia((old, next) => music.swap(old, next))
const music = useMeetMusic({
  voice: () => media.tracks().find((track) => track.getType() === 'audio') ?? null,
  swap: (old, next) => call.swapTrack(old, next),
  speakerId: () => media.speakerId.value,
})
const call = useMeetCall({
  practiceId: props.practiceId,
  generation: props.generation,
  isHost: props.isHost,
  name: () => props.selfName,
  tracks: () => music.tracks(media.tracks()),
  // The ring is about the voice, and the conference does not measure the mix.
  ownLevel: () => (music.mixed.value ? media.level.value : null),
})
const phase = call.phase

/** Told before the mix goes in and after it is out. A pause leaves the track to
 *  the voice; one made in the tab itself is known only by its silence. */
const voice = computed((): MeetVoice => {
  if (!music.mixed.value) return 'on'
  if (!media.mic.on.value) return 'off'
  const quiet = music.on.value && (!music.playing.value || music.silent.value)
  return quiet ? 'on' : 'mixed'
})
watch(voice, (now) => call.setVoice(now))
watch(media.speakerId, (id) => music.route(id))

const me = computed(() => ({
  name: props.selfName,
  avatarUrl: props.selfAvatarUrl,
  video: media.picture.value,
  micOn: media.mic.on.value,
}))

// -- Where the person is --

const step = computed(() => {
  if (phase.value === 'waitingForHost') return 'waiting' as const
  return phase.value === 'idle' ? ('check' as const) : ('entering' as const)
})

function placeOf(): 'lobby' | 'stage' | 'end' {
  switch (phase.value) {
    case 'idle':
    case 'connecting':
    case 'waitingForHost':
      return 'lobby'
    case 'inCall':
      return 'stage'
    case 'reconnecting':
      // A connection lost while waiting for the host has no stage to go back to.
      return call.wasInCall.value ? 'stage' : 'lobby'
    case 'tooEarly':
    case 'ended':
    case 'moved':
    case 'full':
    case 'busy':
    case 'changed':
    case 'removed':
    case 'replaced':
    case 'unavailable':
    case 'unsupported':
    case 'failed':
      return 'end'
  }
}
const place = computed(placeOf)

/** The person's call is over. Moved to another device or to another meeting, it goes on there. */
const attended = computed(
  () => call.wasInCall.value && phase.value !== 'replaced' && phase.value !== 'moved',
)

// -- Entering --

const preparing = ref(false)
/** Closed: what is left on screen until the next page is only the background. */
const gone = ref(false)

async function enter(): Promise<void> {
  if (preparing.value) return
  preparing.value = true
  try {
    await props.prepare()
  } finally {
    preparing.value = false
  }
  // Closed while the booking was being marked: nothing to enter any more.
  if (!gone.value) call.enter()
}

// -- The arrangement --

/** The host looks at everybody, a participant at the host. */
const view = ref<'grid' | 'focus'>(props.isHost ? 'grid' : 'focus')
const pinned = ref<string | null>(null)

function pin(id: string | null): void {
  pinned.value = id
  if (id) view.value = 'focus'
}

function arrange(): void {
  view.value = view.value === 'grid' ? 'focus' : 'grid'
  pinned.value = null
}

watch(call.people, (people) => {
  // Reconnected people come back under other ids.
  if (pinned.value && !people.some((p) => p.id === pinned.value)) pinned.value = null
})

// -- Sound --

const voices = computed(() =>
  call.people.value.filter((p): p is typeof p & { audio: MeetTrack } => p.audio !== null),
)
const sinks = ref<Array<InstanceType<typeof MeetSink>>>([])
const soundBlocked = ref(false)

function turnSoundOn(): void {
  soundBlocked.value = false
  for (const sink of sinks.value) void sink.resume()
}

// -- The one line above the stage: the most important thing right now --

interface Note {
  text: string
  spins?: boolean
  action?: { label: string; run: () => void }
}

const note = computed((): Note | null => {
  if (place.value === 'end') return null
  if (call.lostLong.value && mayMove.value) {
    return {
      text: t('user.screens.practiceMove.lostTitle'),
      spins: true,
      action: { label: t('user.screens.practiceMove.action'), run: askMove },
    }
  }
  if (call.lostLong.value && props.canMove) {
    return { text: t('user.screens.practiceMove.mayCome'), spins: true }
  }
  if (phase.value === 'reconnecting') {
    return { text: t('user.screens.meetCall.reconnecting'), spins: true }
  }
  if (call.stalled.value) return { text: t('user.screens.meetCall.stalled'), spins: true }
  if (soundBlocked.value) {
    return {
      text: t('user.screens.meetCall.soundBlocked'),
      action: { label: t('user.screens.meetCall.turnSoundOn'), run: turnSoundOn },
    }
  }
  const mic = media.mic.problem.value
  const camera = media.camera.problem.value
  if (mic === 'denied' && camera === 'denied') {
    return { text: t('user.screens.meetCall.problem.bothDenied') }
  }
  if (mic) return { text: t(`user.screens.meetCall.problem.mic.${mic}`) }
  if (camera) return { text: t(`user.screens.meetCall.problem.camera.${camera}`) }
  return null
})

// -- Settings --

const settingsOpen = ref(false)
const hasChoice = computed(() => {
  const { mic, camera, speaker } = media.devices.value
  return [mic, camera, speaker].some((list) => list.length > 1)
})

// -- Leaving --

const leaveOpen = ref(false)
/** The timer's sheet. It would lie over a question asked under it. */
const timerOpen = ref(false)
/** The music's panel. */
const musicOpen = ref(false)
const musicButton = ref<InstanceType<typeof MeetMusicButton> | null>(null)
const musicShown = computed(() => musicOpen.value && props.isHost && place.value === 'stage')
/** The panel lies over the people rather than beside them. */
const musicOver = computed(() => musicShown.value && !roomy.value)
/** The call carries what is sent: false while the connection is broken. */
const heard = computed(() => phase.value === 'inCall' && !call.stalled.value)

function toggleMusic(): void {
  if (musicOpen.value) shutMusic()
  else musicOpen.value = true
}

/** Closed by the host himself: what the panel told of has been read. */
function shutMusic(): void {
  musicOpen.value = false
  music.dismiss()
  musicButton.value?.focus()
}
/** The host's time is out, and the line in the middle of the screen says so. */
const timeUp = ref(false)
const canEnd = ref(false)
const ending = ref(false)
const endFailed = ref(false)

function askLeave(): void {
  // Nothing to think over while nobody has been met yet.
  if (place.value !== 'stage') {
    leaveNow()
    return
  }
  canEnd.value = props.isHost && call.canEndForAll()
  endFailed.value = false
  leaveOpen.value = true
}

function leaveNow(): void {
  leaveOpen.value = false
  close()
}

async function endForAll(): Promise<void> {
  ending.value = true
  endFailed.value = false
  try {
    if (await call.endForAll()) leaveOpen.value = false
    else endFailed.value = true
  } catch {
    endFailed.value = true
  } finally {
    ending.value = false
  }
}

/** Let go of the call and of the devices; the next page takes over from here. */
function letGo(): void {
  gone.value = true
  call.leave()
  music.close()
  media.close()
}

function close(): void {
  const was = attended.value
  letGo()
  emit('close', was)
}

// -- On to the next service (FE-505) --

/** This person can move it: his own practice, and there is where to. */
const mayMove = computed(() => props.isHost && props.canMove)
const outage = useCallOutageStore()

function goOn(entry: EntryResolveResponse | null): void {
  letGo()
  emit('moved', entry)
}
const move = useMoveMeeting(goOn)

/** A question, a sheet or the music's panel of the call lies over the screen. */
const covered = computed(
  () => settingsOpen.value || musicOver.value || leaveOpen.value || move.reason.value !== null,
)

function askMove(): void {
  settingsOpen.value = false
  move.ask({ practiceId: props.practiceId, generation: props.generation }, 'choice')
}

watch(call.lostLong, (long) => {
  if (gone.value) return
  const back = phase.value === 'inCall'
  // Whoever leaves now finds the move on the cards too, without another failed try.
  if (long) outage.remember(props.practiceId)
  else if (back) outage.forget(props.practiceId)
  if (!mayMove.value) return
  if (!long) {
    // The call is back, or given up and the end screen offers the move: nothing
    // to wait for here. A request on its way still answers for a call given up.
    if (move.reason.value === 'lost' && (back || !move.moving.value)) move.cancel()
    return
  }
  if (move.reason.value !== null) return
  leaveOpen.value = false
  settingsOpen.value = false
  timerOpen.value = false
  musicOpen.value = false
  move.ask({ practiceId: props.practiceId, generation: props.generation }, 'lost')
})

watch(phase, (now) => {
  if (now === 'unavailable' || now === 'failed') outage.remember(props.practiceId)
  else if (now === 'inCall') outage.forget(props.practiceId)
  // The call is over, or goes on elsewhere already: too late to ask.
  else if (now === 'ended' || now === 'moved' || now === 'replaced') move.cancel()
})

// The call ended under an open dialog: it has nothing left to ask.
watch(place, (now, before) => {
  if (gone.value) return
  if (before === 'end') {
    // Back at the check by the clock, not by a press: the camera stays off.
    if (phase.value === 'idle') media.rest()
    // What does not open now is told by the entry itself.
    else void media.reopen().catch(() => undefined)
  }
  if (now !== 'end') return
  leaveOpen.value = false
  settingsOpen.value = false
  timerOpen.value = false
  musicOpen.value = false
  music.close()
  // No controls here, so no camera light either; the next entry opens them.
  media.close()
})

// -- The page under the call --

const root = ref<HTMLElement | null>(null)
let letSleep: (() => void) | null = null

onMounted(() => {
  setAppHidden(true)
  root.value?.focus({ preventScroll: true })
  letSleep = keepScreenAwake()
  void media
    .open({
      mic: props.isHost || props.isPrivate,
      camera: true,
      // Telegram on iOS gives a black picture: not worth asking for.
      askCamera: !platform.cameraBlockedByHost(),
    })
    .catch((e: unknown) => {
      if (gone.value) return
      const never = e instanceof MeetUnavailableError && e.reason === 'unsupported'
      call.giveUp(never ? 'unsupported' : 'failed')
    })
})

onBeforeUnmount(() => {
  gone.value = true
  // The conference first: it lets go of the tracks before they are closed.
  call.leave()
  music.close()
  media.close()
  letSleep?.()
  setAppHidden(false)
})
</script>

<style scoped>
.meet {
  position: fixed;
  inset: 0;
  z-index: var(--z-sticky);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: calc(var(--meet-top, 0px) + var(--space-3))
    calc(env(safe-area-inset-right, 0px) + var(--space-3))
    calc(env(safe-area-inset-bottom, 0px) + var(--space-3))
    calc(env(safe-area-inset-left, 0px) + var(--space-3));
  color: var(--velo-text-primary);
  font-family: var(--font-body);
  outline: none;
  animation: meet-arrive var(--velo-dur-page) var(--velo-ease-out);
}

@keyframes meet-arrive {
  from {
    opacity: 0;
  }
}

/* Sharp above the end of the host's time (.meet__done): the counter, the
   controls, the line about what is wrong. */
.meet__header :deep(.meet-timer),
.meet__lines,
.meet__footer {
  position: relative;
  z-index: 2;
}

/* The wordmark stacks itself (VeloLogo): kept inside the logo, it stays under
   the end of the host's time. */
.meet__logo {
  flex-shrink: 0;
  isolation: isolate;
}

.meet__header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-3);
  min-height: var(--velo-size-44);
}

.meet__heading {
  min-width: 0;
}

.meet__tools {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
}

.meet__title {
  margin: 0;
  overflow: hidden;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-17);
  font-weight: var(--velo-fw-heading);
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meet__count {
  margin: 0;
  color: var(--velo-text-on-bg-secondary);
  font-size: var(--velo-fs-14);
  line-height: 1.3;
}

/* Among the people the name takes two lines beside the host's tools. */
.meet__header--stage .meet__title {
  display: -webkit-box;
  font-weight: var(--velo-fw-medium);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  font-size: var(--velo-fs-16);
  white-space: normal;
  overflow-wrap: anywhere;
}

/* The narrowest phone: DSGN-83 sets the name smaller. */
@media (max-width: 359px) {
  .meet__header--stage .meet__title {
    font-size: var(--velo-fs-14);
  }
}

.meet__header--stage .meet__count {
  font-size: var(--velo-fs-12);
}

.meet__lines {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
}

/* No line, no gap of the column around it. */
.meet__lines:empty {
  display: none;
}

.meet__note {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  max-width: min(100%, 560px);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  font-size: var(--velo-fs-14);
  line-height: 1.35;
}

.meet__note-icon {
  flex-shrink: 0;
}

.meet__body {
  position: relative;
  display: flex;
  flex: 1;
  gap: var(--space-4);
  min-height: 0;
}

.meet__place {
  flex: 1;
  min-width: 0;
  min-height: 0;
  container-type: size;
  /* What is stacked on the stage (the own picture) stays under the end of the
     host's time. */
  isolation: isolate;
}

.meet__stage--away {
  opacity: 0.75;
}

:deep(.meet-stage) {
  transition: opacity var(--velo-dur-calm) var(--velo-ease-out);
}

.meet__footer {
  flex-shrink: 0;
}

/* Beside the people: as high as its parts, and no higher than they are. */
.meet__music {
  flex-shrink: 0;
  align-self: flex-start;
  width: 352px;
  max-height: 100%;
}

/* Over the people: a card above the controls of the call. */
.meet__music--over {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 1;
  width: auto;
  max-width: 560px;
  margin-inline: auto;
}

/* Down to the edges of the screen, under the controls (their z-index is above). */
.meet__scrim {
  position: absolute;
  inset: 0 calc(-1 * (env(safe-area-inset-right, 0px) + var(--space-3))) calc(-1 * var(--space-3))
    calc(-1 * (env(safe-area-inset-left, 0px) + var(--space-3)));
  background: color-mix(in srgb, var(--velo-scrim) 56%, transparent);
}

/* The end of the host's time (FE-557, DSGN-80): over the whole screen, taking
   no press. The blur is Figma's background blur of 20, which is half of that
   here. */
.meet__done {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  background: var(--velo-scrim);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  pointer-events: none;
}

.meet__note--done {
  min-height: var(--velo-size-50);
  padding-inline: var(--space-5);
  border-radius: var(--velo-radius-pill);
  font-size: var(--velo-fs-20);
  text-align: center;
}

/* Only a phone held upright has a panel under the controls (MeetBar). Anywhere
   else their names would lie on the dimmed picture, so they get one for as long
   as the words are up. It lies behind them and moves no button. */
@media (min-width: 720px), (orientation: landscape) {
  .meet:has(.meet__done) :deep(.meet-bar) {
    position: relative;
    width: fit-content;
    margin-inline: auto;
  }

  .meet:has(.meet__done) :deep(.meet-bar)::before {
    content: '';
    position: absolute;
    inset: calc(-1 * var(--space-2));
    z-index: -1;
    border-radius: var(--velo-radius-22);
    background: var(--velo-bg-card-solid);
  }
}

.meet__only {
  margin: 0;
  color: var(--velo-text-secondary);
  text-align: center;
}

.meet__move {
  margin-top: var(--space-4);
}

.meet__leave {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  text-align: center;
}

.meet__leave-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-heading);
}

.meet__leave-text,
.meet__leave-error {
  margin: 0;
  font-size: var(--velo-fs-16);
  line-height: 1.4;
}

.meet__leave-error {
  color: var(--velo-danger-text);
}

/* A phone on its side: the controls stand in a column by the edge, the height
   goes to the people. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet {
    display: grid;
    grid-template: auto auto auto minmax(0, 1fr) / minmax(0, 1fr) auto;
    gap: var(--space-2) var(--space-3);
  }

  .meet__header {
    min-height: 0;
  }

  .meet__logo {
    display: none;
  }

  .meet__header--stage .meet__title {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }

  .meet__heading {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
  }

  .meet__count {
    white-space: nowrap;
  }

  .meet__lines {
    grid-row: 2;
    justify-self: center;
  }

  .meet__strip {
    grid-row: 3;
  }

  .meet__body {
    grid-row: 4;
  }

  .meet__footer {
    grid-row: 1 / -1;
    grid-column: 2;
    align-self: center;
  }
}

/* A computer's window: wider fields by the edges. */
@media (min-width: 900px) and (min-height: 481px) {
  .meet:has(.meet__header--stage) {
    padding-right: calc(env(safe-area-inset-right, 0px) + var(--space-5));
    padding-left: calc(env(safe-area-inset-left, 0px) + var(--space-5));
  }
}

/* A phone held upright: the panel of the controls goes to the edges and down
   to the bottom of the screen. */
@media (max-width: 719px) and (orientation: portrait) {
  .meet__footer {
    margin: 0 calc(-1 * (env(safe-area-inset-right, 0px) + var(--space-3)))
      calc(-1 * (env(safe-area-inset-bottom, 0px) + var(--space-3)))
      calc(-1 * (env(safe-area-inset-left, 0px) + var(--space-3)));
  }
}

.meet-note-enter-active,
.meet-note-leave-active,
.meet-place-enter-active,
.meet-place-leave-active {
  transition: opacity var(--velo-dur-base) var(--velo-ease-out);
}

.meet-note-enter-from,
.meet-note-leave-to,
.meet-place-enter-from,
.meet-place-leave-to {
  opacity: 0;
}
</style>
