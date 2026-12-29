// =============================================================================
// VELO Frontend -- the life of a meet call (FE-197)
// =============================================================================
//
// The one place that decides what happens next: enter, wait for the host, ask
// the server again, reconnect, stop. platform/meet-call.ts reports facts about
// one session; this machine opens the next one. The screen only draws `phase`.
//
// The rules come from the MEET API contract (v1.5):
//   - every entry and every reconnection takes a NEW entry of the server;
//   - at most six entries a minute (429), so reconnections are few and spread;
//   - no host yet: the same conference is asked again every five seconds;
//   - a refused reservation with '409' is explained by the server, asked ONCE:
//     closed, too early, full -- or, when it still gives an entry, the meeting
//     is being created right now: ask the conference again every five seconds,
//     for ninety seconds since the first refusal.
//
// Whoever was already inside (or at the door, waiting) is reconnected without
// a press; a first entry that failed says so and offers the button. A call cut
// off in the middle is tried again for ten minutes, ever more rarely.
//
// THE SESSION MAY GO ON IN ANOTHER MEETING (FE-505, BE-422): its master moves it
// when the call does not work. meet closes the room the same way in both cases,
// so velo is asked (GET .../entry) whenever this call may have been left behind: it
// ended or broke, or its host is not in it.
// =============================================================================

import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { enterMeeting, resolveEntry } from '@/api/practices'
import { ApiResponseError } from '@/api/client'
import { offWindowEvent, onWindowEvent } from '@/platform/dom'
import { host } from '@/platform/host'
import {
  joinMeet,
  type MeetEntry,
  type MeetPerson,
  type MeetPicture,
  type MeetSession,
  type MeetVoice,
  type MeetSessionEvents,
} from '@/platform/meet-call'
import { MeetUnavailableError } from '@/platform/meet-lib'
import type { MeetLocalTrack } from '@/platform/meet-media'

/** Where the call is. The last eleven are ends: only a press goes on from them. */
export type MeetPhase =
  | 'idle'
  | 'connecting'
  | 'waitingForHost'
  | 'inCall'
  | 'reconnecting'
  | 'tooEarly'
  | 'ended'
  | 'moved'
  | 'full'
  | 'busy'
  | 'changed'
  | 'removed'
  | 'replaced'
  | 'unavailable'
  | 'unsupported'
  | 'failed'

/** Ask the conference again: the host may have come, the meeting may be ready. */
export const REJOIN_EVERY_MS = 5_000
/** How long "the meeting is being created" may last since the first refusal. */
export const CREATING_LIMIT_MS = 90_000
/** No word from the conference for this long: the session is dead. */
export const ANSWER_LIMIT_MS = 30_000
/** Pauses before each reconnection. Five of them and the first entry are six in a minute. */
export const RECONNECT_DELAYS_MS = [0, 2_000, 5_000, 10_000, 15_000] as const
/** A call that held this long starts the count of reconnections anew. */
export const STABLE_CALL_MS = 20_000
/** The call is gone this long: the host is offered the move, the others are told of it. */
const LOST_LONG_MS = 30_000
/** After RECONNECT_DELAYS_MS a call cut off in the middle is still tried, this often. */
const RECONNECT_EVERY_MS = 30_000
/** And for this long since it broke. */
const RECONNECT_LIMIT_MS = 10 * 60_000
/** How often velo is asked whether the session went on in another meeting. */
const MOVED_EVERY_MS = 10_000
/** A screen left open is not waiting for the answer any more. */
const MOVED_LIMIT_MS = 30 * 60_000
/** The wait after 429 when the server names none. */
const LIMIT_WAIT_MS = 30_000
/** "Too early" stays on screen at least this long. */
const EARLY_READ_MS = 10_000
/** "End for everybody" went unanswered for this long: it did not happen. */
const END_LIMIT_MS = 10_000

/** Louder than this is speech, not the room. */
export const SPEECH_LEVEL = 0.06
/** A pause between words: the person still counts as speaking. */
export const SPEECH_HOLD_MS = 800
/** The main place changes hands only after its owner has been silent this long. */
export const MAIN_HOLD_MS = 2_000

