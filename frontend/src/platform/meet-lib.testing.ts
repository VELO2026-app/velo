/**
 * A double of the conference library for the unit tests of platform/meet-*.ts
 * (FE-197): events and errors named after their keys, every object an event
 * emitter the test can fire.
 */
import { vi } from 'vitest'

type Handler = (...args: unknown[]) => void

/** addEventListener / on / emit, as the library's objects have them. */
export class FakeEmitter {
  readonly handlers = new Map<string, Set<Handler>>()
  on = (event: string, handler: Handler): void => {
    const known = this.handlers.get(event) ?? new Set<Handler>()
    this.handlers.set(event, known.add(handler))
  }
  addEventListener = this.on
  removeEventListener = (event: string, handler: Handler): void => {
    this.handlers.get(event)?.delete(handler)
  }
  emit(event: string, ...args: unknown[]): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) handler(...args)
  }
  listeners(event: string): number {
    return this.handlers.get(event)?.size ?? 0
  }
}

/** A track, of this device (`owner` null) or of another person. */
export class FakeTrack extends FakeEmitter {
  muted = false
  ended = false
  streaming: string | null = 'active'
  attach = vi.fn().mockResolvedValue(undefined)
  detach = vi.fn()
  mute = vi.fn(() => Promise.resolve(void (this.muted = true)))
  unmute = vi.fn(() => Promise.resolve(void (this.muted = false)))
  dispose = vi.fn(() => Promise.resolve(void (this.ended = true)))
  constructor(
    readonly kind: 'audio' | 'video',
    readonly owner: string | null = null,
    readonly source = `${owner}-${kind}`,
  ) {
    super()
  }
  getType = () => this.kind
  isLocal = () => this.owner === null
  isMuted = () => this.muted
  isEnded = () => this.ended
  getParticipantId = () => this.owner
  getSourceName = () => this.source
  getTrackStreamingStatus = () => this.streaming
  getDeviceId = () => this.source
  /** Stands for the stream: the same object, so a test can tell whose it is. */
  getOriginalStream = () => this
}

const named = (prefix: string): Record<string, string> =>
  new Proxy({}, { get: (_, key) => `${prefix}.${String(key)}` })

/** Another person's record in the conference. */
export function fakeParticipant(
  id: string,
  over: {
    name?: string
    nick?: string
    role?: string
    hidden?: boolean
    says?: Record<string, string>
  } = {},
): Record<string, unknown> {
  return {
    getId: () => id,
    getIdentity: () => (over.name ? { user: { name: over.name } } : undefined),
    getDisplayName: () => over.nick,
    getRole: () => over.role ?? 'none',
    isHidden: () => over.hidden ?? false,
    getProperty: (name: string) => over.says?.[name],
  }
}

/** The library with one connection and one conference, both kept for the test. */
export function fakeLibrary() {
  const conference = Object.assign(new FakeEmitter(), {
    participants: [] as Array<Record<string, unknown>>,
    getParticipants: () => conference.participants,
    myUserId: () => 'me',
    join: vi.fn(),
    leave: vi.fn().mockResolvedValue(undefined),
    end: vi.fn(),
    isEndConferenceSupported: vi.fn(() => true),
    setDisplayName: vi.fn(),
    setLocalParticipantProperty: vi.fn(),
    addTrack: vi.fn().mockResolvedValue(undefined),
    replaceTrack: vi.fn().mockResolvedValue(undefined),
    setReceiverConstraints: vi.fn(),
  })
  const connection = Object.assign(new FakeEmitter(), {
    connect: vi.fn(),
    disconnect: vi.fn().mockResolvedValue(undefined),
    initJitsiConference: vi.fn(() => conference),
  })
  const opened: unknown[][] = []
  return {
    conference,
    connection,
    /** The arguments every connection was made with. */
    opened,
    library: {
      events: {
        conference: named('conference'),
        connection: named('connection'),
        track: named('track'),
        mediaDevices: named('devices'),
      },
      errors: { conference: named('failed'), track: named('gum') },
      createLocalTracks: vi.fn(),
      createLocalTracksFromMediaStreams: vi.fn((made: Array<{ mediaType: 'audio' | 'video' }>) =>
        made.map((one) => new FakeTrack(one.mediaType, null, 'mix')),
      ),
      mediaDevices: Object.assign(new FakeEmitter(), {
        enumerateDevices: vi.fn(),
        isDeviceChangeAvailable: vi.fn(() => true),
        getAudioOutputDevice: vi.fn(() => ''),
        setAudioOutputDevice: vi.fn().mockResolvedValue(undefined),
      }),
      JitsiConnection: function (...args: unknown[]) {
        opened.push(args)
        return connection
      },
    },
  }
}
