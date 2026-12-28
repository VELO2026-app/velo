// =============================================================================
// VELO Frontend -- useMeetCall: the life of a meet call (FE-197)
// =============================================================================
//
// The server (enterMeeting) and one session of the conference (joinMeet) are
// doubles; what is proven here is what the call does next after each of their
// answers, on fake timers: the five-second knock, the ninety seconds of "being
// created", the spread of reconnections under the server's limit of six
// entries a minute, and which refusals end it.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { ApiResponseError } from '@/api/client'
import type { MeetPerson, MeetSessionEvents } from '@/platform/meet-call'
import { MeetUnavailableError } from '@/platform/meet-lib'
import type { MeetCall } from '@/composables/useMeetCall'

const enterMeeting = vi.fn()
const resolveEntry = vi.fn()
vi.mock('@/api/practices', () => ({
  enterMeeting: (...args: unknown[]) => enterMeeting(...args),
  resolveEntry: (...args: unknown[]) => resolveEntry(...args),
}))

interface FakeSession {
  events: MeetSessionEvents
  tracks: unknown[]
  join: ReturnType<typeof vi.fn>
  leave: ReturnType<typeof vi.fn>
  endForAll: ReturnType<typeof vi.fn>
  swapTrack: ReturnType<typeof vi.fn>
  setPicture: ReturnType<typeof vi.fn>
  setVoice: ReturnType<typeof vi.fn>
  canEndForAll: () => boolean
}
const sessions: FakeSession[] = []
const joinMeet = vi.fn()
vi.mock('@/platform/meet-call', () => ({
  joinMeet: (...args: unknown[]) => joinMeet(...args),
}))

const {
  useMeetCall,
  ANSWER_LIMIT_MS,
  RECONNECT_DELAYS_MS,
  STABLE_CALL_MS,
  SPEECH_HOLD_MS,
  MAIN_HOLD_MS,
} = await import('@/composables/useMeetCall')

let scope: EffectScope
let call: MeetCall
const ownLevel = ref<number | null>(null)
const last = (): FakeSession => {
  const session = sessions.at(-1)
  if (!session) throw new Error('no session was opened')
  return session
}
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

function refusal(
  code: string,
  extra: Record<string, unknown> = {},
  status = 409,
): ApiResponseError {
  const error = new ApiResponseError(status, 'words', code)
  error.extra = extra
  return error
}

/** The server's answer: the connector and what its screen needs. */
const ENTRY = { connector: 'meet', data: { token: 'secret' } }

const person = (id: string, over: Partial<MeetPerson> = {}): MeetPerson => ({
  id,
  name: id,
  isHost: false,
  audio: { attach: vi.fn(), detach: vi.fn() },
  video: { attach: vi.fn(), detach: vi.fn() },
  micOn: true,
  mixed: false,
  ...over,
})

