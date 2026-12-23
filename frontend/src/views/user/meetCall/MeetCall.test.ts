// What the call screen does about a call that does not work (FE-505): whom it
// asks to move the session to Zoom and when. The connection and the devices
// are doubles; when a call counts as lost for long is useMeetCall.test.ts's
// business, the whole screen in a browser is e2e/meet-call.spec.ts's.

import { createApp, h, nextTick, ref, type App, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { EntryResolveResponse } from '@/api/types'
import type { MeetPhase } from '@/composables/useMeetCall'
import { createTestI18n } from '@/locales/testing'
import { applyInstanceConfig } from '@/platform/instance'
import { useMeetOutageStore } from '@/stores/meetOutage'
import MeetCall from '@/views/user/meetCall/MeetCall.vue'

const moveToZoom = vi.fn<(id: string) => Promise<EntryResolveResponse>>()
vi.mock('@/api/practices', () => ({ moveToZoom: (id: string) => moveToZoom(id) }))
vi.mock('@/composables/queries/master', () => ({ myPracticesChanged: () => Promise.resolve() }))

const call = {
  phase: ref<MeetPhase>('idle') as Ref<MeetPhase>,
  lostLong: ref(false),
  wasInCall: ref(true),
  people: ref([]),
  speaking: ref(new Set()),
  selfSpeaking: ref(false),
  mainSpeaker: ref(null),
  opensAt: ref(null),
  stalled: ref(false),
  enter: vi.fn(),
  leave: vi.fn(),
  giveUp: vi.fn(),
  canEndForAll: () => false,
  setPicture: vi.fn(),
  swapTrack: vi.fn(),
}
vi.mock('@/composables/useMeetCall', () => ({ useMeetCall: () => call }))

const kind = () => ({ on: ref(true), problem: ref(null) })
const media = {
  mic: kind(),
  camera: kind(),
  picture: ref(null),
  devices: ref({ mic: [], camera: [], speaker: [] }),
  speakerId: ref('default'),
  tracks: () => [],
  open: () => Promise.resolve(),
  reopen: () => Promise.resolve(),
  rest: vi.fn(),
  close: vi.fn(),
}
vi.mock('@/composables/useMeetMedia', () => ({ useMeetMedia: () => media }))
vi.mock('@/platform/meet-media', () => ({ keepScreenAwake: () => () => undefined }))
vi.mock('./MeetLobby.vue', () => ({ default: { render: () => null } }))
vi.mock('./MeetStage.vue', () => ({ default: { render: () => null } }))
vi.mock('./MeetDevices.vue', () => ({ default: { render: () => null } }))
vi.mock('./MeetBar.vue', () => ({
  default: {
    emits: ['settings', 'arrange', 'leave'],
    setup:
      (_: unknown, { emit }: { emit: (name: string) => void }) =>
      () =>
        h('button', { 'data-testid': 'settings', onClick: () => emit('settings') }),
  },
}))

const WORDS = 'user.screens.meetCall.move'
const ENTRY: EntryResolveResponse = { kind: 'host', platform: 'zoom', meeting_fallback: true }

const onZoom = vi.fn()
const onClose = vi.fn()
let app: App | null = null

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

async function mount(isHost: boolean): Promise<void> {
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp({
    render: () =>
      h(MeetCall, {
        practiceId: 'p1',
        title: 'Morning breath',
        isHost,
        selfName: 'Vera',
        selfAvatarUrl: undefined,
        hostAvatarUrl: undefined,
        isPrivate: false,
        prepare: () => Promise.resolve(),
        onZoom,
        onClose,
      }),
  })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada)
  app.mount(document.body.appendChild(document.createElement('div')))
  await go('inCall')
}

