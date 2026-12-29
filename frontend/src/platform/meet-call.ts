// =============================================================================
// VELO Frontend -- one conference of a meet call (FE-197)
// =============================================================================
//
// joinMeet() takes one entry minted by the server (POST .../meeting/entry), one
// person and their tracks, and turns the library's events into the few facts
// the call is made of: joined, waiting for the host, refused, ended, lost.
// What to DO about each -- wait, ask the server again, reconnect -- is
// decided in composables/useMeetCall.ts; nothing here retries on its own.
//
// One session = one entry. A lost session is left and a new one is opened
// with a new entry: the token lives minutes, and the server decides anew.
//
// NOTHING OF THE ENTRY STAYS after the session. The token goes into the
// connection; it is never stored, logged or put into an error message here.
//
// THE HOST'S ABSENCE is not a failure: the room exists but is closed to
// members until the host comes (MEMBERS_ONLY_ERROR). The same conference
// object may then join() again. So may it after a refused reservation
// (RESERVATION_ERROR): the library forgets the failed request.
// =============================================================================

import {
  loadMeetLibrary,
  type LibConference,
  type LibParticipant,
  type LibRemoteTrack,
  type LibTrack,
} from './meet-lib'
import type { MeetLocalTrack } from './meet-media'

/** An entry as meet gives it (`data` of the meeting's entry). The token is a
 * credential: handed to the library and dropped. */
export interface MeetEntry {
  token: string
  expires_at: string
  room: string
  service_url: string
  xmpp_domain: string
  muc_domain: string
  stun_urls: string[]
}

/** Anything a tile or an audio sink can play. */
export type MeetTrack = Pick<LibTrack, 'attach' | 'detach'>

/** Another person in the call. */
export interface MeetPerson {
  id: string
  /** Null while the server has not said it. */
  name: string | null
  isHost: boolean
  /** The voice; attached even while the microphone is off. */
  audio: MeetTrack | null
  /** The picture, only while there is one to see (camera on, frames coming). */
  video: MeetTrack | null
  micOn: boolean
  /** Their sound carries music too: how loud it is says nothing about speech. */
  mixed: boolean
}

/**
 * What a person's sound carries. 'on': the voice alone (the track's own mute
 * tells the rest). 'mixed': the voice and music. 'off': music over a microphone
 * that is off.
 */
export type MeetVoice = 'on' | 'mixed' | 'off'

/** What happens to a session, in the call's own words. */
export interface MeetSessionEvents {
  /** In the conference: people see and hear each other. */
  joined: () => void
  /** The host is not there yet; join() asks again. */
  waitingForHost: () => void
  /** The server behind the conference refused to open it, by its HTTP code. */
  refused: (code: string) => void
  /** The meeting is over for everybody. */
  ended: () => void
  /** No seats left. */
  full: () => void
  /** The host removed this person. */
  removed: () => void
  /** The same person came in from another device, and this one was let go. */
  replaced: () => void
  /** The server keeps a door nobody can open from here (a lobby). */
  closed: () => void
  /** The session is dead for any other reason; only a new one helps. */
  lost: () => void
  /** The picture and sound stalled (true) or came back (false) on their own. */
  stalled: (on: boolean) => void
  /** Everybody else, in the order they came. */
  people: (list: MeetPerson[]) => void
  /** How loud a person is now, 0..1; `null` is this person. */
  level: (id: string | null, level: number) => void
}

/** What the screen wants to receive. */
export interface MeetPicture {
  /** Most pictures to receive at once. */
  limit: number
  /** Height of an ordinary tile, px of the video. */
  height: number
  /** The person on the main place, received larger; null = nobody. */
  main: { id: string; height: number } | null
}

/** One live session. Every method is safe to call after leave(). */
export interface MeetSession {
  /** Ask to be let in again (after waitingForHost or refused). */
  join: () => void
  /** Leave quietly; no event comes after this. The tracks stay open. */
  leave: () => Promise<void>
  /** Whether "end for everybody" is on offer (known once inside). */
  canEndForAll: () => boolean
  /** End the meeting for everybody; `ended` follows. */
  endForAll: () => void
  /** Put another camera or microphone in place of the old one. */
  swapTrack: (old: MeetLocalTrack | null, next: MeetLocalTrack | null) => Promise<void>
  setPicture: (picture: MeetPicture) => void
  /** Tell the others what this person's sound carries (music, FE-547). */
  setVoice: (voice: MeetVoice) => void
}

