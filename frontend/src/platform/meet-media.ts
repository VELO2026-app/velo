// =============================================================================
// VELO Frontend -- this device's camera, microphone and speaker for a meet
// call (FE-197)
// =============================================================================
//
// Opening a device, the list to choose from, the speaker. The tracks belong
// to whoever opened them: the call only borrows them, so they survive a
// reconnection without a second permission prompt, and must be dispose()d by
// their owner. The conference side is platform/meet-call.ts.
// =============================================================================

import { isWebKitEngine } from './dom'
import { host } from './host'
import { loadMeetLibrary, type LibLocalTrack } from './meet-lib'

/** A camera or a microphone, as the person sees it. */
export type MeetDeviceKind = 'mic' | 'camera'

/** One entry of a device list. `label` is empty until a permission is given. */
export interface MeetDevice {
  id: string
  label: string
}

/** The devices to choose from; `speaker` is empty where the browser gives no choice. */
export interface MeetDevices {
  mic: MeetDevice[]
  camera: MeetDevice[]
  speaker: MeetDevice[]
}

/** A track of this device (see LibLocalTrack: mute() releases the camera). */
export type MeetLocalTrack = LibLocalTrack

/** Why a camera or a microphone did not open. */
export type MeetDeviceProblem = 'denied' | 'missing' | 'busy'

/** A camera or a microphone did not open. */
export class MeetDeviceError extends Error {
  constructor(readonly problem: MeetDeviceProblem) {
    super(`meet device: ${problem}`)
    this.name = 'MeetDeviceError'
  }
}

function problemOf(error: unknown, errors: Record<string, string>): MeetDeviceProblem {
  const name = error instanceof Error ? error.name : ''
  if (name === errors.PERMISSION_DENIED) return 'denied'
  if (name === errors.NOT_FOUND) return 'missing'
  // Held by another program, or anything the browser did not explain.
  return 'busy'
}

/** The height asked of the camera, px: enough for one face on a whole screen. */
const CAMERA_HEIGHT = 720

/**
 * Open the camera or the microphone. The browser asks for permission here.
 *
 * @param deviceId - the chosen device, or undefined for the system's own.
 * @throws MeetDeviceError - not allowed, not there, or taken.
 * @throws MeetUnavailableError - no calls on this page at all.
 */
export async function openMeetDevice(
  kind: MeetDeviceKind,
  deviceId?: string,
): Promise<MeetLocalTrack> {
  const lib = await loadMeetLibrary()
  try {
    const [track] = await lib.createLocalTracks(
      kind === 'mic'
        ? { devices: ['audio'], ...(deviceId ? { micDeviceId: deviceId } : {}) }
        : {
            devices: ['video'],
            resolution: CAMERA_HEIGHT,
            ...(deviceId ? { cameraDeviceId: deviceId } : {}),
          },
    )
    if (!track) throw new MeetDeviceError('missing')
    return track
  } catch (e) {
    if (e instanceof MeetDeviceError) throw e
    throw new MeetDeviceError(problemOf(e, lib.errors.track))
  }
}

/** What asking for a camera and a microphone together came to: a track, or why not. */
export type MeetOpened = Record<MeetDeviceKind, MeetLocalTrack | MeetDeviceProblem>

/**
 * Open the microphone and the camera with ONE permission prompt. When the
 * pair fails, each is tried alone, so a laptop without a camera still gets
 * its microphone.
 *
 * @throws MeetUnavailableError - no calls on this page at all.
 */
export async function openMeetDevices(): Promise<MeetOpened> {
  const lib = await loadMeetLibrary()
  try {
    const tracks = await lib.createLocalTracks({
      devices: ['audio', 'video'],
      resolution: CAMERA_HEIGHT,
    })
    return {
      mic: tracks.find((t) => t.getType() === 'audio') ?? 'missing',
      camera: tracks.find((t) => t.getType() === 'video') ?? 'missing',
    }
  } catch (e) {
    // Safari remembers no refusal: asking one by one would put two more
    // prompts in front of a person who has just said no. The buttons ask again.
    if (problemOf(e, lib.errors.track) === 'denied' && isWebKitEngine()) {
      return { mic: 'denied', camera: 'denied' }
    }
  }
  const alone = (kind: MeetDeviceKind): Promise<MeetLocalTrack | MeetDeviceProblem> =>
    openMeetDevice(kind).catch((e: unknown) => {
      if (e instanceof MeetDeviceError) return e.problem
      throw e
    })
  // One after the other: two prompts at once cover each other.
  const mic = await alone('mic')
  return { mic, camera: await alone('camera') }
}

