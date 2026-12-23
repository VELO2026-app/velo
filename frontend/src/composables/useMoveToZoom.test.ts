// The move of a practice from meet to Zoom (FE-505): the question, the request
// and its refusals, through the dialog every screen draws over them. The words
// live in the brand packages, so their keys stand in for them here.

import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError } from '@/api/client'
import type { EntryResolveResponse } from '@/api/types'
import MoveToZoomDialog from '@/components/shared/MoveToZoomDialog.vue'
import { useMoveToZoom, type MoveToZoom } from '@/composables/useMoveToZoom'
import { createTestI18n } from '@/locales/testing'
import { useMeetOutageStore } from '@/stores/meetOutage'

const moveToZoom = vi.fn<(id: string) => Promise<EntryResolveResponse>>()
vi.mock('@/api/practices', () => ({ moveToZoom: (id: string) => moveToZoom(id) }))

const listsChanged = vi.fn()
vi.mock('@/composables/queries/master', () => ({
  myPracticesChanged: () => {
    listsChanged()
    return Promise.resolve()
  },
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ error: toastError }) }))

const WORDS = 'user.screens.meetCall.move'
const ENTRY: EntryResolveResponse = { kind: 'host', platform: 'zoom', meeting_fallback: true }

const onMoved = vi.fn()
const onRefused = vi.fn()
let app: App | null = null
let move: MoveToZoom

function mount(): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  const Screen = defineComponent({
    setup() {
      move = useMoveToZoom(onMoved, onRefused)
      return () => h(MoveToZoomDialog, { move })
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
  moveToZoom.mockReset()
  mount()
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('useMoveToZoom', () => {
  it('asks first; the confirmed move hands over the way in and forgets the outage', async () => {
    const outage = useMeetOutageStore()
    outage.remember('p1')
    moveToZoom.mockResolvedValue(ENTRY)
    move.ask('p1', 'choice')
    await settle()
    expect(dialogText()).toContain(`${WORDS}.askText`)
    expect(moveToZoom).not.toHaveBeenCalled()

    button(`${WORDS}.action`)?.click()
    await settle()

    expect(moveToZoom).toHaveBeenCalledExactlyOnceWith('p1')
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(ENTRY, 'p1')
    expect(listsChanged).toHaveBeenCalledOnce()
    expect(outage.isDown('p1')).toBe(false)
    expect(move.reason.value).toBeNull()
  })

  it('a lost call is asked about in its own words, and may be waited for', async () => {
    move.ask('p1', 'lost')
    await settle()
    expect(dialogText()).toContain(`${WORDS}.lostTitle`)

    button(`${WORDS}.wait`)?.click()
    await settle()

    expect(move.reason.value).toBeNull()
    expect(moveToZoom).not.toHaveBeenCalled()
  })

  it.each([
    ['zoom_busy', 409, 'zoomBusy'],
    ['move_in_progress', 409, 'inProgress'],
    ['zoom_unreachable', 503, 'failed'],
  ])('%s: said in the same dialog, and the retry goes through', async (code, status, word) => {
    moveToZoom.mockRejectedValueOnce(refusal(status, code)).mockResolvedValueOnce(ENTRY)
    move.ask('p1', 'choice')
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
    moveToZoom.mockRejectedValue(new Error('offline'))
    move.ask('p1', 'choice')
    await move.confirm()

    expect(move.problem.value).toBe(`${WORDS}.failed`)
    expect(move.reason.value).toBe('choice')
  })

  it.each([
    ['practice_over', 409],
    ['practice_cancelled', 409],
    ['zoom_unavailable', 409],
    ['not_found', 404],
    ['forbidden', 403],
  ])('%s: nothing to try again -- closed, said, and the screen refreshed', async (code, status) => {
    moveToZoom.mockRejectedValue(refusal(status, code))
    move.ask('p1', 'choice')
    await move.confirm()

    expect(move.reason.value).toBeNull()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(`${WORDS}.refused`)
    expect(listsChanged).toHaveBeenCalledOnce()
    expect(onRefused).toHaveBeenCalledOnce()
    expect(onMoved).not.toHaveBeenCalled()
  })

  it('a request on its way: no second one, no way to close or to ask about another', async () => {
    let answer!: (entry: EntryResolveResponse) => void
    moveToZoom.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    move.ask('p1', 'choice')
    const first = move.confirm()
    void move.confirm()
    move.cancel()
    move.ask('p2', 'lost')

    expect(moveToZoom).toHaveBeenCalledOnce()
    expect(move.moving.value).toBe(true)
    expect(move.reason.value).toBe('choice')

    answer(ENTRY)
    await first
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(ENTRY, 'p1')
    expect(move.moving.value).toBe(false)
  })

  it.each([
    ['zoom_unreachable', 503],
    ['practice_over', 409],
  ])(
    'cancelled while the request is on its way, and refused (%s): silence',
    async (code, status) => {
      let refuse!: (e: Error) => void
      moveToZoom.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)))
      move.ask('p1', 'lost')
      const sent = move.confirm()
      move.cancel()
      refuse(refusal(status, code))
      await sent
      expect(move.reason.value).toBeNull()
      expect(move.problem.value).toBeNull()
      expect(toastError).not.toHaveBeenCalled()

      // The next question answers for itself again.
      moveToZoom.mockRejectedValueOnce(refusal(409, 'zoom_busy'))
      move.ask('p1', 'choice')
      await move.confirm()
      expect(move.problem.value).toBe(`${WORDS}.zoomBusy`)
    },
  )

  it('confirming what is not asked sends nothing', async () => {
    await move.confirm()
    expect(moveToZoom).not.toHaveBeenCalled()
  })

  it.each(['moved', 'refused'])(
    'the screen is gone before the answer (%s): silence',
    async (how) => {
      let settleRequest!: () => void
      moveToZoom.mockReturnValue(
        new Promise((resolve, reject) => {
          settleRequest = () =>
            how === 'moved' ? resolve(ENTRY) : reject(refusal(409, 'practice_over'))
        }),
      )
      move.ask('p1', 'choice')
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