/** The call as the screen sees it. */
export interface MeetCall {
  phase: Readonly<Ref<MeetPhase>>
  people: Readonly<Ref<MeetPerson[]>>
  /** The picture and sound stalled; they usually come back on their own. */
  stalled: Readonly<Ref<boolean>>
  /** The call broke LOST_LONG_MS ago and has not come back since. */
  lostLong: Readonly<Ref<boolean>>
  /** Who speaks right now. */
  speaking: Readonly<Ref<ReadonlySet<string>>>
  selfSpeaking: ComputedRef<boolean>
  /** Who spoke last, for the main place; null until somebody does. */
  mainSpeaker: Readonly<Ref<string | null>>
  /** When the door opens (`tooEarly`). */
  opensAt: Readonly<Ref<string | null>>
  /** Whether this person was in the call at all (what comes after it depends on it). */
  wasInCall: Readonly<Ref<boolean>>
  enter: () => void
  leave: () => void
  /** Calls cannot be made here: say so without asking the server for an entry. */
  giveUp: (at: 'unsupported' | 'failed') => void
  canEndForAll: () => boolean
  /** End the meeting for everybody. False: it did not happen, the call goes on. */
  endForAll: () => Promise<boolean>
  swapTrack: (old: MeetLocalTrack | null, next: MeetLocalTrack | null) => Promise<void>
  setPicture: (picture: MeetPicture) => void
  /** What this person's sound carries, for the others to know (FE-547). */
  setVoice: (voice: MeetVoice) => void
}

const SELF = ''

/**
 * One person's call in one practice. Leaves it with the calling scope.
 */
