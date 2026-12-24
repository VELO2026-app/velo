// =============================================================================
// VELO Frontend -- calls/zoom/CallScreen.vue Unit Tests (Standalone F4, BE-422)
// =============================================================================
//
// What this screen does from the press to the page being Zoom's: the booking
// marked first, one entry of the server handed to the SDK, every refusal said
// and the practice screen given back. The SDK (./sdk.ts) is a double: it has
// its own tests. These cases stood in PracticeLiveView.test.ts while that view
// entered Zoom itself.
// =============================================================================

import { createApp, h, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError } from '@/api/client'
import { createTestI18n } from '@/locales/testing'
import { useCallOutageStore } from '@/stores/callOutage'
import CallScreen from '@/calls/zoom/CallScreen.vue'

let leaveGuard: (() => boolean) | null = null
vi.mock('vue-router', () => ({
  onBeforeRouteLeave: (guard: () => boolean) => {
    leaveGuard = guard
  },
}))

const enterMeeting = vi.fn()
vi.mock('@/api/practices', () => ({ enterMeeting: (id: string) => enterMeeting(id) }))

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: toastInfo }),
}))
const hapticFeedback = vi.fn()
vi.mock('@/platform', () => ({ platform: { hapticFeedback: (s: string) => hapticFeedback(s) } }))

const enterZoomMeeting = vi.fn()
const leaveZoomMeeting = vi.fn()
const setZoomInsetTop = vi.fn()
vi.mock('@/calls/zoom/sdk', () => ({
  enterZoomMeeting: (...args: unknown[]) => enterZoomMeeting(...args),
  leaveZoomMeeting: () => leaveZoomMeeting(),
  setZoomInsetTop: (inset: string) => setZoomInsetTop(inset),
  appUrl: (path: string) => `https://app.test${path}`,
}))

const safeTop = ref('59px')
vi.mock('@/composables/useSafeArea', () => ({
  useSafeArea: () => ({ contentSafeTopCss: safeTop }),
}))

/** The server's data for one entry, handed on as it came. */
const DATA = { signature: 'sig', meeting_number: '123456', tk: 'tk-abc', zak: null }

const prepare = vi.fn<() => Promise<void>>()
const onClose = vi.fn()
const onMoved = vi.fn()
let app: App | null = null

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

async function mount(): Promise<void> {
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({
    render: () =>
      h(CallScreen, { practiceId: 'p1', after: '/user/feedback/p1', prepare, onClose, onMoved }),
  })
    .use(createTestI18n())
    .use(pinia)
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  prepare.mockResolvedValue(undefined)
  enterMeeting.mockResolvedValue({ connector: 'zoom', data: DATA })
  enterZoomMeeting.mockResolvedValue(undefined)
  safeTop.value = '59px'
  leaveGuard = null
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('entering', () => {
  it('marks the booking, asks for one entry, hands it over and says where leaving goes', async () => {
    await mount()

    expect(enterMeeting).toHaveBeenCalledExactlyOnceWith('p1')
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      enterMeeting.mock.invocationCallOrder[0] ?? 0,
    )
    expect(hapticFeedback).toHaveBeenCalledWith('medium')
    expect(enterZoomMeeting).toHaveBeenCalledExactlyOnceWith(
      DATA,
      'https://app.test/user/feedback/p1',
      { insetTop: '59px' },
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('in the meeting: what was remembered as down is not down any more', async () => {
    let joined!: () => void
    enterZoomMeeting.mockReturnValue(new Promise<void>((resolve) => (joined = resolve)))
    await mount()
    useCallOutageStore().remember('p1')
    joined()
    await settle()
    expect(useCallOutageStore().isDown('p1')).toBe(false)
  })

  it("another connector's entry: not handed to the SDK, the practice screen is told of the move", async () => {
    enterMeeting.mockResolvedValue({ connector: 'other', data: DATA })
    await mount()
    expect(enterZoomMeeting).not.toHaveBeenCalled()
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('left while the entry is asked for: the page is not taken over', async () => {
    let answer!: (entry: unknown) => void
    enterMeeting.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await mount()
    app?.unmount()
    app = null
    answer({ connector: 'zoom', data: DATA })
    await settle()
    expect(enterZoomMeeting).not.toHaveBeenCalled()
  })
})

describe('refusals: said, the screen given back, an outage remembered only when it is one', () => {
  it.each([
    [409, 'entry_not_joinable', 'Состояние практики изменилось', false],
    [429, 'too_many_requests', 'Не удалось войти на встречу. Попробуйте ещё раз', false],
    [
      503,
      'meeting_unavailable',
      'Встреча сейчас не открывается. Попробуйте ещё раз через минуту',
      true,
    ],
    [
      502,
      'meeting_host_unavailable',
      'Сервис звонков не дал начать встречу. Попробуйте ещё раз; если повторится — напишите в поддержку',
      true,
    ],
  ])('%i %s', async (status, code, words, down) => {
    enterMeeting.mockRejectedValue(new ApiResponseError(status, 'x', code))
    await mount()

    const [said, silent] =
      code === 'entry_not_joinable' ? [toastInfo, toastError] : [toastError, toastInfo]
    expect(said).toHaveBeenCalledExactlyOnceWith(words)
    expect(silent).not.toHaveBeenCalled()
    expect(enterZoomMeeting).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false)
    expect(useCallOutageStore().isDown('p1')).toBe(down)
  })

  it('the SDK itself fails to load or join: an honest word, never a silent stall', async () => {
    enterZoomMeeting.mockRejectedValue(new Error('Zoom SDK load failed'))
    await mount()
    expect(toastError).toHaveBeenCalledWith('Не удалось войти на встречу. Попробуйте ещё раз')
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false)
    expect(useCallOutageStore().isDown('p1')).toBe(true)
  })

  it('refused after the person left: nobody is told', async () => {
    let refuse!: (e: Error) => void
    enterMeeting.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)))
    await mount()
    app?.unmount()
    app = null
    refuse(new Error('offline'))
    await settle()
    expect(toastError).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('while the page is Zoom’s', () => {
  it('a changed top inset follows into the meeting', async () => {
    await mount()
    safeTop.value = '70px'
    await settle()
    expect(setZoomInsetTop).toHaveBeenCalledExactlyOnceWith('70px')
  })

  it('and not before it, nor after a failed entry', async () => {
    let answer!: (entry: unknown) => void
    enterMeeting.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    enterZoomMeeting.mockRejectedValue(new Error('Zoom SDK init failed'))
    await mount()
    safeTop.value = '61px'
    await settle()
    answer({ connector: 'zoom', data: DATA })
    await settle()
    safeTop.value = '70px'
    await settle()
    expect(setZoomInsetTop).not.toHaveBeenCalled()
  })

  it('leaving the screen leaves the meeting instead (its leaveUrl reloads the app)', async () => {
    let answer!: (entry: unknown) => void
    enterMeeting.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await mount()
    expect(leaveGuard?.()).toBe(true)
    expect(leaveZoomMeeting).not.toHaveBeenCalled()

    answer({ connector: 'zoom', data: DATA })
    await settle()
    expect(leaveGuard?.()).toBe(false)
    expect(leaveZoomMeeting).toHaveBeenCalledTimes(1)
  })
})
