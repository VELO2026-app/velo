// =============================================================================
// VELO Frontend -- MeetingPlatformCard: where new meetings are made (FE-448)
// =============================================================================

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import i18n from '@/locales'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import MeetingPlatformCard from '@/components/console/settings/MeetingPlatformCard.vue'
import { ApiResponseError } from '@/api/client'
import { changeMeetingPlatform, getMeetingPlatform } from '@/api/adminSettings'
import type { MeetingPlatformChange, MeetingPlatformState } from '@/api/types'
import { applyInstanceConfig } from '@/platform/instance'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/api/adminSettings', () => ({
  getAdminSettings: vi.fn(),
  getMeetingPlatform: vi.fn(),
  changeMeetingPlatform: vi.fn(),
}))

let app: App | null = null
let host: HTMLElement | null = null
/** What the server holds: a PUT writes into it, a GET answers it. */
let stored: MeetingPlatformState

/** The server's PUT: the start it already holds changes nothing, whatever the scope. */
function change({ start, scope }: MeetingPlatformChange): Promise<MeetingPlatformState> {
  if (start !== stored.start) {
    const queued = scope === 'new_and_scheduled' ? stored.scheduled[stored.start] : 0
    stored = { ...stored, start, transferring: stored.transferring + queued }
  }
  return Promise.resolve(structuredClone(stored))
}
/** The change is written and its answer is lost on the way. */
async function lost(body: MeetingPlatformChange): Promise<MeetingPlatformState> {
  await change(body)
  throw new TypeError('Failed to fetch')
}

function mount(canManage = true): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(MeetingPlatformCard, { canManage })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

function by(testid: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${testid}"]`)
}
function tabs(): HTMLElement[] {
  return Array.from(by('platform-switch')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
}
function selected(): string | undefined {
  return tabs()
    .find((el) => el.getAttribute('aria-selected') === 'true')
    ?.textContent?.trim()
}
function dialog(): string | null {
  const text = document.body.querySelector('[role="dialog"]')?.textContent
  return text ? text.replace(/\s+/g, ' ').trim() : null
}
async function pick(label: string): Promise<void> {
  const found = tabs().find((el) => el.textContent?.trim() === label)
  if (!found) throw new Error(`no platform ${label}`)
  found.click()
  await nextTick()
}
async function press(testid: string): Promise<void> {
  const found = by(testid)
  if (!found) throw new Error(`no ${testid}`)
  found.click()
  await vi.advanceTimersByTimeAsync(0)
}
async function loaded(): Promise<void> {
  await vi.waitFor(() => expect(by('platform-switch') ?? by('platform-value')).not.toBeNull())
}

// The card's words live only in the brands' texts/ui (locales/brand-keys.json);
// the few this suite reads stand in for them here.
beforeAll(() => {
  i18n.global.mergeLocaleMessage('ru', {
    console: {
      settings: {
        platform: {
          meet: 'Jitsi',
          zoom: 'Zoom',
          ask: 'one {n} {platform} | few {n} {platform} | many {n} {platform}',
          moving: 'left {n}',
          saved: 'now {platform}',
          failed: 'not switched',
        },
      },
    },
  })
})

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  applyInstanceConfig({ options: { meet: 'true', zoom: 'true' } })
  stored = { start: 'zoom', scheduled: { meet: 1, zoom: 12 }, transferring: 0 }
  toast.error.mockClear()
  toast.success.mockClear()
  toast.info.mockClear()
  vi.mocked(getMeetingPlatform)
    .mockReset()
    .mockImplementation(() => Promise.resolve(structuredClone(stored)))
  vi.mocked(changeMeetingPlatform).mockReset().mockImplementation(change)
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  applyInstanceConfig(null)
  vi.useRealTimers()
})