async function entered(): Promise<void> {
  call.enter()
  await settle()
  last().events.joined()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-23T10:00:00Z'))
  sessions.length = 0
  enterMeeting.mockReset().mockResolvedValue(ENTRY)
  resolveEntry.mockReset().mockResolvedValue({ kind: 'personal', meeting_generation: 1 })
  joinMeet
    .mockReset()
    .mockImplementation(
      async (_entry: unknown, self: { tracks: unknown[] }, events: MeetSessionEvents) => {
        const session: FakeSession = {
          events,
          tracks: self.tracks,
          join: vi.fn(),
          leave: vi.fn().mockResolvedValue(undefined),
          endForAll: vi.fn(),
          swapTrack: vi.fn().mockResolvedValue(undefined),
          setPicture: vi.fn(),
          setVoice: vi.fn(),
          canEndForAll: () => true,
        }
        sessions.push(session)
        return session
      },
    )
  ownLevel.value = null
  scope = effectScope()
  scope.run(() => {
    call = useMeetCall({
      practiceId: 'p1',
      generation: 1,
      isHost: false,
      name: () => 'Vera',
      tracks: () => ['mic' as never],
      ownLevel: () => ownLevel.value,
    })
  })
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('entering', () => {
  it('asks the server for an entry, opens a session with it and is in the call', async () => {
    call.enter()
    expect(call.phase.value).toBe('connecting')
    await settle()
    expect(enterMeeting).toHaveBeenCalledWith('p1')
    expect(joinMeet.mock.calls[0]?.[0]).toEqual({ token: 'secret' })
    expect(last().tracks).toEqual(['mic'])
    last().events.joined()
    expect(call.phase.value).toBe('inCall')
    expect(call.wasInCall.value).toBe(true)
  })

  it.each([
    ['meeting_closed', 'ended'],
    ['meeting_full', 'full'],
    ['entry_not_joinable', 'changed'],
  ])('the server says %s: %s, and no session is opened', async (code, phase) => {
    enterMeeting.mockImplementation(() => Promise.reject(refusal(code)))
    call.enter()
    await settle()
    expect(call.phase.value).toBe(phase)
    expect(joinMeet).not.toHaveBeenCalled()
  })

  it.each([
    [429, 'rate_limited', 'busy'],
    [503, 'meeting_unavailable', 'unavailable'],
    [500, 'unknown', 'failed'],
    [404, 'not_found', 'changed'],
  ])('%i %s before the call: %s, and it is not retried by itself', async (status, code, phase) => {
    enterMeeting.mockImplementation(() => Promise.reject(refusal(code, {}, status)))
    call.enter()
    await settle()
    expect(call.phase.value).toBe(phase)
    await wait(120_000)
    expect(enterMeeting).toHaveBeenCalledTimes(1)
  })

  it('too early and left: does not enter behind the person', async () => {
    enterMeeting.mockRejectedValueOnce(
      refusal('meeting_too_early', { opens_at: '2026-12-23T10:01:00Z' }),
    )
    call.enter()
    await settle()
    call.leave()
    await wait(120_000)
    expect(enterMeeting).toHaveBeenCalledTimes(1)
  })

  it('a browser without calls is told so; a chunk that did not load is a failure', async () => {
    joinMeet.mockRejectedValueOnce(new MeetUnavailableError('unsupported'))
    call.enter()
    await settle()
    expect(call.phase.value).toBe('unsupported')
    joinMeet.mockRejectedValueOnce(new MeetUnavailableError('load'))
    call.enter()
    await settle()
    expect(call.phase.value).toBe('failed')
  })

  it('no word from the conference: a failure, with the session left', async () => {
    call.enter()
    await wait(ANSWER_LIMIT_MS)
    expect(call.phase.value).toBe('failed')
    expect(last().leave).toHaveBeenCalled()
  })

  it('a repeat after a failure takes a new entry', async () => {
    call.enter()
    await settle()
    last().events.lost()
    expect(call.phase.value).toBe('failed')
    call.enter()
    await settle()
    expect(enterMeeting).toHaveBeenCalledTimes(2)
    expect(sessions).toHaveLength(2)
  })

  it('left while the server was answering: the late session is not opened', async () => {
    let answer: (value: unknown) => void = () => undefined
    enterMeeting.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    call.enter()
    call.leave()
    answer(ENTRY)
    await settle()
    expect(joinMeet).not.toHaveBeenCalled()
    expect(call.phase.value).toBe('idle')
  })
})

describe('waiting for the host', () => {
  it('knocks on the same session every five seconds, without new entries', async () => {
    call.enter()
    await settle()
    last().events.waitingForHost()
    expect(call.phase.value).toBe('waitingForHost')
    for (let n = 1; n <= 3; n += 1) {
      await wait(5_000)
      expect(last().join).toHaveBeenCalledTimes(n)
      last().events.waitingForHost()
    }
    last().events.joined()
    expect(call.phase.value).toBe('inCall')
    await wait(60_000)
    expect(last().join).toHaveBeenCalledTimes(3)
    expect(enterMeeting).toHaveBeenCalledTimes(1)
  })

  it('a connection lost while waiting is restored, not failed', async () => {
    call.enter()
    await settle()
    last().events.waitingForHost()
    last().events.lost()
    expect(call.phase.value).toBe('reconnecting')
    await wait(0)
    expect(enterMeeting).toHaveBeenCalledTimes(2)
  })
})

describe("a reservation refused with '409'", () => {
  async function refused(): Promise<void> {
    call.enter()
    await settle()
    last().events.refused('409')
    await settle()
  }

  it.each([
    ['meeting_closed', 'ended'],
    ['meeting_too_early', 'tooEarly'],
    ['meeting_full', 'full'],
  ])('the server, asked once, says %s: %s', async (code, phase) => {
    enterMeeting
      .mockResolvedValueOnce(ENTRY)
      .mockRejectedValueOnce(refusal(code, { opens_at: '2026-12-23T11:00:00Z' }))
    await refused()
    expect(call.phase.value).toBe(phase)
    expect(last().leave).toHaveBeenCalled()
  })

  it('the server still gives an entry: knocks every five seconds and asks it no more', async () => {
    await refused()
    expect(enterMeeting).toHaveBeenCalledTimes(2)
    await wait(5_000)
    expect(last().join).toHaveBeenCalledTimes(1)
    last().events.refused('409')
    await wait(5_000)
    expect(last().join).toHaveBeenCalledTimes(2)
    expect(enterMeeting).toHaveBeenCalledTimes(2)
    last().events.joined()
    expect(call.phase.value).toBe('inCall')
  })

  it('gives up ninety seconds after the first refusal, not before', async () => {
    await refused()
    let knocks = 0
    while (call.phase.value === 'connecting' && knocks < 40) {
      await wait(5_000)
      knocks += 1
      last().events.refused('409')
    }
    expect(call.phase.value).toBe('failed')
    expect(knocks).toBe(90 / 5)
  })

  it('an unreachable server says nothing about the meeting: the knocking goes on', async () => {
    enterMeeting
      .mockResolvedValueOnce(ENTRY)
      .mockRejectedValueOnce(refusal('rate_limited', {}, 429))
    await refused()
    expect(call.phase.value).toBe('connecting')
    await wait(5_000)
    expect(last().join).toHaveBeenCalledTimes(1)
  })

  it('any other code is a failure', async () => {
    call.enter()
    await settle()
    last().events.refused('500')
    expect(call.phase.value).toBe('failed')
  })
})

describe('reconnecting', () => {
  it('comes back with a new entry; the faces stay, without dead media', async () => {
    await entered()
    last().events.people([person('h', { isHost: true })])
    last().events.lost()
    expect(call.phase.value).toBe('reconnecting')
    expect(sessions[0]?.leave).toHaveBeenCalled()
    expect(call.people.value).toMatchObject([{ id: 'h', audio: null, video: null }])
    await settle()
    expect(sessions).toHaveLength(2)
    last().events.joined()
    expect(call.phase.value).toBe('inCall')
  })

  it('spends no more than six entries a minute, then tries every half a minute for ten', async () => {
    await entered()
    enterMeeting.mockImplementation(() => Promise.reject(new Error('network')))
    last().events.lost()
    await wait(60_000)
    expect(call.phase.value).toBe('reconnecting')
    expect(enterMeeting).toHaveBeenCalledTimes(6)
    await wait(30_000)
    expect(enterMeeting).toHaveBeenCalledTimes(7)
    await wait(510_000)
    expect(call.phase.value).toBe('reconnecting')
    await wait(30_000)
    expect(call.phase.value).toBe('failed')
  })

  it('lost at the door, before the call: gives up after the first attempts', async () => {
    call.enter()
    await settle()
    last().events.waitingForHost()
    enterMeeting.mockImplementation(() => Promise.reject(new Error('network')))
    last().events.lost()
    await wait(60_000)
    expect(call.phase.value).toBe('failed')
    expect(call.lostLong.value).toBe(false)
  })

  it('429 on the way back: waits as long as the server says', async () => {
    await entered()
    const limited = refusal('rate_limited', {}, 429)
    limited.retryAfterSeconds = 40
    enterMeeting.mockRejectedValueOnce(limited)
    last().events.lost()
    await settle()
    expect(enterMeeting).toHaveBeenCalledTimes(2)
    await wait(39_000)
    expect(enterMeeting).toHaveBeenCalledTimes(2)
    await wait(1_000)
    expect(enterMeeting).toHaveBeenCalledTimes(3)
    expect(call.phase.value).toBe('reconnecting')
  })

  it('the meeting closed meanwhile: over, not a failure', async () => {
    await entered()
    enterMeeting.mockImplementation(() => Promise.reject(refusal('meeting_closed')))
    last().events.lost()
    await settle()
    expect(call.phase.value).toBe('ended')
  })

  it('a call that held starts the count of attempts anew', async () => {
    await entered()
    for (let n = 0; n < RECONNECT_DELAYS_MS.length + 2; n += 1) {
      await wait(STABLE_CALL_MS)
      last().events.lost()
      await settle()
      expect(call.phase.value).toBe('reconnecting')
      last().events.joined()
    }
    expect(call.phase.value).toBe('inCall')
  })

  it('without a network waits for it instead of spending attempts', async () => {
    await entered()
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    last().events.lost()
    await wait(120_000)
    expect(call.phase.value).toBe('reconnecting')
    expect(enterMeeting).toHaveBeenCalledTimes(1)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(enterMeeting).toHaveBeenCalledTimes(2)
  })

  it('an event of the old session changes nothing', async () => {
    await entered()
    const old = last()
    old.events.lost()
    await settle()
    last().events.joined()
    old.events.ended()
    old.events.lost()
    expect(call.phase.value).toBe('inCall')
  })
})

describe('the end', () => {
  it('ended and removed stop the call for good', async () => {
    await entered()
    last().events.ended()
    expect(call.phase.value).toBe('ended')
    call.enter()
    await settle()
    last().events.removed()
    expect(call.phase.value).toBe('removed')
    await wait(120_000)
    expect(enterMeeting).toHaveBeenCalledTimes(2)
  })

  it('ending for everybody succeeds when the meeting is really over', async () => {
    await entered()
    const ended = call.endForAll()
    expect(last().endForAll).toHaveBeenCalled()
    last().events.ended()
    await expect(ended).resolves.toBe(true)
    expect(call.phase.value).toBe('ended')
  })

  it('an unanswered end is reported and the call goes on', async () => {
    await entered()
    const ended = call.endForAll()
    await wait(10_000)
    await expect(ended).resolves.toBe(false)
    expect(call.phase.value).toBe('inCall')
  })

  it('leaves with its scope', async () => {
    await entered()
    const session = last()
    scope.stop()
    expect(session.leave).toHaveBeenCalled()
    expect(call.phase.value).toBe('idle')
  })
})

describe('who speaks', () => {
  it('holds through a pause between words, then falls silent', async () => {
    await entered()
    last().events.level('a', 0.4)
    last().events.level('b', 0.01)
    last().events.level(null, 0.4)
    expect([...call.speaking.value]).toEqual(['a', ''])
    expect(call.selfSpeaking.value).toBe(true)
    await wait(SPEECH_HOLD_MS - 1)
    expect(call.speaking.value.has('a')).toBe(true)
    await wait(1)
    expect(call.speaking.value.size).toBe(0)
    expect(call.selfSpeaking.value).toBe(false)
  })

  it('the main place is not taken from someone who has only paused', async () => {
    await entered()
    last().events.level('a', 0.4)
    await wait(MAIN_HOLD_MS - 100)
    last().events.level('b', 0.4)
    expect(call.mainSpeaker.value).toBe('a')
    await wait(200)
    last().events.level('b', 0.4)
    expect(call.mainSpeaker.value).toBe('b')
    last().events.people([person('a')])
    expect(call.mainSpeaker.value).toBeNull()
  })
})

it('the wanted picture survives a reconnection', async () => {
  const picture = { limit: 16, height: 180, main: null }
  call.setPicture(picture)
  await entered()
  expect(last().setPicture).toHaveBeenCalledWith(picture)
  last().events.lost()
  await settle()
  expect(sessions).toHaveLength(2)
  expect(last().setPicture).toHaveBeenCalledWith(picture)
})

it('a camera opened while the session was being made is brought in after it', async () => {
  scope.stop()
  scope = effectScope()
  let tracks = ['mic' as never]
  scope.run(() => {
    call = useMeetCall({
      practiceId: 'p1',
      generation: 1,
      isHost: false,
      name: () => 'Vera',
      tracks: () => tracks,
    })
  })
  const make = joinMeet.getMockImplementation()
  joinMeet.mockImplementationOnce((...args) => {
    tracks = ['mic' as never, 'camera' as never]
    return make?.(...args) as never
  })
  call.enter()
  await settle()
  expect(last().swapTrack).toHaveBeenCalledWith(null, 'camera')
  expect(last().swapTrack).toHaveBeenCalledTimes(1)
})

it('calls cannot be made here: said so without spending an entry', () => {
  call.giveUp('unsupported')
  expect(call.phase.value).toBe('unsupported')
  expect(enterMeeting).not.toHaveBeenCalled()
})

describe('music in the track of the voice (FE-547)', () => {
  it('over a microphone that is off is not speech', async () => {
    await entered()
    last().events.people([person('h', { micOn: false }), person('a')])
    last().events.level('h', 0.5)
    last().events.level('a', 0.5)
    expect([...call.speaking.value]).toEqual(['a'])
  })

  it('with the microphone on too: a silent host does not look speaking', async () => {
    await entered()
    last().events.people([person('h', { mixed: true })])
    last().events.level('h', 0.3)
    expect(call.speaking.value.size).toBe(0)
    // The music is over: loud means the voice again.
    last().events.people([person('h')])
    last().events.level('h', 0.3)
    expect([...call.speaking.value]).toEqual(['h'])
  })

  it('the music heard before the word of it: taken back at once', async () => {
    await entered()
    last().events.people([person('h'), person('a')])
    last().events.level('h', 0.3)
    last().events.level('a', 0.3)
    last().events.people([person('h', { mixed: true }), person('a')])
    expect([...call.speaking.value]).toEqual(['a'])
  })

  // The library measures the tracks it opened itself: of a mix no level comes.
  it('this person speaks by their microphone, without a word from the conference', async () => {
    await entered()
    ownLevel.value = 0.01
    await settle()
    expect(call.selfSpeaking.value).toBe(false)
    ownLevel.value = 0.5
    await settle()
    expect(call.selfSpeaking.value).toBe(true)
    ownLevel.value = 0
    await wait(SPEECH_HOLD_MS)
    expect(call.selfSpeaking.value).toBe(false)
  })

  it('nor does this person speak to a call that is broken', async () => {
    await entered()
    enterMeeting.mockReturnValue(new Promise(() => undefined))
    last().events.lost()
    ownLevel.value = 0.5
    await settle()
    expect(call.phase.value).toBe('reconnecting')
    expect(call.selfSpeaking.value).toBe(false)
  })

  it('what the sound carries is told again after a reconnection', async () => {
    await entered()
    call.setVoice('mixed')
    expect(last().setVoice).toHaveBeenCalledWith('mixed')
    last().events.lost()
    await wait(0)
    expect(sessions).toHaveLength(2)
    expect(last().setVoice).toHaveBeenCalledWith('mixed')
  })
})

describe('too early', () => {
  async function early(opensAt: string): Promise<void> {
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'))
    enterMeeting.mockRejectedValueOnce(refusal('meeting_too_early', { opens_at: opensAt }))
    call.enter()
    await settle()
    expect(call.phase.value).toBe('tooEarly')
  }

  it('when the door opens: back to the check, and no entry without a press', async () => {
    await early('2026-12-23T10:10:00Z')
    await wait(9 * 60_000)
    expect(call.phase.value).toBe('tooEarly')
    await wait(60_000)
    expect(call.phase.value).toBe('idle')
    await wait(10 * 60_000)
    expect(enterMeeting).toHaveBeenCalledTimes(1)
  })

  it('a clock that runs ahead: time to read, then the check, never a loop of entries', async () => {
    await early('2026-12-23T09:58:00Z')
    await wait(9_000)
    expect(call.phase.value).toBe('tooEarly')
    await wait(1_000)
    expect(call.phase.value).toBe('idle')
    await wait(60_000)
    expect(enterMeeting).toHaveBeenCalledTimes(1)
  })
})

it.each([
  ['replaced', 'replaced'],
  ['closed', 'unavailable'],
] as const)('%s: the call stops as %s and does not come back by itself', async (event, phase) => {
  call.enter()
  await settle()
  last().events[event]()
  expect(call.phase.value).toBe(phase)
  await wait(120_000)
  expect(enterMeeting).toHaveBeenCalledTimes(1)
})

describe('a call that has been gone for long (FE-505)', () => {
  it('is said after thirty seconds, not before, through every attempt', async () => {
    await entered()
    enterMeeting.mockImplementation(() => Promise.reject(new Error('network')))
    last().events.lost()
    await wait(29_999)
    expect(call.lostLong.value).toBe(false)
    await wait(1)
    expect(call.lostLong.value).toBe(true)
    expect(call.phase.value).toBe('reconnecting')
  })

  it('back in time: the count starts anew with the next loss', async () => {
    await entered()
    last().events.lost()
    await wait(25_000)
    last().events.joined()
    await wait(10_000)
    expect(call.lostLong.value).toBe(false)
    last().events.lost()
    await wait(29_999)
    expect(call.lostLong.value).toBe(false)
    await wait(1)
    expect(call.lostLong.value).toBe(true)
    last().events.joined()
    expect(call.lostLong.value).toBe(false)
  })

  it('a stall that ends in a loss is one trouble; a stall that passed is none', async () => {
    await entered()
    last().events.stalled(true)
    await wait(20_000)
    last().events.lost()
    await wait(10_000)
    expect(call.lostLong.value).toBe(true)
    last().events.joined()
    last().events.stalled(true)
    await wait(20_000)
    last().events.stalled(false)
    await wait(30_000)
    expect(call.lostLong.value).toBe(false)
  })

  it('a stall that became a loss and is over leaves no count behind', async () => {
    await entered()
    last().events.stalled(true)
    await wait(1_000)
    last().events.lost()
    await wait(5_000)
    last().events.joined()
    await wait(60_000)
    expect(call.lostLong.value).toBe(false)
  })

  it('left by a press: nothing is said afterwards', async () => {
    await entered()
    last().events.lost()
    call.leave()
    await wait(60_000)
    expect(call.lostLong.value).toBe(false)
  })
})

describe('the session went on in another meeting (FE-505, BE-422)', () => {
  const moved = { kind: 'personal', meeting_fallback: true, meeting_generation: 2 }
  const host = person('h', { isHost: true })

  it('the meeting closed: moved, not the end of the session', async () => {
    await entered()
    resolveEntry.mockResolvedValue(moved)
    last().events.ended()
    await settle()
    expect(call.phase.value).toBe('moved')
  })

  it('the meeting is really over: one question and no more', async () => {
    await entered()
    last().events.people([host])
    await settle()
    resolveEntry.mockClear()
    last().events.ended()
    await wait(50_000)
    expect(call.phase.value).toBe('ended')
    expect(resolveEntry).toHaveBeenCalledTimes(1)
  })

  it('the entry changed under a reconnection: moved', async () => {
    await entered()
    enterMeeting.mockImplementation(() => Promise.reject(refusal('entry_not_joinable')))
    last().events.lost()
    await settle()
    expect(call.phase.value).toBe('changed')
    resolveEntry.mockResolvedValue(moved)
    last().events.lost()
    call.enter()
    await settle()
    expect(call.phase.value).toBe('moved')
  })

  it('the same meeting, however it began: not moved', async () => {
    await entered()
    resolveEntry.mockResolvedValue({ ...moved, meeting_generation: 1 })
    last().events.ended()
    await settle()
    expect(call.phase.value).toBe('ended')
  })

  it("another connector's entry: no session is opened with it, and the move is heard", async () => {
    enterMeeting.mockResolvedValue({ connector: 'other', data: { token: 'secret' } })
    resolveEntry.mockResolvedValue(moved)
    call.enter()
    await settle()
    expect(joinMeet).not.toHaveBeenCalled()
    expect(call.phase.value).toBe('moved')
  })

  it('the host left the call: asked until the answer changes', async () => {
    await entered()
    last().events.people([host])
    await settle()
    resolveEntry.mockClear()
    await wait(30_000)
    expect(resolveEntry).not.toHaveBeenCalled()
    last().events.people([])
    await settle()
    expect(resolveEntry).toHaveBeenCalledTimes(1)
    expect(call.phase.value).toBe('inCall')
    resolveEntry.mockResolvedValue(moved)
    await wait(10_000)
    expect(call.phase.value).toBe('moved')
    expect(last().leave).toHaveBeenCalled()
    await wait(30_000)
    expect(resolveEntry).toHaveBeenCalledTimes(2)
  })

  it('an unanswered question is asked again, but not for ever', async () => {
    enterMeeting.mockImplementation(() => Promise.reject(refusal('meeting_unavailable', {}, 503)))
    resolveEntry.mockImplementation(() => Promise.reject(new Error('network')))
    call.enter()
    await settle()
    expect(call.phase.value).toBe('unavailable')
    await wait(10_000)
    expect(resolveEntry).toHaveBeenCalledTimes(2)
    await wait(1_800_000)
    const asked = resolveEntry.mock.calls.length
    await wait(1_800_000)
    expect(resolveEntry).toHaveBeenCalledTimes(asked)
  })

  it('an answer that comes after the person left changes nothing', async () => {
    await entered()
    let answer: (entry: unknown) => void = () => undefined
    resolveEntry.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    last().events.ended()
    await settle()
    call.leave()
    await settle()
    answer(moved)
    await settle()
    expect(call.phase.value).toBe('idle')
  })

  it('the screen is gone: nothing is asked behind it', async () => {
    call.enter()
    await settle()
    last().events.waitingForHost()
    await settle()
    const asked = resolveEntry.mock.calls.length
    expect(asked).toBeGreaterThan(0)
    scope.stop()
    await wait(30_000)
    expect(resolveEntry).toHaveBeenCalledTimes(asked)
  })

  it('the host in his own call has nobody to miss', async () => {
    scope.stop()
    scope = effectScope()
    scope.run(() => {
      call = useMeetCall({
        practiceId: 'p1',
        generation: 1,
        isHost: true,
        name: () => 'M',
        tracks: () => [],
      })
    })
    await entered()
    last().events.people([person('a')])
    await wait(30_000)
    expect(resolveEntry).not.toHaveBeenCalled()
  })
})