/** The cameras, microphones and speakers this device has now. */
export async function listMeetDevices(): Promise<MeetDevices> {
  const lib = await loadMeetLibrary()
  const all = await new Promise<MediaDeviceInfo[]>((resolve) => {
    lib.mediaDevices.enumerateDevices(resolve)
  })
  const of = (kind: MediaDeviceKind): MeetDevice[] =>
    // An empty id is the browser's placeholder before a permission is given.
    all
      .filter((d) => d.kind === kind && d.deviceId)
      .map((d) => ({ id: d.deviceId, label: d.label }))
  return {
    mic: of('audioinput'),
    camera: of('videoinput'),
    speaker: lib.mediaDevices.isDeviceChangeAvailable('output') ? of('audiooutput') : [],
  }
}

/**
 * Call back when a device is plugged in or taken out.
 *
 * @returns stops watching.
 */
export async function watchMeetDevices(onChange: () => void): Promise<() => void> {
  const lib = await loadMeetLibrary()
  const event = lib.events.mediaDevices.DEVICE_LIST_CHANGED
  lib.mediaDevices.addEventListener(event, onChange)
  return () => lib.mediaDevices.removeEventListener(event, onChange)
}

/** The speaker in use ('default' until one is chosen). */
export async function currentMeetSpeaker(): Promise<string> {
  return (await loadMeetLibrary()).mediaDevices.getAudioOutputDevice() || 'default'
}

/** Play the call through this speaker from now on. */
export async function setMeetSpeaker(id: string): Promise<void> {
  await (await loadMeetLibrary()).mediaDevices.setAudioOutputDevice(id)
}

/**
 * Follow how loud the microphone hears the person, 0..1, several times a
 * second. Silent while the microphone is muted.
 *
 * @returns stops following.
 */
export async function watchMeetLevel(
  track: MeetLocalTrack,
  onLevel: (level: number) => void,
): Promise<() => void> {
  const lib = await loadMeetLibrary()
  const event = lib.events.track.TRACK_AUDIO_LEVEL_CHANGED
  track.addEventListener(event, onLevel)
  return () => track.removeEventListener(event, onLevel)
}

/**
 * Call back when the browser took the device away: unplugged, or the
 * permission was withdrawn during the call.
 *
 * @returns stops watching.
 */
export async function watchMeetTrackEnd(
  track: MeetLocalTrack,
  onEnd: () => void,
): Promise<() => void> {
  const lib = await loadMeetLibrary()
  const event = lib.events.track.LOCAL_TRACK_STOPPED
  // A muted camera stops its stream too; that is not the end of it.
  const onStop = (): void => {
    if (track.isEnded()) onEnd()
  }
  track.addEventListener(event, onStop)
  return () => track.removeEventListener(event, onStop)
}

/**
 * Keep the screen from going dark while a call is on: a phone that locks
 * itself drops the camera and, soon, the call. Best effort -- where the
 * browser has no wake lock, nothing happens.
 *
 * @returns lets the screen sleep again.
 */
export function keepScreenAwake(): () => void {
  const wakeLock = (host.navigator as { wakeLock?: WakeLock }).wakeLock
  if (!wakeLock) return () => undefined
  let released = false
  let lock: WakeLockSentinel | null = null
  // The browser drops the lock with every switch to another tab or app.
  const acquire = (): void => {
    if (released || host.document.hidden) return
    wakeLock.request('screen').then(
      (sentinel) => {
        if (released) void sentinel.release()
        else lock = sentinel
      },
      () => undefined,
    )
  }
  host.document.addEventListener('visibilitychange', acquire)
  acquire()
  return () => {
    released = true
    host.document.removeEventListener('visibilitychange', acquire)
    void lock?.release()
  }
}