/** This person, as the others see them. */
export interface MeetSelf {
  name: string
  tracks: MeetLocalTrack[]
}

/** The mark of setVoice in the room. With music in the same track, neither its
 *  mute nor its loudness says anything about the microphone. */
const VOICE = 'velo_voice'

/** A picture that is announced but not arriving (the bridge paused it, the
 *  sender's network broke) freezes on its last frame: show the avatar. */
const NO_FRAMES = new Set(['inactive', 'interrupted'])

function personOf(p: LibParticipant, tracks: Iterable<LibRemoteTrack>): MeetPerson {
  let audio: LibRemoteTrack | null = null
  let video: LibRemoteTrack | null = null
  for (const track of tracks) {
    if (track.getParticipantId() !== p.getId()) continue
    // The last one wins: while the call moves between the direct and the
    // bridged connection, the new track is announced beside the old one.
    if (track.getType() === 'audio') audio = track
    else video = track
  }
  const seen = video && !video.isMuted() && !NO_FRAMES.has(video.getTrackStreamingStatus() ?? '')
  const voice = p.getProperty(VOICE)
  return {
    id: p.getId(),
    name: p.getIdentity()?.user?.name || p.getDisplayName() || null,
    isHost: p.getRole() === 'moderator',
    audio,
    video: seen ? video : null,
    micOn: !!audio && !audio.isMuted() && voice !== 'off',
    mixed: voice === 'mixed',
  }
}

/**
 * Open a session with one entry of the server and ask to be let in. Resolves
 * once the session exists; what came of it arrives through `events`.
 *
 * @throws MeetUnavailableError - no calls on this page, or the code did not load.
 */
