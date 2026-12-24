// The move of a practice to the next service (FE-505, BE-422): the question, the request
// and its refusals, through the dialog every screen draws over them. The words
// live in the brand packages, so their keys stand in for them here.

import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError } from '@/api/client'
import type { EntryResolveResponse } from '@/api/types'
import MoveMeetingDialog from '@/components/shared/MoveMeetingDialog.vue'
import { useMoveMeeting, type MeetingMove } from '@/composables/useMoveMeeting'
import { createTestI18n } from '@/locales/testing'
import { useCallOutageStore } from '@/stores/callOutage'

const moveMeeting = vi.fn<(id: string, generation: number) => Promise<EntryResolveResponse>>()
vi.mock('@/api/practices', () => ({
  moveMeeting: (id: string, generation: number) => moveMeeting(id, generation),
}))

const listsChanged = vi.fn()
vi.mock('@/composables/queries/master', () => ({
  myPracticesChanged: () => {
    listsChanged()
    return Promise.resolve()
  },
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ error: toastError }) }))

const WORDS = 'user.screens.practiceMove'
const ENTRY: EntryResolveResponse = {
  kind: 'host',
  connector: 'next',
  meeting_fallback: true,
  meeting_generation: 2,
}
const FROM = { practiceId: 'p1', generation: 1 }

const onMoved = vi.fn()
const onRefused = vi.fn()
let app: App | null = null
let move: MeetingMove

function mount(): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  const Screen = defineComponent({
    setup() {
      move = useMoveMeeting(onMoved, onRefused)
      return () => h(MoveMeetingDialog, { move })
    },
  })
  app = createApp(Screen).use(createTestI18n()).use(pinia).use(PiniaColada)
  app.mount(document.body.appendChild(document.createElement('div')))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

const dialogText = (): string => document.body.textContent ?? ''
const button = (label: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)

function refusal(status: number, code: string): ApiResponseError {
  return new ApiResponseError(status, 'server words', code)
}

beforeEach(() => {
  vi.clearAllMocks()
  moveMeeting.mockReset()
  mount()
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('useMoveMeeting', () => {
  it('asks first; the confirmed move hands over the way in and forgets the outage', async () => {
    const outage = useCallOutageStore()
    outage.remember('p1')
    moveMeeting.mockResolvedValue(ENTRY)
    move.ask(FROM, 'choice')
    await settle()
    expect(dialogText()).toContain(`${WORDS}.askText`)
    expect(moveMeeting).not.toHaveBeenCalled()

    button(`${WORDS}.action`)?.click()
    await settle()

    expect(moveMeeting).toHaveBeenCalledExactlyOnceWith('p1', 1)
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(ENTRY, 'p1')
    expect(listsChanged).toHaveBeenCalledOnce()
    expect(outage.isDown('p1')).toBe(false)
    expect(move.reason.value).toBeNull()
  })

  it('a lost call is asked about in its own words, and may be waited for', async () => {
    move.ask(FROM, 'lost')
    await settle()
    expect(dialogText()).toContain(`${WORDS}.lostTitle`)

    button(`${WORDS}.wait`)?.click()
    await settle()

    expect(move.reason.value).toBeNull()
    expect(moveMeeting).not.toHaveBeenCalled()
  })

  it.each([
    ['service_busy', 409, 'busy'],
    ['move_in_progress', 409, 'inProgress'],
    ['service_unreachable', 503, 'failed'],
  ])('%s: said in the same dialog, and the retry goes through', async (code, status, word) => {
    moveMeeting.mockRejectedValueOnce(refusal(status, code)).mockResolvedValueOnce(ENTRY)
    move.ask(FROM, 'choice')
    await move.confirm()
    await settle()
    expect(dialogText()).toContain(`${WORDS}.${word}`)
    expect(toastError).not.toHaveBeenCalled()

    button('Повторить')?.click()
    await settle()

    expect(onMoved).toHaveBeenCalledOnce()
    expect(move.problem.value).toBeNull()
  })

  it('no answer at all is a failure that can be tried again', async () => {
    moveMeeting.mockRejectedValue(new Error('offline'))
    move.ask(FROM, 'choice')
    await move.confirm()

    expect(move.problem.value).toBe(`${WORDS}.failed`)
    expect(move.reason.value).toBe('choice')
  })

  it.each([
    ['practice_over', 409],
    ['practice_cancelled', 409],
    ['no_next_service', 409],
    ['no_meeting', 409],
    ['not_found', 404],
    ['forbidden', 403],
  ])('%s: nothing to try again -- closed, said, and the screen refreshed', async (code, status) => {
    moveMeeting.mockRejectedValue(refusal(status, code))
    move.ask(FROM, 'choice')
    await move.confirm()

    expect(move.reason.value).toBeNull()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(`${WORDS}.refused`)
    expect(listsChanged).toHaveBeenCalledOnce()
    expect(onRefused).toHaveBeenCalledOnce()
    expect(onMoved).not.toHaveBeenCalled()
  })

  it('a request on its way: no second one, no way to close or to ask about another', async () => {
    let answer!: (entry: EntryResolveResponse) => void
    moveMeeting.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    move.ask(FROM, 'choice')
    const first = move.confirm()
    void move.confirm()
    move.cancel()
    move.ask({ practiceId: 'p2', generation: 1 }, 'lost')

    expect(moveMeeting).toHaveBeenCalledOnce()
    expect(move.moving.value).toBe(true)
    expect(move.reason.value).toBe('choice')

    answer(ENTRY)
    await first
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(ENTRY, 'p1')
    expect(move.moving.value).toBe(false)
  })

  it.each([
    ['service_unreachable', 503],
    ['practice_over', 409],
  ])(
    'cancelled while the request is on its way, and refused (%s): silence',
    async (code, status) => {
      let refuse!: (e: Error) => void
      moveMeeting.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)))
      move.ask(FROM, 'lost')
      const sent = move.confirm()
      move.cancel()
      refuse(refusal(status, code))
      await sent
      expect(move.reason.value).toBeNull()
      expect(move.problem.value).toBeNull()
      expect(toastError).not.toHaveBeenCalled()

      // The next question answers for itself again.
      moveMeeting.mockRejectedValueOnce(refusal(409, 'service_busy'))
      move.ask(FROM, 'choice')
      await move.confirm()
      expect(move.problem.value).toBe(`${WORDS}.busy`)
    },
  )

  it('confirming what is not asked sends nothing', async () => {
    await move.confirm()
    expect(moveMeeting).not.toHaveBeenCalled()
  })

  it.each(['moved', 'refused'])(
    'the screen is gone before the answer (%s): silence',
    async (how) => {
      let settleRequest!: () => void
      moveMeeting.mockReturnValue(
        new Promise((resolve, reject) => {
          settleRequest = () =>
            how === 'moved' ? resolve(ENTRY) : reject(refusal(409, 'practice_over'))
        }),
      )
      move.ask(FROM, 'choice')
      const sent = move.confirm()
      app?.unmount()
      app = null
      settleRequest()
      await sent

      expect(onMoved).not.toHaveBeenCalled()
      expect(onRefused).not.toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
    },
  )
})