async function go(phase: MeetPhase, lostLong = false): Promise<void> {
  call.phase.value = phase
  call.lostLong.value = lostLong
  await settle()
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
/** The question itself; the note above the stage has a button of the same word. */
const asked = () => button(`${WORDS}.wait`) !== undefined
/** The question's own button; what opened it may still be fading out. */
const confirmMove = () =>
  byId('move-to-zoom')?.querySelector<HTMLElement>('button:last-of-type') ?? null
const press = async (el: HTMLElement | null | undefined) => {
  el?.click()
  await settle()
}

beforeEach(() => {
  vi.clearAllMocks()
  moveToZoom.mockReset().mockResolvedValue(ENTRY)
  call.phase.value = 'idle'
  call.lostLong.value = false
  call.wasInCall.value = true
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('MeetCall: the session may go on in Zoom', () => {
  it('the host is asked once the call is lost for long, not before', async () => {
    await mount(true)
    await go('reconnecting')
    expect(asked()).toBe(false)

    await go('reconnecting', true)
    expect(asked()).toBe(true)
  })

  it('«wait» leaves the offer above the stage, and it asks again', async () => {
    await mount(true)
    await go('reconnecting', true)
    await press(button(`${WORDS}.wait`))
    expect(byId('meet-note')?.textContent).toContain(`${WORDS}.lostTitle`)

    await press(byId('meet-note')?.querySelector('button'))
    expect(document.body.textContent).toContain(`${WORDS}.askText`)
  })

  it('the call is back on its own: the question goes away', async () => {
    await mount(true)
    await go('reconnecting', true)
    await go('inCall')
    await vi.waitFor(() => expect(asked()).toBe(false))
    expect(moveToZoom).not.toHaveBeenCalled()
  })

  describe('the request is on its way, and then fails', () => {
    let refuse!: (e: Error) => void
    beforeEach(async () => {
      moveToZoom.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)))
      await mount(true)
      await go('reconnecting', true)
      await press(confirmMove())
    })

    it.each(['inCall', 'moved'] as const)('%s meanwhile: no word of the failure', async (phase) => {
      await go(phase)
      refuse(new Error('offline'))
      await settle()
      await vi.waitFor(() => expect(byId('move-to-zoom')).toBeNull())
      expect(document.body.textContent).not.toContain(`${WORDS}.failed`)
    })

    it('the call given up meanwhile: the failure is told', async () => {
      await go('failed')
      refuse(new Error('offline'))
      await settle()
      expect(byId('move-to-zoom')?.textContent).toContain(`${WORDS}.failed`)
    })
  })

  it('the call given up under the question: only the end screen offers the move', async () => {
    await mount(true)
    await go('reconnecting', true)
    await go('failed')
    await vi.waitFor(() => expect(byId('move-to-zoom')).toBeNull())
    expect(byId('meet-move')).not.toBeNull()
  })

  it('lost for long, waited and left: remembered for the cards', async () => {
    await mount(true)
    await go('reconnecting', true)
    await press(button(`${WORDS}.wait`))
    // Leaving clears the count of the lost call, as useMeetCall does.
    await go('idle')
    expect(useMeetOutageStore().isDown('p1')).toBe(true)
  })

  it('a long stall that passed in the call is forgotten', async () => {
    await mount(true)
    await go('inCall', true)
    expect(useMeetOutageStore().isDown('p1')).toBe(true)
    await go('inCall')
    expect(useMeetOutageStore().isDown('p1')).toBe(false)
  })

  it('a participant is asked nothing, only told what may happen', async () => {
    await mount(false)
    await go('reconnecting', true)
    expect(asked()).toBe(false)
    expect(byId('meet-note')?.textContent).toContain(`${WORDS}.mayCome`)
    expect(byId('meet-note')?.querySelector('button')).toBeNull()
  })

  it('moved from the settings: lets the call go and hands the way in over', async () => {
    await mount(true)
    await press(byId('settings'))
    await press(byId('meet-move-menu'))
    expect(moveToZoom).not.toHaveBeenCalled()
    await press(confirmMove())

    expect(moveToZoom).toHaveBeenCalledExactlyOnceWith('p1')
    expect(call.leave).toHaveBeenCalled()
    expect(media.close).toHaveBeenCalled()
    expect(onZoom).toHaveBeenCalledExactlyOnceWith(ENTRY)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a participant has no move in the settings', async () => {
    await mount(false)
    await press(byId('settings'))
    expect(byId('meet-move-menu')).toBeNull()
  })

  it.each(['unavailable', 'failed'] as const)(
    '%s: remembered for the cards, the host may move it from here',
    async (phase) => {
      await mount(true)
      await go(phase)
      expect(useMeetOutageStore().isDown('p1')).toBe(true)
      expect(byId('meet-may-move')).toBeNull()
      await press(byId('meet-move'))
      expect(document.body.textContent).toContain(`${WORDS}.askText`)

      await go('inCall')
      expect(useMeetOutageStore().isDown('p1')).toBe(false)
    },
  )

  it('a participant at a closed door is told the host may move it', async () => {
    await mount(false)
    await go('unavailable')
    expect(byId('meet-may-move')?.textContent).toContain(`${WORDS}.mayCome`)
    expect(byId('meet-move')).toBeNull()
  })

  it('moved: the end screen leads to Zoom, and it is not the end of the session', async () => {
    await mount(false)
    await go('moved')
    expect(document.body.textContent).toContain('user.screens.meetCall.end.moved.title')
    await press(byId('meet-to-zoom'))
    expect(onZoom).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('moved, and closed instead: the session is not over for the person', async () => {
    await mount(false)
    await go('moved')
    await press(byId('meet-close'))
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('the host is asking already when the call is lost for long: not asked over it', async () => {
    await mount(true)
    await press(byId('settings'))
    await press(byId('meet-move-menu'))
    await go('reconnecting', true)
    expect(asked()).toBe(false)
    expect(byId('move-to-zoom')?.textContent).toContain(`${WORDS}.askText`)
  })

  it('the call ended under the question: nothing left to move', async () => {
    await mount(true)
    await press(byId('settings'))
    await press(byId('meet-move-menu'))
    await go('ended')
    await vi.waitFor(() => expect(button(`${WORDS}.action`)).toBeUndefined())
  })

  it('zoom option off (FE-163): neither the question nor the offers', async () => {
    applyInstanceConfig({ options: { zoom: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    await mount(true)
    await go('reconnecting', true)
    expect(asked()).toBe(false)
    expect(byId('meet-note')?.textContent).not.toContain(WORDS)
    await go('unavailable')
    expect(byId('meet-move')).toBeNull()
  })
})

describe('MeetCall: the host has a timer (FE-517)', () => {
  it('on the stage, through a lost connection, and neither before it nor after', async () => {
    await mount(true)
    expect(byId('meet-timer')).not.toBeNull()
    await go('reconnecting')
    expect(byId('meet-timer')).not.toBeNull()
    await go('idle')
    expect(byId('meet-timer')).toBeNull()
    await go('ended')
    expect(byId('meet-timer')).toBeNull()
  })

  // The sheet would lie over the question, and a press on it would reach the
  // button below: the move cannot be taken back.
  it('its sheet goes away when the call is lost for long and the move is asked', async () => {
    await mount(true)
    await press(byId('meet-timer'))
    await go('reconnecting')
    expect(byId('meet-timer-sheet')).not.toBeNull()
    await go('reconnecting', true)
    expect(asked()).toBe(true)
    await vi.waitFor(() => expect(byId('meet-timer-sheet')).toBeNull())
  })

  it('its sheet does not come back by itself with the next call', async () => {
    await mount(true)
    await press(byId('meet-timer'))
    await go('failed')
    await go('inCall')
    expect(byId('meet-timer')).not.toBeNull()
    expect(byId('meet-timer-sheet')).toBeNull()
  })

  it('a participant has none', async () => {
    await mount(false)
    expect(byId('meet-timer')).toBeNull()
  })
})
