// =============================================================================
// VELO Frontend -- the conference library behind a meet call (FE-197)
// =============================================================================
//
// One place that loads lib-jitsi-meet and names the slice of it the app uses.
// platform/meet-media.ts (this device's camera and microphone) and
// platform/meet-call.ts (the conference) stand on it; nothing else imports it.
//
// THE VERSION FOLLOWS THE MEET SERVER. package.json points at an official
// GitHub release of the library, the one the server's own web client is built
// with; it is raised together with the server, never on its own.
//
// LAZY, ON PURPOSE. The library is about 295 kB gzip. It is imported when
// somebody opens the call screen, never at module load; vite.config.ts gives
// it one named chunk ('meet-call') the service worker keeps out of the
// precache.
//
// WHAT IS SWITCHED OFF. No analytics, no third-party requests, no settings in
// localStorage (the library's own keys would name it on the person's device),
// errors only in the console. The STUN addresses come from our server with
// every entry (meet-call.ts); without them the library would ask its vendor's.
// =============================================================================

/** The media element of a tile or an audio sink. */
type Sink = HTMLMediaElement

/** What a local and a remote track have in common. */
export interface LibTrack {
  getType(): 'audio' | 'video'
  isMuted(): boolean
  attach(sink: Sink): Promise<void>
  detach(sink: Sink): void
  addEventListener(event: string, handler: (...args: never[]) => void): void
  removeEventListener(event: string, handler: (...args: never[]) => void): void
}

/** A track of this device. mute() on a camera stops the camera itself. */
export interface LibLocalTrack extends LibTrack {
  mute(): Promise<void>
  unmute(): Promise<void>
  dispose(): Promise<void>
  getDeviceId(): string
  /** What the device gives, before anything the conference does to it. */
  getOriginalStream(): MediaStream
  /** The device itself is gone (unplugged, permission withdrawn); false for a muted camera. */
  isEnded(): boolean
}

/** A track of another person. */
export interface LibRemoteTrack extends LibTrack {
  getParticipantId(): string | undefined
  getSourceName(): string | undefined
  /** 'active' | 'inactive' | 'interrupted' | 'restoring', or null before it is known. */
  getTrackStreamingStatus(): string | null
}

/** Another person in the conference. */
export interface LibParticipant {
  getId(): string
  getDisplayName(): string | undefined
  getIdentity(): { user?: { name?: string } } | undefined
  getRole(): string
  isHidden(): boolean
  /** What the person's page said about itself (setLocalParticipantProperty). */
  getProperty(name: string): string | undefined
}

/** What the bridge is asked to send. */
export interface LibReceiverConstraints {
  lastN: number
  defaultConstraints: { maxHeight: number }
  constraints?: Record<string, { maxHeight: number }>
  onStageSources?: string[]
}

type ConferenceEvent =
  | 'CONFERENCE_JOINED'
  | 'CONFERENCE_FAILED'
  | 'KICKED'
  | 'SUSPEND_DETECTED'
  | 'CONNECTION_INTERRUPTED'
  | 'CONNECTION_RESTORED'
  | 'USER_JOINED'
  | 'USER_LEFT'
  | 'USER_ROLE_CHANGED'
  | 'DISPLAY_NAME_CHANGED'
  | 'PARTICIPANT_PROPERTY_CHANGED'
  | 'TRACK_MUTE_CHANGED'
  | 'TRACK_ADDED'
  | 'TRACK_REMOVED'
  | 'TRACK_AUDIO_LEVEL_CHANGED'

/** One room, from join() to leave(). */
export interface LibConference {
  on(event: string, handler: (...args: never[]) => void): void
  join(): void
  leave(): Promise<unknown>
  end(): void
  isEndConferenceSupported(): boolean
  setDisplayName(name: string): void
  /** Tell everybody in the room, those who come later included. */
  setLocalParticipantProperty(name: string, value: string): void
  addTrack(track: LibLocalTrack): Promise<unknown>
  replaceTrack(old: LibLocalTrack | null, next: LibLocalTrack | null): Promise<unknown>
  getParticipants(): LibParticipant[]
  myUserId(): string
  setReceiverConstraints(constraints: LibReceiverConstraints): void
}