describe('MeetingPlatformCard', () => {
  it('asks about the scheduled meetings of the other platform before it switches', async () => {
    mount()
    await loaded()
    expect(selected()).toBe('Zoom')

    await pick('Jitsi')

    expect(dialog()).toContain('many 12 Jitsi')
    expect(changeMeetingPlatform).not.toHaveBeenCalled()
    expect(selected()).toBe('Zoom')
  })

  it.each([
    ['platform-only-new', 'new'],
    ['platform-with-scheduled', 'new_and_scheduled'],
  ] as const)('%s sends the scope %s, once', async (button, scope) => {
    mount()
    await loaded()
    await pick('Jitsi')

    by(button)?.click()
    await press(button)

    expect(changeMeetingPlatform).toHaveBeenCalledTimes(1)
    expect(changeMeetingPlatform).toHaveBeenCalledWith({ start: 'meet', scope })
    await vi.waitFor(() => expect(selected()).toBe('Jitsi'))
    expect(toast.success).toHaveBeenCalledWith('now Jitsi')
    await vi.waitFor(() => expect(dialog()).toBeNull())
  })

  it('cancel changes nothing', async () => {
    mount()
    await loaded()
    await pick('Jitsi')

    await press('platform-cancel')

    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(changeMeetingPlatform).not.toHaveBeenCalled()
    expect(selected()).toBe('Zoom')
  })

  it('switches at once when nothing is scheduled on the other platform', async () => {
    stored.scheduled.zoom = 0
    mount()
    await loaded()

    await pick('Jitsi')
    await pick('Jitsi')
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog()).toBeNull()
    expect(changeMeetingPlatform).toHaveBeenCalledTimes(1)
    expect(changeMeetingPlatform).toHaveBeenCalledWith({ start: 'meet' })
    expect(selected()).toBe('Jitsi')
  })

  it('asks when the server counts meetings the card had not read yet', async () => {
    stored.scheduled.zoom = 0
    const refusal = new ApiResponseError(422, 'x', 'scope_required')
    refusal.extra = { names: ['scope'], scheduled: 2 }
    vi.mocked(changeMeetingPlatform).mockRejectedValueOnce(refusal)
    mount()
    await loaded()

    await pick('Jitsi')

    await vi.waitFor(() => expect(dialog()).toContain('few 2 Jitsi'))
    expect(toast.error).not.toHaveBeenCalled()
    expect(selected()).toBe('Zoom')
    await press('platform-only-new')
    expect(changeMeetingPlatform).toHaveBeenLastCalledWith({ start: 'meet', scope: 'new' })
  })

  it('keeps the question and the platform when the change fails', async () => {
    vi.mocked(changeMeetingPlatform).mockRejectedValue(new ApiResponseError(500, 'x', 'boom'))
    mount()
    await loaded()
    await pick('Jitsi')

    await press('platform-only-new')

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('not switched'))
    expect(dialog()).toContain('many 12 Jitsi')
    expect(selected()).toBe('Zoom')
    expect((by('platform-only-new') as HTMLButtonElement).disabled).toBe(false)
  })

  it.each([
    ['platform-only-new', 0],
    ['platform-with-scheduled', 12],
  ] as const)(
    '%s written with its answer lost: reads again and tells it done',
    async (button, moving) => {
      vi.mocked(changeMeetingPlatform).mockImplementationOnce(lost)
      mount()
      await loaded()
      await pick('Jitsi')

      await press(button)

      await vi.waitFor(() => expect(dialog()).toBeNull())
      expect(selected()).toBe('Jitsi')
      expect(toast.success).toHaveBeenCalledWith('now Jitsi')
      expect(toast.error).not.toHaveBeenCalled()
      expect(by('platform-moving')?.textContent?.trim() ?? null).toBe(
        moving ? `left ${moving}` : null,
      )
    },
  )

  it.each([
    ['platform-only-new', 'platform-with-scheduled', null],
    ['platform-with-scheduled', 'platform-only-new', 'left 12'],
  ] as const)(
    '%s written unseen, then %s: no success for a choice the server did not take',
    async (first, second, moving) => {
      vi.mocked(changeMeetingPlatform).mockImplementationOnce(lost)
      mount()
      await loaded()
      await pick('Jitsi')
      vi.mocked(getMeetingPlatform).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await press(first)
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('not switched'))

      await press(second)

      await vi.waitFor(() => expect(dialog()).toBeNull())
      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.info).toHaveBeenCalledWith('now Jitsi')
      expect(selected()).toBe('Jitsi')
      expect(by('platform-moving')?.textContent?.trim() ?? null).toBe(moving)
    },
  )

  it('promises no move when another admin had switched the platform before', async () => {
    mount()
    await loaded()
    await pick('Jitsi')
    stored.start = 'meet'

    await press('platform-with-scheduled')

    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('now Jitsi')
    expect(by('platform-moving')).toBeNull()
  })

  it('reads again after a change that left the count of a stuck move as it was', async () => {
    stored = { start: 'zoom', scheduled: { meet: 0, zoom: 0 }, transferring: 3 }
    mount()
    await loaded()
    await vi.advanceTimersByTimeAsync(5000 * 40)

    await pick('Jitsi')
    await vi.advanceTimersByTimeAsync(0)
    const reads = vi.mocked(getMeetingPlatform).mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)

    expect(getMeetingPlatform).toHaveBeenCalledTimes(reads + 1)
  })

  it('keeps one loop of reads when a meeting moved', async () => {
    stored.transferring = 3
    mount()
    await loaded()
    stored.transferring = 2
    await vi.advanceTimersByTimeAsync(5000)
    await vi.waitFor(() => expect(by('platform-moving')?.textContent).toContain('left 2'))
    const reads = vi.mocked(getMeetingPlatform).mock.calls.length

    await vi.advanceTimersByTimeAsync(10_000)

    expect(getMeetingPlatform).toHaveBeenCalledTimes(reads + 2)
  })

  it('counts the meetings being moved and reads again until none is left', async () => {
    stored.transferring = 3
    mount()
    await loaded()
    expect(by('platform-moving')?.textContent?.trim()).toBe('left 3')

    stored.transferring = 0
    await vi.advanceTimersByTimeAsync(5000)
    await vi.waitFor(() => expect(by('platform-moving')).toBeNull())

    const reads = vi.mocked(getMeetingPlatform).mock.calls.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(getMeetingPlatform).toHaveBeenCalledTimes(reads)
  })

  it('stops reading again while no meeting moves, and starts when one does', async () => {
    stored.transferring = 3
    mount()
    await loaded()

    await vi.advanceTimersByTimeAsync(5000 * 40)
    const reads = vi.mocked(getMeetingPlatform).mock.calls.length
    expect(reads).toBe(25)

    stored.transferring = 2
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(by('platform-moving')?.textContent).toContain('left 2'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(getMeetingPlatform).toHaveBeenCalledTimes(reads + 2)
  })

  it.each(['between two reads', 'during a read'])(
    'stops reading again when the screen is left %s',
    async (when) => {
      stored.transferring = 3
      mount()
      await loaded()
      let answer = (): void => {}
      if (when === 'during a read') {
        vi.mocked(getMeetingPlatform).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answer = () => resolve({ ...stored, transferring: 1 })
            }),
        )
        await vi.advanceTimersByTimeAsync(5000)
        expect(getMeetingPlatform).toHaveBeenCalledTimes(2)
      }
      const reads = vi.mocked(getMeetingPlatform).mock.calls.length

      app?.unmount()
      app = null
      answer()
      await vi.advanceTimersByTimeAsync(20_000)

      expect(getMeetingPlatform).toHaveBeenCalledTimes(reads)
    },
  )

  it('a press on the platform in use does nothing', async () => {
    mount()
    await loaded()

    await pick('Zoom')

    expect(dialog()).toBeNull()
    expect(changeMeetingPlatform).not.toHaveBeenCalled()
  })

  it('shows the chosen platform while the change is on its way, and takes it back on a failure', async () => {
    stored.scheduled.zoom = 0
    let fail = (): void => {}
    vi.mocked(changeMeetingPlatform).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new ApiResponseError(500, 'x', 'boom'))
        }),
    )
    mount()
    await loaded()

    await pick('Jitsi')
    expect(selected()).toBe('Jitsi')

    fail()
    await vi.waitFor(() => expect(selected()).toBe('Zoom'))
    expect(toast.error).toHaveBeenCalledWith('not switched')
  })

  it('stays open while the choice is being sent', async () => {
    vi.mocked(changeMeetingPlatform).mockImplementationOnce(() => new Promise(() => {}))
    mount()
    await loaded()
    await pick('Jitsi')
    await press('platform-only-new')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.advanceTimersByTimeAsync(500)

    expect(dialog()).toContain('many 12 Jitsi')
    expect((by('platform-cancel') as HTMLButtonElement).disabled).toBe(true)
  })

  it('follows a background refetch, and keeps the platform when one fails', async () => {
    mount()
    await loaded()

    stored.start = 'meet'
    vi.setSystemTime(Date.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(selected()).toBe('Jitsi'))

    vi.mocked(getMeetingPlatform).mockRejectedValue(new ApiResponseError(500, 'x', 'boom'))
    vi.setSystemTime(Date.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(selected()).toBe('Jitsi')
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(getMeetingPlatform).mockRejectedValueOnce(new ApiResponseError(500, 'x', 'boom'))
    mount()
    await vi.waitFor(() => expect(by('meeting-platform')?.querySelector('button')).not.toBeNull())

    by('meeting-platform')?.querySelector('button')?.click()

    await loaded()
    expect(selected()).toBe('Zoom')
  })

  it('reads as a value for a role that may not change it', async () => {
    mount(false)
    await loaded()

    expect(by('platform-value')?.textContent).toBe('Zoom')
    expect(by('platform-switch')).toBeNull()
  })

  it('with Jitsi off says Zoom, whatever the start, and offers no switch', async () => {
    applyInstanceConfig({ options: { zoom: 'true' } })
    stored.start = 'meet'
    mount()
    await loaded()

    expect(by('platform-value')?.textContent).toBe('Zoom')
    expect(by('platform-switch')).toBeNull()
  })

  it('with Zoom off and the start on it says no meeting is made and offers Jitsi', async () => {
    applyInstanceConfig({ options: { meet: 'true' } })
    stored = { start: 'zoom', scheduled: { meet: 0, zoom: 0 }, transferring: 0 }
    mount()
    await loaded()

    expect(by('platform-none')).not.toBeNull()
    expect(selected()).toBeUndefined()
    await pick('Jitsi')
    await vi.waitFor(() => expect(by('platform-value')?.textContent).toBe('Jitsi'))
    expect(by('platform-none')).toBeNull()
  })

  it('is not there, and asks nothing, on an instance without meetings', async () => {
    applyInstanceConfig({ options: {} })
    mount()
    await vi.advanceTimersByTimeAsync(0)

    expect(by('meeting-platform')).toBeNull()
    expect(getMeetingPlatform).not.toHaveBeenCalled()
  })
})
