/**
 * A stand-in for the conference library behind a meet call (FE-197): the
 * page loads the real call screen and the real adapter (platform/meet-*.ts),
 * and only the library's own chunk is answered from here. No meeting server,
 * no camera, no permission prompt; the pictures are drawn on a canvas.
 *
 * The scenario drives it from the test: `script` says how the device and the
 * conference behave, and `meet.fire(...)` sends an event of the library.
 */
import type { Page } from '@playwright/test'

/** One other person of the scripted conference. */
export interface FakePerson {
  id: string
  name: string
  host?: boolean
  camera?: boolean
  mic?: boolean
  /** Hue of the drawn picture. */
  hue?: number
}

/** How the device and the conference behave from the first load. */
export interface MeetScript {
  /** What the browser says to the camera and the microphone. */
  devices?: 'ok' | 'denied' | 'noCamera' | 'asking'
  /** What a join() comes to: in, no host yet, or a refused reservation. */
  join?: 'joined' | 'waiting' | 'refused' | 'silent'
  people?: FakePerson[]
  /** How loud the person's own microphone hears, 0..1. */
  level?: number
}

/** Runs in the page: the library itself. Self-contained, it is sent as text. */
function buildLibrary(): unknown {
  type Handler = (...args: unknown[]) => void
  const page = window as unknown as { __meet: MeetScript & Record<string, unknown> }
  const script = page.__meet

  class Emitter {
    private handlers = new Map<string, Set<Handler>>()
    on(event: string, handler: Handler) {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set())
      this.handlers.get(event)!.add(handler)
    }
    addEventListener(event: string, handler: Handler) {
      this.on(event, handler)
    }
    removeEventListener(event: string, handler: Handler) {
      this.handlers.get(event)?.delete(handler)
    }
    emit(event: string, ...args: unknown[]) {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(...args)
    }
  }

  const named = (prefix: string) => new Proxy({}, { get: (_, key) => `${prefix}.${String(key)}` })
  const events = {
    conference: named('conference'),
    connection: named('connection'),
    track: named('track'),
    mediaDevices: named('devices'),
  }
  const errors = { conference: named('failed'), track: named('gum') }

  /** A person in a lit room: enough to judge cropping, plates and rings. */
  function draw(hue: number): MediaStream {
    const canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 720
    const c = canvas.getContext('2d')!
    const paint = () => {
      const wall = c.createLinearGradient(0, 0, 960, 720)
      wall.addColorStop(0, `hsl(${hue} 35% 82%)`)
      wall.addColorStop(1, `hsl(${hue + 30} 30% 58%)`)
      c.fillStyle = wall
      c.fillRect(0, 0, 960, 720)
      c.fillStyle = `hsl(${hue + 180} 30% 88% / 0.7)`
      c.fillRect(640, 70, 210, 250)
      c.fillStyle = `hsl(${hue + 200} 32% 38%)`
      c.beginPath()
      c.ellipse(480, 740, 290, 260, 0, 0, Math.PI * 2)
      c.fill()
      c.fillStyle = '#d9a98a'
      c.fillRect(430, 430, 100, 90)
      c.beginPath()
      c.ellipse(480, 330, 118, 148, 0, 0, Math.PI * 2)
      c.fill()
      c.fillStyle = `hsl(${hue + 20} 28% 22%)`
      c.beginPath()
      c.ellipse(480, 236, 134, 96, 0, Math.PI, Math.PI * 2)
      c.fill()
    }
    paint()
    // A canvas stream carries a frame only when the canvas is painted.
    setInterval(paint, 200)
    return canvas.captureStream(5)
  }

  class Track extends Emitter {
    muted = false
    disposed = false
    stream: MediaStream | null = null
    constructor(
      readonly kind: 'audio' | 'video',
      readonly owner: string | null,
      readonly hue: number,
      readonly device = '',
    ) {
      super()
    }
    getType() {
      return this.kind
    }
    isLocal() {
      return this.owner === null
    }
    isMuted() {
      return this.muted
    }
    isEnded() {
      return this.disposed
    }
    getParticipantId() {
      return this.owner ?? 'me'
    }
    getSourceName() {
      return `${this.owner}-${this.kind[0]}0`
    }
    getTrackStreamingStatus() {
      return 'active'
    }
    getDeviceId() {
      return this.device
    }
    /** A microphone of silence: enough to be mixed. */
    getOriginalStream() {
      return (this.stream ??= new AudioContext().createMediaStreamDestination().stream)
    }
    attach(element: HTMLMediaElement) {
      if (this.kind === 'video') element.srcObject = this.stream ??= draw(this.hue)
      return Promise.resolve()
    }
    detach(element: HTMLMediaElement) {
      element.srcObject = null
    }
    mute() {
      this.muted = true
      return Promise.resolve()
    }
    unmute() {
      this.muted = false
      return Promise.resolve()
    }
    dispose() {
      this.disposed = true
      return Promise.resolve()
    }
  }

  class Conference extends Emitter {
    private people: Array<FakePerson & { tracks: Track[] }> = []
    join() {
      setTimeout(() => {
        if (script.join === 'silent') return
        if (script.join === 'waiting') {
          this.emit('conference.CONFERENCE_FAILED', 'failed.MEMBERS_ONLY_ERROR', undefined, true)
        } else if (script.join === 'refused') {
          this.emit('conference.CONFERENCE_FAILED', 'failed.RESERVATION_ERROR', '409', '')
        } else {
          this.emit('conference.CONFERENCE_JOINED')
          for (const person of script.people ?? []) this.come(person)
        }
      }, 60)
    }
    come(person: FakePerson) {
      const audio = new Track('audio', person.id, 0)
      audio.muted = person.mic === false
      const tracks = [audio]
      if (person.camera !== false) tracks.push(new Track('video', person.id, person.hue ?? 200))
      this.people.push({ ...person, tracks })
      this.emit('conference.USER_JOINED', person.id)
      for (const track of tracks) this.emit('conference.TRACK_ADDED', track)
    }
    getParticipants() {
      return this.people.map((p) => ({
        getId: () => p.id,
        getDisplayName: () => p.name,
        getIdentity: () => undefined,
        getRole: () => (p.host ? 'moderator' : 'none'),
        isHidden: () => false,
        getProperty: () => undefined,
      }))
    }
    myUserId() {
      return 'me'
    }
    isEndConferenceSupported() {
      return true
    }
    end() {
      setTimeout(() => this.emit('conference.CONFERENCE_FAILED', 'failed.CONFERENCE_DESTROYED'), 60)
    }
    leave() {
      return Promise.resolve()
    }
    setDisplayName() {}
    setLocalParticipantProperty(name: string, value: string) {
      ;((page.__meet.said ??= []) as string[]).push(`${name}=${value}`)
    }
    setReceiverConstraints() {}
    addTrack() {
      return Promise.resolve()
    }
    /** The sound that goes to the others, for the scenario to listen to. */
    replaceTrack(_old: Track | null, next: Track | null) {
      if (next?.kind === 'audio') page.__meet.sent = next.stream
      return Promise.resolve()
    }
  }

  class JitsiConnection extends Emitter {
    connect() {
      setTimeout(() => this.emit('connection.CONNECTION_ESTABLISHED'), 60)
    }
    disconnect() {
      return Promise.resolve()
    }
    initJitsiConference() {
      const conference = new Conference()
      page.__meet.conference = conference
      page.__meet.connection = this
      return conference
    }
  }

  const info = (kind: MediaDeviceKind, deviceId: string, label: string) => ({
    kind,
    deviceId,
    label,
  })
  const found = [
    info('audioinput', 'mic-1', 'MacBook Pro Microphone'),
    info('audioinput', 'mic-2', 'AirPods'),
    info('audiooutput', 'default', 'MacBook Pro Speakers'),
    info('audiooutput', 'out-2', 'AirPods'),
    ...(script.devices === 'noCamera'
      ? []
      : [
          info('videoinput', 'cam-1', 'FaceTime HD Camera'),
          info('videoinput', 'cam-2', 'Studio Display Camera'),
        ]),
  ]

  return {
    events,
    errors,
    logLevels: { ERROR: 'error' },
    setLogLevel: () => {},
    init: () => {},
    isWebRtcSupported: () => true,
    JitsiConnection,
    mediaDevices: {
      enumerateDevices: (callback: Handler) => callback(found),
      isDeviceChangeAvailable: () => true,
      getAudioOutputDevice: () => 'default',
      setAudioOutputDevice: () => Promise.resolve(),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    createLocalTracksFromMediaStreams: (made: Array<{ stream: MediaStream }>) =>
      made.map(({ stream }) => {
        const track = new Track('audio', null, 0, 'mix')
        track.stream = stream
        return track
      }),
    createLocalTracks: async (options: {
      devices: string[]
      micDeviceId?: string
      cameraDeviceId?: string
    }) => {
      const refuse = (name: string) => {
        throw Object.assign(new Error(name), { name: `gum.${name}` })
      }
      if (script.devices === 'asking') await new Promise(() => {})
      if (script.devices === 'denied') refuse('PERMISSION_DENIED')
      if (script.devices === 'noCamera' && options.devices.includes('video')) refuse('NOT_FOUND')
      return options.devices.map((kind) => {
        if (kind === 'video') {
          return new Track('video', null, 210, options.cameraDeviceId ?? 'cam-1')
        }
        const mic = new Track('audio', null, 0, options.micDeviceId ?? 'mic-1')
        setInterval(() => {
          if (!mic.muted) mic.emit('track.TRACK_AUDIO_LEVEL_CHANGED', script.level ?? 0)
        }, 200)
        return mic
      })
    },
  }
}