/** The signalling connection a conference is opened on. */
export interface LibConnection {
  addEventListener(event: string, handler: (...args: never[]) => void): void
  connect(options: { name: string }): void
  disconnect(): Promise<unknown>
  initJitsiConference(room: string, config: Record<string, unknown>): LibConference
}

/** The slice of the library the app uses. */
export interface MeetLibrary {
  init(options: Record<string, unknown>): void
  isWebRtcSupported(): boolean
  setLogLevel(level: string): void
  logLevels: { ERROR: string }
  createLocalTracks(options: {
    devices: Array<'audio' | 'video'>
    micDeviceId?: string
    cameraDeviceId?: string
    resolution?: number
  }): Promise<LibLocalTrack[]>
  /** A track of the app's own making; it opens no device. */
  createLocalTracksFromMediaStreams(
    tracks: Array<{ stream: MediaStream; mediaType: 'audio' | 'video' }>,
  ): LibLocalTrack[]
  mediaDevices: {
    enumerateDevices(callback: (devices: MediaDeviceInfo[]) => void): void
    isDeviceChangeAvailable(kind: 'output'): boolean
    getAudioOutputDevice(): string
    setAudioOutputDevice(id: string): Promise<unknown>
    addEventListener(event: string, handler: (...args: never[]) => void): void
    removeEventListener(event: string, handler: (...args: never[]) => void): void
  }
  JitsiConnection: new (
    appId: null,
    token: string,
    options: Record<string, unknown>,
  ) => LibConnection
  /** Names by key: the values are the library's own strings. */
  events: {
    conference: Record<ConferenceEvent, string>
    connection: Record<
      'CONNECTION_ESTABLISHED' | 'CONNECTION_FAILED' | 'CONNECTION_DISCONNECTED',
      string
    >
    track: Record<
      'TRACK_STREAMING_STATUS_CHANGED' | 'TRACK_AUDIO_LEVEL_CHANGED' | 'LOCAL_TRACK_STOPPED',
      string
    >
    mediaDevices: Record<'DEVICE_LIST_CHANGED', string>
  }
  errors: {
    conference: Record<
      'MEMBERS_ONLY_ERROR' | 'RESERVATION_ERROR' | 'CONFERENCE_DESTROYED' | 'CONFERENCE_MAX_USERS',
      string
    >
    track: Record<string, string>
  }
}

/** Why a call cannot even be set up on this page. */
export class MeetUnavailableError extends Error {
  constructor(
    /** 'load': the code did not arrive (retry helps). 'unsupported': this
     *  browser has no calls, or the page is not served over https. */
    readonly reason: 'load' | 'unsupported',
  ) {
    super(`meet call: ${reason}`)
    this.name = 'MeetUnavailableError'
  }
}

/** A Storage that lives as long as the page and leaves nothing behind. */
function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  }
}

let library: Promise<MeetLibrary> | null = null

/**
 * Load the conference library and set it up, once per page.
 *
 * @throws MeetUnavailableError - the chunk did not load, or this browser
 *  cannot make calls. A failed load is retried by the next call.
 */
export function loadMeetLibrary(): Promise<MeetLibrary> {
  library ??= load().catch((e: unknown) => {
    library = null
    throw e
  })
  return library
}

async function load(): Promise<MeetLibrary> {
  let lib: MeetLibrary
  try {
    const module = await import('lib-jitsi-meet/dist/umd/lib-jitsi-meet.min.js')
    lib = module.default as MeetLibrary
  } catch {
    throw new MeetUnavailableError('load')
  }
  // The log level goes first: init() itself writes to the console.
  lib.setLogLevel(lib.logLevels.ERROR)
  // No mediaDevices = an http page or a WebView without calls; init() reads it.
  if (!('mediaDevices' in navigator) || !lib.isWebRtcSupported()) {
    throw new MeetUnavailableError('unsupported')
  }
  lib.init({
    disableThirdPartyRequests: true,
    enableAnalyticsLogging: false,
    externalStorage: memoryStorage(),
  })
  return lib
}