export function useMeetCall(options: {
  practiceId: string
  /** The meeting this call is of: a greater one -- the practice was moved. */
  generation: number
  /** The practice's own master: nobody to wait for in the call but himself. */
  isHost: boolean
  /** How the others see this person. */
  name: () => string
  /** The open camera and microphone, read at every entry. */
  tracks: () => MeetLocalTrack[]
  /** How loud the microphone is while another track stands for it in the call:
   *  the library measures only what it opened itself, and says nothing of a
   *  mix. Null = as the conference hears it. Followed, so it must be reactive. */
  ownLevel?: () => number | null
}): MeetCall {
  const phase = ref<MeetPhase>('idle')
  const people = shallowRef<MeetPerson[]>([])
  const stalled = ref(false)
  const lostLong = ref(false)
  const opensAt = ref<string | null>(null)
  const wasInCall = ref(false)
  const speaking = shallowRef<ReadonlySet<string>>(new Set())
  const mainSpeaker = ref<string | null>(null)

  /** Grows with every new attempt and every stop; an answer to an older one is dropped. */
  let run = 0
  let session: MeetSession | null = null
  let picture: MeetPicture | null = null
  let voice: MeetVoice = 'on'
  /** The person got as far as the door: from here on a loss is repaired without a press. */
  let admitted = false
  let attempts = 0
  let joinedAt = 0
  let firstRefusalAt: number | null = null
  let settleEnd: ((ended: boolean) => void) | null = null

  // -- Timers: one for the next step, one for an answer that does not come --
  let nextStep: ReturnType<typeof setTimeout> | null = null
  let answer: ReturnType<typeof setTimeout> | null = null

  function stopTimer(timer: ReturnType<typeof setTimeout> | null): null {
    if (timer !== null) clearTimeout(timer)
    return null
  }

  function after(ms: number, step: () => void): void {
    stopTimer(nextStep)
    nextStep = setTimeout(step, ms)
  }

  function expectAnswer(): void {
    stopTimer(answer)
    const mine = run
    answer = setTimeout(() => {
      if (mine === run) onLost()
    }, ANSWER_LIMIT_MS)
  }

  // -- How long the call has been broken --
  let brokenAt: number | null = null
  let longTimer: ReturnType<typeof setTimeout> | null = null

  /** The call stalled or was lost in the middle; a second word about it changes nothing. */
  function broken(): void {
    if (brokenAt !== null || !wasInCall.value) return
    brokenAt = Date.now()
    longTimer = setTimeout(() => {
      lostLong.value = true
    }, LOST_LONG_MS)
  }

  /** The call is back, or nobody is trying to bring it back any more. */
  function settled(): void {
    brokenAt = null
    longTimer = stopTimer(longTimer)
    lostLong.value = false
  }

  /** Drop the current session and everything planned for it. */
  function drop(): void {
    run += 1
    nextStep = stopTimer(nextStep)
    answer = stopTimer(answer)
    firstRefusalAt = null
    offWindowEvent('online', reconnectNow)
    void session?.leave()
    session = null
    stalled.value = false
    settleEnd?.(false)
    settleEnd = null
  }

  /** The end of the road until a press. */
  function stop(at: MeetPhase): void {
    drop()
    settled()
    people.value = []
    quiet()
    phase.value = at
  }

  // -- Who speaks --

  const lastLoud = new Map<string, number>()
  let speechTimer: ReturnType<typeof setTimeout> | null = null

  function quiet(): void {
    speechTimer = stopTimer(speechTimer)
    lastLoud.clear()
    speaking.value = new Set()
    mainSpeaker.value = null
  }

  /** Publish who is loud, and look again when the first of them may fall silent. */
  function publishSpeech(): void {
    speechTimer = stopTimer(speechTimer)
    const now = Date.now()
    const loud = [...lastLoud].filter(([, at]) => now - at < SPEECH_HOLD_MS)
    const same = loud.length === speaking.value.size && loud.every(([id]) => speaking.value.has(id))
    if (!same) speaking.value = new Set(loud.map(([id]) => id))
    if (loud.length > 0) {
      const first = Math.min(...loud.map(([, at]) => at))
      speechTimer = setTimeout(publishSpeech, first + SPEECH_HOLD_MS - now)
    }
  }

  /** Music is not speech, whether the microphone under it is on or off. */
  const loudWithoutSpeech = (p: MeetPerson): boolean => p.mixed || !p.micOn

  function hear(id: string | null, level: number): void {
    if (level < SPEECH_LEVEL) return
    if (people.value.some((p) => p.id === id && loudWithoutSpeech(p))) return
    const now = Date.now()
    if (id !== null && id !== mainSpeaker.value) {
      const held = lastLoud.get(mainSpeaker.value ?? SELF) ?? 0
      if (mainSpeaker.value === null || now - held > MAIN_HOLD_MS) mainSpeaker.value = id
    }
    lastLoud.set(id ?? SELF, now)
    publishSpeech()
  }

  watch(
    () => options.ownLevel?.() ?? null,
    (level) => {
      if (level !== null && phase.value === 'inCall') hear(null, level)
    },
  )

  // -- The session --

  function askAgain(): void {
    after(REJOIN_EVERY_MS, () => {
      expectAnswer()
      session?.join()
    })
  }

  function onLost(): void {
    if (!admitted) {
      stop('failed')
      return
    }
    if (joinedAt > 0 && Date.now() - joinedAt >= STABLE_CALL_MS) attempts = 0
    joinedAt = 0
    broken()
    drop()
    quiet()
    // Faces stay where they were, without the dead picture and sound.
    people.value = people.value.map((p) => ({ ...p, audio: null, video: null }))
    phase.value = 'reconnecting'
    if (host.navigator.onLine === false) {
      // No network at all: attempts would only be spent.
      onWindowEvent('online', reconnectNow)
      return
    }
    reconnectAfter(0)
  }

  function reconnectNow(): void {
    offWindowEvent('online', reconnectNow)
    if (phase.value === 'reconnecting') reconnectAfter(0)
  }

  function reconnectAfter(atLeastMs: number): void {
    const worthIt = brokenAt !== null && Date.now() - brokenAt < RECONNECT_LIMIT_MS
    const delay = RECONNECT_DELAYS_MS[attempts] ?? (worthIt ? RECONNECT_EVERY_MS : undefined)
    if (delay === undefined) {
      stop('failed')
      return
    }
    attempts += 1
    after(Math.max(delay, atLeastMs), () => void connect())
  }

  /**
   * One entry of the server into this practice. Another connector's is not for
   * this screen: the practice was moved, which askMoved() is about to hear.
   */
  async function askEntry(): Promise<MeetEntry> {
    const entry = await enterMeeting(options.practiceId)
    if (entry.connector !== 'meet') {
      throw new ApiResponseError(409, 'the practice was moved', 'entry_not_joinable')
    }
    return entry.data as unknown as MeetEntry
  }

  /**
   * What the server's refusal means. Null: it says nothing about the meeting
   * (the network, a limit, a server restarting) and trying again makes sense.
   */
  function verdictOf(error: unknown): MeetPhase | null {
    if (!(error instanceof ApiResponseError)) return null
    switch (error.code) {
      case 'meeting_closed':
        return 'ended'
      case 'meeting_too_early':
        opensAt.value = typeof error.extra.opens_at === 'string' ? error.extra.opens_at : null
        return 'tooEarly'
      case 'meeting_full':
        return 'full'
      case 'entry_not_joinable':
        return 'changed'
    }
    return error.status === 404 || error.status === 403 ? 'changed' : null
  }

  function onServerRefused(error: unknown): void {
    const verdict = verdictOf(error)
    if (verdict) {
      stop(verdict)
      if (verdict === 'tooEarly') openOnTime()
      return
    }
    const refusal = error instanceof ApiResponseError ? error : null
    if (phase.value === 'reconnecting') {
      const wait =
        refusal?.status === 429 ? (refusal.retryAfterSeconds ?? LIMIT_WAIT_MS / 1000) * 1000 : 0
      reconnectAfter(wait)
      return
    }
    if (refusal?.status === 429) stop('busy')
    else if (refusal?.code === 'meeting_unavailable') stop('unavailable')
    else stop('failed')
  }

  /**
   * Back to the check once the door opens. Not in: whoever left the screen
   * open is not there to agree to being seen and heard.
   */
  function openOnTime(): void {
    const at = opensAt.value ? new Date(opensAt.value).getTime() : NaN
    const wait = at - Date.now()
    // A screen left open for half a day is not waiting any more.
    if (!Number.isFinite(wait) || wait > 12 * 3_600_000) return
    // A clock that runs ahead says "open" at once: leave time to read why not.
    after(Math.max(wait, EARLY_READ_MS), () => stop('idle'))
  }

  /** Refused with '409': the server is asked once what that means. */
  async function onRefused(mine: number, code: string): Promise<void> {
    if (code !== '409') {
      onLost()
      return
    }
    if (firstRefusalAt !== null) {
      if (Date.now() - firstRefusalAt >= CREATING_LIMIT_MS) stop('failed')
      else askAgain()
      return
    }
    firstRefusalAt = Date.now()
    try {
      await askEntry()
    } catch (e) {
      if (mine !== run) return
      if (verdictOf(e)) {
        onServerRefused(e)
        return
      }
    }
    if (mine === run) askAgain()
  }

  function eventsOf(mine: number): MeetSessionEvents {
    /** An event of a session that is no longer ours is dropped. */
    const live =
      <A extends unknown[]>(handler: (...args: A) => void) =>
      (...args: A): void => {
        if (mine === run) handler(...args)
      }
    const answered = (): void => {
      answer = stopTimer(answer)
      nextStep = stopTimer(nextStep)
    }
    return {
      joined: live(() => {
        answered()
        settled()
        firstRefusalAt = null
        admitted = true
        wasInCall.value = true
        joinedAt = Date.now()
        phase.value = 'inCall'
        if (picture) session?.setPicture(picture)
      }),
      waitingForHost: live(() => {
        answered()
        settled()
        firstRefusalAt = null
        admitted = true
        attempts = 0
        people.value = []
        phase.value = 'waitingForHost'
        askAgain()
      }),
      refused: live((code: string) => {
        answered()
        void onRefused(mine, code)
      }),
      ended: live(() => {
        const settle = settleEnd
        settleEnd = null
        stop('ended')
        settle?.(true)
      }),
      full: live(() => stop('full')),
      removed: live(() => stop('removed')),
      replaced: live(() => stop('replaced')),
      closed: live(() => stop('unavailable')),
      lost: live(onLost),
      stalled: live((on: boolean) => {
        stalled.value = on
        if (on) broken()
        else settled()
      }),
      people: live((list: MeetPerson[]) => {
        people.value = list
        if (mainSpeaker.value && !list.some((p) => p.id === mainSpeaker.value)) {
          mainSpeaker.value = null
        }
        // The first sound of the music may come before the word of it.
        for (const p of list) if (loudWithoutSpeech(p)) lastLoud.delete(p.id)
        publishSpeech()
      }),
      level: live(hear),
    }
  }

  async function connect(): Promise<void> {
    run += 1
    const mine = run
    let opened: MeetSession
    let brought: MeetLocalTrack[] = []
    try {
      const entry = await askEntry()
      if (mine !== run) return
      expectAnswer()
      brought = options.tracks()
      opened = await joinMeet(entry, { name: options.name(), tracks: brought }, eventsOf(mine))
    } catch (e) {
      if (mine !== run) return
      if (e instanceof MeetUnavailableError) {
        if (e.reason === 'unsupported') stop('unsupported')
        else onLost()
        return
      }
      onServerRefused(e)
      return
    }
    if (mine !== run) {
      void opened.leave()
      return
    }
    session = opened
    if (voice !== 'on') opened.setVoice(voice)
    // A device opened or given back while the session was being made.
    const now = options.tracks()
    const swaps = [
      ...brought.filter((t) => !now.includes(t)).map((old) => opened.swapTrack(old, null)),
      ...now.filter((t) => !brought.includes(t)).map((next) => opened.swapTrack(null, next)),
    ]
    void Promise.allSettled(swaps)
    if (picture) opened.setPicture(picture)
  }

  // -- Whether the session went on in another meeting --

  let movedTimer: ReturnType<typeof setTimeout> | null = null
  /** Grows with every new question; an answer to an older one is dropped. */
  let question = 0

  const mayHaveMoved = computed((): boolean => {
    switch (phase.value) {
      case 'waitingForHost':
      case 'reconnecting':
      case 'ended':
      case 'changed':
      case 'unavailable':
      case 'failed':
        return true
      case 'inCall':
        // The host leaves first: whoever moved the session is in the new meeting already.
        return !options.isHost && !people.value.some((p) => p.isHost)
      case 'idle':
      case 'connecting':
      case 'tooEarly':
      case 'moved':
      case 'full':
      case 'busy':
      case 'removed':
      case 'replaced':
      case 'unsupported':
        return false
    }
  })

  async function askMoved(since: number): Promise<void> {
    question += 1
    const mine = question
    const entry = await resolveEntry(options.practiceId).catch(() => null)
    if (mine !== question) return
    if (entry && (entry.meeting_generation ?? 0) > options.generation) {
      stop('moved')
      return
    }
    // A meeting that is over will not move; one answer is enough.
    if (entry && (phase.value === 'ended' || phase.value === 'changed')) return
    if (Date.now() - since >= MOVED_LIMIT_MS) return
    movedTimer = setTimeout(() => void askMoved(since), MOVED_EVERY_MS)
  }

  function forgetMoved(): void {
    question += 1
    movedTimer = stopTimer(movedTimer)
  }

  watch([phase, mayHaveMoved], ([, may]) => {
    forgetMoved()
    if (may) void askMoved(Date.now())
  })

  // -- What a person can do --

  function enter(): void {
    drop()
    settled()
    admitted = false
    attempts = 0
    joinedAt = 0
    opensAt.value = null
    phase.value = 'connecting'
    void connect()
  }

  function leave(): void {
    stop('idle')
  }

  function endForAll(): Promise<boolean> {
    if (!session?.canEndForAll()) return Promise.resolve(false)
    session.endForAll()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        settleEnd?.(false)
        settleEnd = null
      }, END_LIMIT_MS)
      settleEnd = (ended) => {
        clearTimeout(timer)
        resolve(ended)
      }
    })
  }

  onScopeDispose(() => {
    leave()
    forgetMoved()
  })

  return {
    phase,
    people,
    stalled,
    lostLong,
    speaking,
    selfSpeaking: computed(() => speaking.value.has(SELF)),
    mainSpeaker,
    opensAt,
    wasInCall,
    enter,
    leave,
    giveUp: stop,
    canEndForAll: () => session?.canEndForAll() ?? false,
    endForAll,
    swapTrack: async (old, next) => {
      await session?.swapTrack(old, next)
    },
    setPicture: (next) => {
      picture = next
      session?.setPicture(next)
    },
    setVoice: (next) => {
      voice = next
      session?.setVoice(next)
    },
  }
}
