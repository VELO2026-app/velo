// =============================================================================
// VELO Frontend -- the person's own camera, microphone and speaker (FE-197)
// =============================================================================
//
// Owns this device's tracks from the check before the call to its end. The
// conference only borrows them (`onSwap` tells it when one is replaced), so a
// reconnection asks for no permission again.
//
// The camera's light means what it says: turned off here, the camera itself
// stops. The microphone stays open while muted, so turning it on is instant.
// =============================================================================

import { computed, onScopeDispose, ref, shallowRef, type ComputedRef, type Ref } from 'vue'
import {
  currentMeetSpeaker,
  listMeetDevices,
  MeetDeviceError,
  openMeetDevice,
  openMeetDevices,
  setMeetSpeaker,
  watchMeetDevices,
  watchMeetLevel,
  watchMeetTrackEnd,
  type MeetDeviceKind,
  type MeetDeviceProblem,
  type MeetDevices,
  type MeetLocalTrack,
} from '@/platform/meet-media'

/** Tell the call that a track was replaced (null = there was none / there is none). */
export type MeetTrackSwap = (
  old: MeetLocalTrack | null,
  next: MeetLocalTrack | null,
) => Promise<void>

/** One of the two devices, as its button shows it. */
export interface MeetDeviceState {
  on: Readonly<Ref<boolean>>
  /** Opening, closing or changing right now: the button waits. */
  busy: Readonly<Ref<boolean>>
  /** Why it did not open; null while all is well. */
  problem: Readonly<Ref<MeetDeviceProblem | null>>
  /** The device in use, '' before it opened. */
  deviceId: Readonly<Ref<string>>
}

/** What is on from the start, and whether the camera is worth asking for at all. */
interface MeetMediaStart {
  mic: boolean
  camera: boolean
  askCamera: boolean
}

/** The person's camera and microphone as the screen sees them. */
export interface MeetMedia {
  mic: MeetDeviceState
  camera: MeetDeviceState
  /** The person's own picture, null while the camera is off. */
  picture: ComputedRef<MeetLocalTrack | null>
  /** How loud the microphone hears, 0..1. */
  level: Readonly<Ref<number>>
  /** The first question to the browser is still open (its prompt is on screen). */
  asking: Readonly<Ref<boolean>>
  devices: Readonly<Ref<MeetDevices>>
  speakerId: Readonly<Ref<string>>
  /** Ask for the devices, once, when the check opens. */
  open: (start: MeetMediaStart) => Promise<void>
  /** Ask again after close(), as the person had them. */
  reopen: () => Promise<void>
  /** After close(): the buttons work, but nothing opens without a press. */
  rest: () => void
  toggle: (kind: MeetDeviceKind) => Promise<void>
  choose: (kind: MeetDeviceKind, deviceId: string) => Promise<void>
  chooseSpeaker: (deviceId: string) => Promise<void>
  /** The tracks to enter a conference with. */
  tracks: () => MeetLocalTrack[]
  /** Give the camera and the microphone back to the system. */
  close: () => void
}

interface Slot {
  kind: MeetDeviceKind
  track: Ref<MeetLocalTrack | null>
  on: Ref<boolean>
  busy: Ref<boolean>
  problem: Ref<MeetDeviceProblem | null>
  deviceId: Ref<string>
  unwatch: Array<() => void>
  /** The change of the device under way. */
  work: Promise<void> | null
}

function slotOf(kind: MeetDeviceKind): Slot {
  return {
    kind,
    track: shallowRef(null),
    on: ref(false),
    busy: ref(false),
    problem: ref(null),
    deviceId: ref(''),
    unwatch: [],
    work: null,
  }
}

/**
 * The person's camera, microphone and speaker for one call. Closes them with
 * the calling scope.
 *
 * @param onSwap - told about every track that takes another's place.
 */
