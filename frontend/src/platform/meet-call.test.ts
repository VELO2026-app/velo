// =============================================================================
// VELO Frontend -- platform/meet-call.ts: one conference (FE-197)
// =============================================================================
//
// The library is a double. Proven here: what of the server's entry goes where,
// how the library's events become the call's few facts, that a session ends
// once and is silent afterwards, and whose picture is shown.
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetEntry, MeetSession } from '@/platform/meet-call'
import { fakeLibrary, fakeParticipant, FakeTrack } from '@/platform/meet-lib.testing'

let fake = fakeLibrary()
vi.mock('@/platform/meet-lib', () => ({ loadMeetLibrary: async () => fake.library }))

const { joinMeet } = await import('@/platform/meet-call')

const ENTRY: MeetEntry = {
  token: 'secret-token',
  expires_at: '2026-12-23T10:05:00Z',
  room: 'room-1',
  service_url: 'https://calls.example/http-bind?room=room-1',
  xmpp_domain: 'xmpp.example',
  muc_domain: 'rooms.example',
  stun_urls: ['stun:one.example:3478', 'stun:two.example:3478'],
}

const events = {
  joined: vi.fn(),
  waitingForHost: vi.fn(),
  refused: vi.fn(),
  ended: vi.fn(),
  full: vi.fn(),
  removed: vi.fn(),
  replaced: vi.fn(),
  closed: vi.fn(),
  lost: vi.fn(),
  stalled: vi.fn(),
  people: vi.fn(),
  level: vi.fn(),
}
const people = () => events.people.mock.lastCall?.[0]
const mic = new FakeTrack('audio')

async function open(): Promise<MeetSession> {
  const session = await joinMeet(ENTRY, { name: 'Vera', tracks: [mic as never] }, events)
  fake.connection.emit('connection.CONNECTION_ESTABLISHED')
  return session
}
const fire = (event: string, ...args: unknown[]) =>
  fake.conference.emit(`conference.${event}`, ...args)
const fail = (error: string, ...args: unknown[]) =>
  fire('CONFERENCE_FAILED', `failed.${error}`, ...args)

beforeEach(() => {
  fake = fakeLibrary()
  Object.values(events).forEach((spy) => spy.mockReset())
})

describe('the entry', () => {
  it('goes to the connection as the server gave it, with our own STUN servers', async () => {
    await open()
    const [appId, token, options] = fake.opened[0] ?? []
    expect(appId).toBeNull()
    expect(token).toBe('secret-token')
    expect(options).toMatchObject({
      hosts: { domain: 'xmpp.example', muc: 'rooms.example' },
      serviceUrl: 'https://calls.example/http-bind?room=room-1',
      p2p: {
        stunServers: [{ urls: 'stun:one.example:3478' }, { urls: 'stun:two.example:3478' }],
      },
    })
    expect(fake.connection.connect).toHaveBeenCalledWith({ name: 'room-1' })
  })

  it('names the person and brings their tracks before joining', async () => {
    await open()
    expect(fake.connection.initJitsiConference).toHaveBeenCalledWith('room-1', {})
    expect(fake.conference.setDisplayName).toHaveBeenCalledWith('Vera')
    expect(fake.conference.addTrack).toHaveBeenCalledWith(mic)
    const [added] = fake.conference.addTrack.mock.invocationCallOrder
    const [joined = 0] = fake.conference.join.mock.invocationCallOrder
    expect(added).toBeLessThan(joined)
  })
})