export async function joinMeet(
  entry: MeetEntry,
  self: MeetSelf,
  events: MeetSessionEvents,
): Promise<MeetSession> {
  const lib = await loadMeetLibrary()
  const on = lib.events.conference
  const failed = lib.errors.conference
  const streaming = lib.events.track.TRACK_STREAMING_STATUS_CHANGED

  let over = false
  let conference: LibConference | null = null
  let picture: MeetPicture | null = null
  let voice: MeetVoice = 'on'
  const tracks = new Set<LibRemoteTrack>()
  let mine = self.tracks

  const connection = new lib.JitsiConnection(null, entry.token, {
    hosts: { domain: entry.xmpp_domain, muc: entry.muc_domain },
    // Carries ?room= already; passed as it came.
    serviceUrl: entry.service_url,
    p2p: { stunServers: entry.stun_urls.map((urls) => ({ urls })) },
    // A cancelled beforeunload ("stay on the page?") must not end the call;
    // the library still leaves on pagehide.
    disableBeforeUnloadHandlers: true,
  })

  /** Report the end of this session once; whatever follows is its echo. */
  function finish(report: () => void): void {
    if (over) return
    void leave()
    report()
  }

  async function leave(): Promise<void> {
    if (over) return
    over = true
    for (const track of tracks) track.removeEventListener(streaming, tellPeople)
    tracks.clear()
    try {
      await conference?.leave()
    } catch {
      // The conference is already gone; the connection is closed below.
    }
    try {
      await connection.disconnect()
    } catch {
      // Already closed.
    }
  }

  function tellPeople(): void {
    if (over || !conference) return
    events.people(
      conference
        .getParticipants()
        .filter((p) => !p.isHidden())
        .map((p) => personOf(p, tracks)),
    )
  }

  /** The library and the bridge name a picture by its source, not its person. */
  function applyPicture(): void {
    if (over || !conference || !picture) return
    const { limit, height, main } = picture
    const source = [...tracks]
      .filter((t) => t.getType() === 'video' && t.getParticipantId() === main?.id)
      .at(-1)
      ?.getSourceName()
    conference.setReceiverConstraints({
      lastN: limit,
      defaultConstraints: { maxHeight: height },
      ...(main && source
        ? { constraints: { [source]: { maxHeight: main.height } }, onStageSources: [source] }
        : {}),
    })
  }

  function onFailed(error: string, ...details: unknown[]): void {
    if (over) return
    if (error === failed.MEMBERS_ONLY_ERROR) {
      // A lobby (its room is named) without the mark of an absent host: the
      // host is inside and has no way to let anybody in from our screen.
      const [lobby, noHost] = details
      if (lobby && !noHost) finish(events.closed)
      else events.waitingForHost()
    } else if (error === failed.RESERVATION_ERROR) events.refused(String(details[0]))
    else if (error === failed.CONFERENCE_DESTROYED) finish(events.ended)
    else if (error === failed.CONFERENCE_MAX_USERS) finish(events.full)
    else finish(events.lost)
  }

  function openConference(): void {
    if (over) return
    const room = connection.initJitsiConference(entry.room, {})
    conference = room
    const listen = (event: string, handler: (...args: never[]) => void): void =>
      room.on(event, handler)

    listen(on.CONFERENCE_JOINED, () => {
      if (over) return
      events.joined()
      applyPicture()
      tellPeople()
    })
    listen(on.CONFERENCE_FAILED, onFailed)
    listen(on.KICKED, (_by: unknown, _reason: unknown, movedToOtherDevice?: boolean) =>
      finish(movedToOtherDevice ? events.replaced : events.removed),
    )
    // The computer slept: every connection of the page is stale.
    listen(on.SUSPEND_DETECTED, () => finish(events.lost))
    listen(on.CONNECTION_INTERRUPTED, () => {
      if (!over) events.stalled(true)
    })
    listen(on.CONNECTION_RESTORED, () => {
      if (!over) events.stalled(false)
    })
    for (const event of [
      on.USER_JOINED,
      on.USER_LEFT,
      on.USER_ROLE_CHANGED,
      on.DISPLAY_NAME_CHANGED,
      on.PARTICIPANT_PROPERTY_CHANGED,
      on.TRACK_MUTE_CHANGED,
    ]) {
      listen(event, tellPeople)
    }
    listen(on.TRACK_ADDED, (track: LibRemoteTrack & { isLocal(): boolean }) => {
      if (over || track.isLocal()) return
      tracks.add(track)
      // Listening is also what makes the library watch the stream.
      if (track.getType() === 'video') track.addEventListener(streaming, tellPeople)
      applyPicture()
      tellPeople()
    })
    listen(on.TRACK_REMOVED, (track: LibRemoteTrack) => {
      if (!tracks.delete(track)) return
      track.removeEventListener(streaming, tellPeople)
      tellPeople()
    })
    listen(on.TRACK_AUDIO_LEVEL_CHANGED, (id: string, level: number) => {
      if (!over) events.level(id === room.myUserId() ? null : id, level)
    })

    room.setDisplayName(self.name)
    if (voice !== 'on') room.setLocalParticipantProperty(VOICE, voice)
    for (const track of mine) void room.addTrack(track).catch(() => undefined)
    room.join()
  }

  const wire = lib.events.connection
  connection.addEventListener(wire.CONNECTION_ESTABLISHED, openConference)
  connection.addEventListener(wire.CONNECTION_FAILED, () => finish(events.lost))
  connection.addEventListener(wire.CONNECTION_DISCONNECTED, () => finish(events.lost))
  connection.connect({ name: entry.room })

  return {
    join: () => {
      if (!over) conference?.join()
    },
    leave,
    canEndForAll: () => !over && !!conference?.isEndConferenceSupported(),
    endForAll: () => {
      if (!over) conference?.end()
    },
    swapTrack: async (old, next) => {
      // Said twice (the entry already brought it) is done once.
      const gone = old && mine.includes(old) ? old : null
      const come = next && !mine.includes(next) ? next : null
      if (!gone && !come) return
      mine = [...mine.filter((t) => t !== gone), ...(come ? [come] : [])]
      // Before the conference exists the list alone is enough.
      if (!over && conference) await conference.replaceTrack(gone, come)
    },
    setPicture: (next) => {
      picture = next
      applyPicture()
    },
    setVoice: (next) => {
      if (next === voice) return
      voice = next
      if (!over) conference?.setLocalParticipantProperty(VOICE, voice)
    },
  }
}