export function useMeetMedia(onSwap: MeetTrackSwap): MeetMedia {
  const slots: Record<MeetDeviceKind, Slot> = { mic: slotOf('mic'), camera: slotOf('camera') }
  const level = ref(0)
  const asking = ref(false)
  const devices = shallowRef<MeetDevices>({ mic: [], camera: [], speaker: [] })
  const speakerId = ref('default')
  /** One opening of the devices, from open() to close(); what an older one brings is given back. */
  let life = 0
  let closed = true
  /** What to open again after a close(): the last start, with the person's own changes. */
  let wish: MeetMediaStart = { mic: true, camera: true, askCamera: true }
  let unwatchDevices: (() => void) | null = null

  async function refreshDevices(): Promise<void> {
    try {
      const list = await listMeetDevices()
      if (!closed) devices.value = list
    } catch {
      // Without a list the system's own devices still work.
    }
  }

  /** Put an opened track in its place and start watching it. */
  async function settle(slot: Slot, track: MeetLocalTrack): Promise<void> {
    slot.track.value = track
    slot.on.value = !track.isMuted()
    slot.problem.value = null
    slot.deviceId.value = track.getDeviceId()
    const unwatch = await watchMeetTrackEnd(track, () => void lose(slot, track))
    const unlevel =
      slot.kind === 'mic'
        ? await watchMeetLevel(track, (value) => {
            level.value = value
          })
        : null
    if (slot.track.value !== track) {
      unwatch()
      unlevel?.()
      return
    }
    slot.unwatch = unlevel ? [unwatch, unlevel] : [unwatch]
  }

  /** Take a track out of its place without closing it. */
  function clear(slot: Slot): MeetLocalTrack | null {
    const old = slot.track.value
    slot.unwatch.forEach((stop) => stop())
    slot.unwatch = []
    slot.track.value = null
    slot.on.value = false
    if (slot.kind === 'mic') level.value = 0
    return old
  }

  /** The device went away under the call. */
  async function lose(slot: Slot, track: MeetLocalTrack): Promise<void> {
    if (slot.track.value !== track) return
    clear(slot)
    slot.problem.value = 'missing'
    // By its id it would never open again; the next press takes any other.
    slot.deviceId.value = ''
    await onSwap(track, null).catch(() => undefined)
    void track.dispose().catch(() => undefined)
    void refreshDevices()
  }

  function fail(slot: Slot, error: unknown): void {
    slot.problem.value = error instanceof MeetDeviceError ? error.problem : 'busy'
  }

  /** Whether the devices opened under this life are still wanted. */
  function current(mine: number): boolean {
    return mine === life && !closed
  }

  /** Keep an opened track and bring it into the call, or give it back if nobody waits for it. */
  async function accept(
    slot: Slot,
    track: MeetLocalTrack,
    on: boolean,
    mine: number,
  ): Promise<void> {
    if (!on) await track.mute().catch(() => undefined)
    if (!current(mine)) {
      void track.dispose().catch(() => undefined)
      return
    }
    await settle(slot, track)
    if (slot.track.value !== track) return
    try {
      await onSwap(null, track)
    } catch (e) {
      // Shown as on while nobody receives it would be a lie.
      if (slot.track.value === track) clear(slot)
      void track.dispose().catch(() => undefined)
      throw e
    }
  }

  async function open(start: MeetMediaStart): Promise<void> {
    life += 1
    const mine = life
    closed = false
    wish = start
    asking.value = true
    // The buttons wait for the answer: a press now would open a second track.
    slots.mic.busy.value = true
    slots.camera.busy.value = true
    try {
      const opened = start.askCamera
        ? await openMeetDevices()
        : {
            mic: await openMeetDevice('mic').catch((e: unknown) => {
              if (e instanceof MeetDeviceError) return e.problem
              throw e
            }),
            camera: null,
          }
      for (const kind of ['mic', 'camera'] as const) {
        const result = opened[kind]
        if (typeof result === 'string') {
          if (current(mine)) slots[kind].problem.value = result
        } else if (result) {
          await accept(slots[kind], result, start[kind], mine).catch((e: unknown) =>
            fail(slots[kind], e),
          )
        }
      }
    } finally {
      if (mine === life) {
        asking.value = false
        slots.mic.busy.value = false
        slots.camera.busy.value = false
      }
    }
    if (current(mine)) await follow(mine)
  }

  /** Know the devices of this computer, and what is plugged in and out. */
  async function follow(mine: number): Promise<void> {
    // Names of devices are readable only after the permission.
    await refreshDevices()
    speakerId.value = await currentMeetSpeaker()
    const unwatch = await watchMeetDevices(() => void refreshDevices())
    if (current(mine)) unwatchDevices = unwatch
    else unwatch()
  }

  /**
   * Buttons that work, devices that are off: nothing is opened until a press.
   * Where the page comes back by itself, nobody has agreed to be seen.
   */
  function rest(): void {
    close()
    life += 1
    closed = false
    wish = { ...wish, mic: false, camera: false }
    for (const slot of Object.values(slots)) slot.problem.value = null
    void follow(life).catch(() => undefined)
  }

  /** One change of a device at a time: a second press waits for nothing. */
  async function exclusively(slot: Slot, change: (mine: number) => Promise<void>): Promise<void> {
    if (slot.busy.value || closed) return
    const mine = life
    slot.busy.value = true
    const work = change(mine).catch((e: unknown) => {
      if (current(mine)) fail(slot, e)
    })
    slot.work = work
    await work
    if (slot.work === work) slot.work = null
    if (mine === life) slot.busy.value = false
  }

  async function openInto(
    slot: Slot,
    deviceId: string | undefined,
    on: boolean,
    mine: number,
  ): Promise<void> {
    await accept(slot, await openMeetDevice(slot.kind, deviceId), on, mine)
  }

  /** Take the track out of the call and give the device back. */
  async function giveBack(slot: Slot): Promise<boolean> {
    const old = clear(slot)
    if (!old) return false
    // Whatever the conference says, the device must not stay on.
    await onSwap(old, null).catch(() => undefined)
    await old.dispose().catch(() => undefined)
    return true
  }

  function toggle(kind: MeetDeviceKind): Promise<void> {
    const slot = slots[kind]
    return exclusively(slot, async (mine) => {
      const track = slot.track.value
      if (!track) {
        // The one the person had, if it is still there.
        const known = devices.value[kind].some((d) => d.id === slot.deviceId.value)
        await openInto(slot, known ? slot.deviceId.value : undefined, true, mine)
        void refreshDevices()
        return
      }
      if (slot.on.value) {
        await track.mute()
      } else {
        try {
          await track.unmute()
        } catch {
          // Turned off, then unplugged: the track asks for the same device
          // for ever. Any other one will do, or the reason why there is none.
          if (!current(mine)) return
          await giveBack(slot)
          slot.deviceId.value = ''
          await openInto(slot, undefined, true, mine)
          void refreshDevices()
          return
        }
      }
      if (slot.track.value !== track) return
      slot.on.value = !track.isMuted()
      slot.problem.value = null
      if (kind === 'mic' && !slot.on.value) level.value = 0
    })
  }

  function choose(kind: MeetDeviceKind, deviceId: string): Promise<void> {
    const slot = slots[kind]
    if (deviceId === slot.deviceId.value) return Promise.resolve()
    return exclusively(slot, async (mine) => {
      const wasOn = slot.track.value ? slot.on.value : true
      const before = slot.deviceId.value
      // A phone opens one camera and one microphone at a time: the old one is
      // given back before the new one is asked for.
      const worked = await giveBack(slot)
      if (!current(mine)) return
      try {
        await openInto(slot, deviceId, wasOn, mine)
      } catch (e) {
        // The chosen one did not open: back to the one that worked.
        if (worked && current(mine)) await openInto(slot, before || undefined, wasOn, mine)
        throw e
      }
    })
  }

  async function chooseSpeaker(deviceId: string): Promise<void> {
    const before = speakerId.value
    speakerId.value = deviceId
    try {
      await setMeetSpeaker(deviceId)
    } catch {
      speakerId.value = before
    }
  }

  function close(): void {
    if (closed) return
    closed = true
    wish = {
      ...wish,
      ...(slots.mic.track.value ? { mic: slots.mic.on.value } : {}),
      ...(slots.camera.track.value ? { camera: slots.camera.on.value } : {}),
    }
    asking.value = false
    unwatchDevices?.()
    unwatchDevices = null
    for (const slot of Object.values(slots)) {
      const track = clear(slot)
      slot.busy.value = false
      if (!track) continue
      // A camera that is just being turned on opens its stream after dispose()
      // and would never be closed: let it finish first.
      void Promise.resolve(slot.work)
        .then(() => track.dispose())
        .catch(() => undefined)
    }
  }

  onScopeDispose(close)

  const state = (slot: Slot): MeetDeviceState => ({
    on: slot.on,
    busy: slot.busy,
    problem: slot.problem,
    deviceId: slot.deviceId,
  })
  return {
    mic: state(slots.mic),
    camera: state(slots.camera),
    picture: computed(() => (slots.camera.on.value ? slots.camera.track.value : null)),
    level,
    asking,
    devices,
    speakerId,
    open,
    reopen: async () => {
      if (wish.mic || wish.camera) await open(wish)
      else rest()
    },
    rest,
    toggle,
    choose,
    chooseSpeaker,
    tracks: () => [slots.mic.track.value, slots.camera.track.value].filter((t) => t !== null),
    close,
  }
}