describe('what happens to a session', () => {
  it('no host yet: reported, and the same conference may be asked again', async () => {
    const session = await open()
    fail('MEMBERS_ONLY_ERROR', undefined, true)
    expect(events.waitingForHost).toHaveBeenCalledTimes(1)
    session.join()
    expect(fake.conference.join).toHaveBeenCalledTimes(2)
    fire('CONFERENCE_JOINED')
    expect(events.joined).toHaveBeenCalledTimes(1)
  })

  it('a refused reservation is told by its code, as a string; the session lives on', async () => {
    await open()
    fail('RESERVATION_ERROR', 409, 'words nobody reads')
    expect(events.refused).toHaveBeenCalledWith('409')
    expect(fake.connection.disconnect).not.toHaveBeenCalled()
  })

  it.each([
    ['CONFERENCE_DESTROYED', 'ended'],
    ['CONFERENCE_MAX_USERS', 'full'],
    ['ICE_FAILED', 'lost'],
    ['FOCUS_LEFT', 'lost'],
    ['VIDEOBRIDGE_NOT_AVAILABLE', 'lost'],
  ] as const)('%s: %s, once, and everything is closed', async (error, event) => {
    await open()
    fail(error)
    fail('FOCUS_LEFT')
    fake.connection.emit('connection.CONNECTION_DISCONNECTED')
    await vi.waitFor(() => expect(fake.connection.disconnect).toHaveBeenCalledTimes(1))
    expect(events[event]).toHaveBeenCalledTimes(1)
    const others = [events.ended, events.full, events.lost, events.removed]
    expect(others.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(1)
  })

  it('a lobby with the host inside is a closed door, not a wait without end', async () => {
    await open()
    fail('MEMBERS_ONLY_ERROR', 'lobby@rooms.example', true)
    expect(events.waitingForHost).toHaveBeenCalledTimes(1)
    fail('MEMBERS_ONLY_ERROR', 'lobby@rooms.example', false)
    expect(events.waitingForHost).toHaveBeenCalledTimes(1)
    expect(events.closed).toHaveBeenCalledTimes(1)
  })

  it('let go because the person came in from another device', async () => {
    await open()
    fire('KICKED', undefined, '', true)
    expect(events.replaced).toHaveBeenCalledTimes(1)
    expect(events.removed).not.toHaveBeenCalled()
  })

  it('removed by the host is not a lost connection', async () => {
    await open()
    fire('KICKED')
    expect(events.removed).toHaveBeenCalledTimes(1)
    expect(events.lost).not.toHaveBeenCalled()
  })

  it.each(['CONNECTION_FAILED', 'CONNECTION_DISCONNECTED'])(
    '%s of the connection is a loss, also before the conference exists',
    async (event) => {
      await joinMeet(ENTRY, { name: 'Vera', tracks: [] }, events)
      fake.connection.emit(`connection.${event}`)
      expect(events.lost).toHaveBeenCalledTimes(1)
    },
  )

  it('a stall and its end are passed on', async () => {
    await open()
    fire('CONNECTION_INTERRUPTED')
    fire('CONNECTION_RESTORED')
    expect(events.stalled.mock.calls).toEqual([[true], [false]])
  })

  it('leaves quietly: no event afterwards, the tracks stay open', async () => {
    const session = await open()
    await session.leave()
    expect(fake.conference.leave).toHaveBeenCalled()
    expect(fake.connection.disconnect).toHaveBeenCalled()
    fake.connection.emit('connection.CONNECTION_DISCONNECTED')
    fire('USER_JOINED', 'a')
    expect(events.lost).not.toHaveBeenCalled()
    expect(events.people).not.toHaveBeenCalled()
    expect(mic.dispose).not.toHaveBeenCalled()
    session.join()
    session.endForAll()
    expect(fake.conference.join).toHaveBeenCalledTimes(1)
    expect(fake.conference.end).not.toHaveBeenCalled()
  })

  it('left before the connection was made: no conference is opened', async () => {
    const session = await joinMeet(ENTRY, { name: 'Vera', tracks: [] }, events)
    await session.leave()
    fake.connection.emit('connection.CONNECTION_ESTABLISHED')
    expect(fake.connection.initJitsiConference).not.toHaveBeenCalled()
  })
})

describe('people', () => {
  it('named by the server first, then by themselves; the host is the moderator', async () => {
    await open()
    fake.conference.participants = [
      fakeParticipant('h', { name: 'Marina', nick: 'other', role: 'moderator' }),
      fakeParticipant('a', { nick: 'Anna' }),
      fakeParticipant('b'),
      fakeParticipant('r', { name: 'recorder', hidden: true }),
    ]
    fire('USER_JOINED', 'a')
    expect(people()).toMatchObject([
      { id: 'h', name: 'Marina', isHost: true },
      { id: 'a', name: 'Anna', isHost: false },
      { id: 'b', name: null, micOn: false, audio: null, video: null },
    ])
  })

  it('a picture that is muted or not arriving is not shown; the voice stays attached', async () => {
    await open()
    fake.conference.participants = [fakeParticipant('a')]
    const video = new FakeTrack('video', 'a')
    const audio = new FakeTrack('audio', 'a')
    fire('TRACK_ADDED', video)
    fire('TRACK_ADDED', audio)
    expect(people()[0]).toMatchObject({ video, audio, micOn: true })

    video.streaming = 'inactive'
    video.emit('track.TRACK_STREAMING_STATUS_CHANGED')
    expect(people()[0].video).toBeNull()

    video.streaming = 'active'
    video.muted = true
    audio.muted = true
    fire('TRACK_MUTE_CHANGED', video)
    expect(people()[0]).toMatchObject({ video: null, audio, micOn: false })
  })

  it('moving to another connection: the late removal of the old track keeps the new one', async () => {
    await open()
    fake.conference.participants = [fakeParticipant('a')]
    const direct = new FakeTrack('video', 'a', 'direct')
    const bridged = new FakeTrack('video', 'a', 'bridged')
    fire('TRACK_ADDED', direct)
    fire('TRACK_ADDED', bridged)
    fire('TRACK_REMOVED', direct)
    expect(people()[0].video).toBe(bridged)
    expect(direct.listeners('track.TRACK_STREAMING_STATUS_CHANGED')).toBe(0)
  })

  it('what a sound with music in it says of the microphone (FE-547)', async () => {
    await open()
    const says = { velo_voice: 'off' }
    fake.conference.participants = [fakeParticipant('h', { says })]
    fire('TRACK_ADDED', new FakeTrack('audio', 'h'))
    expect(people()[0]).toMatchObject({ micOn: false, mixed: false })
    says.velo_voice = 'mixed'
    fire('PARTICIPANT_PROPERTY_CHANGED')
    expect(people()[0]).toMatchObject({ micOn: true, mixed: true })
    says.velo_voice = 'on'
    fire('PARTICIPANT_PROPERTY_CHANGED')
    expect(people()[0]).toMatchObject({ micOn: true, mixed: false })
  })

  it('their own tracks are not another person', async () => {
    await open()
    fire('TRACK_ADDED', mic)
    expect(events.people).not.toHaveBeenCalled()
  })

  it('loudness: other people by id, this person as null', async () => {
    await open()
    fire('TRACK_AUDIO_LEVEL_CHANGED', 'a', 0.3)
    fire('TRACK_AUDIO_LEVEL_CHANGED', 'me', 0.2)
    expect(events.level.mock.calls).toEqual([
      ['a', 0.3],
      [null, 0.2],
    ])
  })
})

describe('what is received', () => {
  it('the person on the main place in full, asked by the source of their picture', async () => {
    const session = await open()
    session.setPicture({ limit: 16, height: 180, main: { id: 'h', height: 720 } })
    expect(fake.conference.setReceiverConstraints).toHaveBeenLastCalledWith({
      lastN: 16,
      defaultConstraints: { maxHeight: 180 },
    })
    // The picture arrives later than the wish.
    fire('TRACK_ADDED', new FakeTrack('video', 'h', 'h-v0'))
    expect(fake.conference.setReceiverConstraints).toHaveBeenLastCalledWith({
      lastN: 16,
      defaultConstraints: { maxHeight: 180 },
      constraints: { 'h-v0': { maxHeight: 720 } },
      onStageSources: ['h-v0'],
    })
  })

  it('a device changed before the conference exists goes in with the entry', async () => {
    const session = await joinMeet(ENTRY, { name: 'Vera', tracks: [mic as never] }, events)
    const other = new FakeTrack('audio')
    await session.swapTrack(mic as never, other as never)
    fake.connection.emit('connection.CONNECTION_ESTABLISHED')
    expect(fake.conference.addTrack.mock.calls).toEqual([[other]])
    expect(fake.conference.replaceTrack).not.toHaveBeenCalled()
  })
})

it('what the sound carries is told to the room, once, before the entry too', async () => {
  const session = await joinMeet(ENTRY, { name: 'Vera', tracks: [] }, events)
  session.setVoice('mixed')
  fake.connection.emit('connection.CONNECTION_ESTABLISHED')
  session.setVoice('mixed')
  session.setVoice('off')
  session.setVoice('on')
  expect(fake.conference.setLocalParticipantProperty.mock.calls).toEqual([
    ['velo_voice', 'mixed'],
    ['velo_voice', 'off'],
    ['velo_voice', 'on'],
  ])
})

it('ending for everybody is offered only when the server supports it', async () => {
  const session = await open()
  expect(session.canEndForAll()).toBe(true)
  fake.conference.isEndConferenceSupported.mockReturnValue(false)
  expect(session.canEndForAll()).toBe(false)
})