/** The scripted conference, from the test's side. */
export interface FakeMeet {
  /** Change how the next join() or device request ends. */
  set(patch: MeetScript): Promise<void>
  /** Send an event of the conference, by its name in the library. */
  fire(event: string, ...args: unknown[]): Promise<void>
  /** Drop the connection under the call. */
  drop(): Promise<void>
}

/** The library's chunk in the build (vite.config.ts, callLibraries; the facade 'start' in front of it stays real). */
const CHUNK = /\/assets\/call-meet-(?!start-)[^/]+\.js$/

/** Answer the library's chunk with the stand-in. Call before the first goto. */
export async function fakeMeetLibrary(page: Page, script: MeetScript = {}): Promise<FakeMeet> {
  await page.addInitScript((initial) => {
    ;(window as unknown as { __meet: unknown }).__meet = initial
  }, script)
  await page.route(CHUNK, async (route) => {
    // The bundler names the chunk's one export; the stand-in keeps the name.
    const real = await (await route.fetch()).text()
    const exported = /export\{[\w$]+ as ([\w$]+)\};?\s*$/.exec(real)?.[1]
    if (!exported) throw new Error('meet-library: the chunk has no single export')
    await route.fulfill({
      contentType: 'application/javascript',
      body: `const library = (${buildLibrary.toString()})();
const load = () => library;
export { load as ${exported} };`,
    })
  })
  return {
    set: (patch) =>
      page.evaluate((next) => {
        Object.assign((window as unknown as { __meet: object }).__meet, next)
      }, patch),
    fire: (event, ...args) =>
      page.evaluate(
        ([name, rest]) => {
          const meet = window as unknown as {
            __meet: { conference: { emit: (event: string, ...args: unknown[]) => void } }
          }
          meet.__meet.conference.emit(`conference.${name as string}`, ...(rest as unknown[]))
        },
        [event, args],
      ),
    drop: () =>
      page.evaluate(() => {
        const meet = window as unknown as {
          __meet: { connection: { emit: (event: string) => void } }
        }
        meet.__meet.connection.emit('connection.CONNECTION_FAILED')
      }),
  }
}
