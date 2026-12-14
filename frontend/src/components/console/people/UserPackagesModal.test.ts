// =============================================================================
// VELO Frontend -- UserPackagesModal tests (FE-437)
// =============================================================================
//
// MONEY: the return of a remainder. It is offered only where there are
// unbooked sessions of an active package and only to a role that may move
// money, the confirm speaks of the row as the list says it at the press, it
// runs once, and a press with no answer says so and sends the admin to the
// list. A failed background refresh keeps the rows and says so once.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import UserPackagesModal from '@/components/console/people/UserPackagesModal.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { coladaOptions } from '@/composables/queries/setup'
import { createTestI18n } from '@/locales/testing'
import type { PackageResponse } from '@/api/types'

const harness = vi.hoisted(() => ({
  getUserPackages: vi.fn<(userId: string) => Promise<unknown>>(),
  refundPackageRemainder: vi.fn<(packageId: string) => Promise<unknown>>(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('@/api/adminPackages', () => ({
  getUserPackages: harness.getUserPackages,
  refundPackageRemainder: harness.refundPackageRemainder,
}))
vi.mock('@/components/console/people/PackageMasterLabel.vue', () => ({
  default: { props: ['masterId', 'fallback'], template: '<span>{{ masterId }}</span>' },
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: harness.toastError, success: harness.toastSuccess, info: vi.fn() }),
}))

function pack(overrides: Partial<PackageResponse> = {}): PackageResponse {
  return {
    id: 'k1',
    user_id: 'u1',
    master_id: 'm1',
    practice_id: 'p1',
    price_cents: 1500,
    currency: 'EUR',
    sessions_bought: 5,
    sessions_available: 2,
    sessions_booked: 1,
    sessions_left: 3,
    status: 'active',
    created_at: '2026-12-01T10:00:00Z',
    refunded_at: null,
    ...overrides,
  }
}

let app: App | null = null
/** The person the window is about, as the screen passes it. */
const userId = ref('u1')

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 5; i++) await nextTick()
}

async function mount(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(UserPackagesModal, { userId: userId.value, name: 'Person', open: true }),
  })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

const returns = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="package-refund"]'))

const buttonNamed = (label: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === label,
  )

async function press(label: string): Promise<void> {
  const button = buttonNamed(label)
  expect(button, label).toBeDefined()
  button?.click()
  await flush()
}

/** Press "return the remainder" on the first row that offers it. */
async function ask(): Promise<void> {
  const button = returns()[0]
  expect(button).toBeDefined()
  button?.click()
  await flush()
}

/** The tab is looked at again: every query on screen reads again. */
async function comeBack(): Promise<void> {
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
}

beforeEach(() => {
  harness.getUserPackages.mockReset()
  harness.getUserPackages.mockResolvedValue([pack()])
  harness.refundPackageRemainder.mockReset()
  harness.toastError.mockClear()
  harness.toastSuccess.mockClear()
  userId.value = 'u1'
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('UserPackagesModal', () => {
  it('offers the return only for unbooked sessions of an active package', async () => {
    harness.getUserPackages.mockResolvedValue([
      pack(),
      pack({ id: 'all-booked', sessions_available: 0, sessions_left: 1 }),
      pack({ id: 'used', sessions_available: 0, sessions_booked: 0, sessions_left: 0 }),
      pack({
        id: 'returned',
        status: 'refunded',
        sessions_available: 0,
        refunded_at: '2026-12-02T10:00:00Z',
      }),
    ])
    await mount()
    const rows = Array.from(document.querySelectorAll('[data-testid="package-row"]'))
    expect(rows).toHaveLength(4)
    expect(rows.map((row) => row.querySelector('[data-testid="package-refund"]') !== null)).toEqual(
      [true, false, false, false],
    )
    expect(harness.getUserPackages).toHaveBeenCalledWith('u1')
  })

  it('asks first, naming N × price and not the booked sessions, then returns once', async () => {
    harness.refundPackageRemainder.mockResolvedValue(pack({ status: 'refunded' }))
    await mount()
    await ask()
    expect(document.body.textContent).toMatch(/2\s×\s15,00/)
    expect(harness.refundPackageRemainder).not.toHaveBeenCalled()

    await press('Вернуть')
    expect(harness.refundPackageRemainder).toHaveBeenCalledTimes(1)
    expect(harness.refundPackageRemainder).toHaveBeenCalledWith('k1')
    // The return waits for the list to be read again before it says done.
    await vi.waitFor(() => expect(harness.toastSuccess).toHaveBeenCalledTimes(1))
    expect(harness.getUserPackages.mock.calls.length).toBeGreaterThan(1)
  })

  it.each([
    ['no answer', new ApiNetworkError(), 'Нет ответа'],
    ['already returned', new ApiResponseError(409, 'raw', 'package_refunded'), 'уже'],
  ])('%s: says so and re-reads the list', async (_name, error, words) => {
    harness.refundPackageRemainder.mockRejectedValue(error)
    await mount()
    await ask()
    const before = harness.getUserPackages.mock.calls.length
    await press('Вернуть')
    expect(harness.toastError).toHaveBeenCalledWith(expect.stringContaining(words))
    expect(harness.getUserPackages.mock.calls.length).toBeGreaterThan(before)
  })

  it('sends one return for a double press of the confirm', async () => {
    harness.refundPackageRemainder.mockReturnValue(new Promise(() => {}))
    await mount()
    await ask()
    const confirm = buttonNamed('Вернуть')
    confirm?.click()
    confirm?.click()
    await flush()
    buttonNamed('Вернуть')?.click()
    await flush()
    expect(harness.refundPackageRemainder).toHaveBeenCalledTimes(1)
  })

  it('asks about the sessions as the list says them at the press', async () => {
    await mount()
    // The person booked one more session since the window was opened.
    harness.getUserPackages.mockResolvedValue([pack({ sessions_available: 1, sessions_booked: 2 })])
    await ask()
    expect(document.body.textContent).toMatch(/1\s×\s15,00/)
    expect(document.body.textContent).not.toMatch(/2\s×\s15,00/)
  })

  it('follows a background refresh under an open confirm', async () => {
    await mount()
    await ask()
    harness.getUserPackages.mockResolvedValue([pack({ sessions_available: 1, sessions_booked: 2 })])
    await comeBack()
    expect(document.body.textContent).toMatch(/1\s×\s15,00/)
  })

  it.each([
    ['every session got booked', { sessions_available: 0, sessions_booked: 3 }, 'нет'],
    ['the remainder was returned', { status: 'refunded' as const, sessions_available: 0 }, 'уже'],
  ])('asks nothing when %s meanwhile', async (_name, now, words) => {
    await mount()
    harness.getUserPackages.mockResolvedValue([pack(now)])
    await ask()
    expect(buttonNamed('Вернуть')).toBeUndefined()
    expect(harness.toastError).toHaveBeenCalledTimes(1)
    expect(harness.toastError).toHaveBeenCalledWith(expect.stringContaining(words))
    expect(harness.refundPackageRemainder).not.toHaveBeenCalled()
  })

  it('asks nothing when the list cannot be read again, and says so once', async () => {
    await mount()
    harness.getUserPackages.mockRejectedValue(new ApiNetworkError())
    await ask()
    expect(buttonNamed('Вернуть')).toBeUndefined()
    expect(harness.toastError).toHaveBeenCalledTimes(1)
    expect(harness.toastError).toHaveBeenCalledWith(expect.stringContaining('не начат'))
    expect(document.querySelectorAll('[data-testid="package-row"]')).toHaveLength(1)
  })

  it('keeps the rows and says once that a background refresh failed', async () => {
    await mount()
    harness.getUserPackages.mockRejectedValue(new ApiNetworkError())
    await comeBack()
    await comeBack()
    expect(harness.getUserPackages.mock.calls.length).toBeGreaterThan(2)
    expect(harness.toastError).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('[data-testid="package-row"]')).toHaveLength(1)
  })

  it('returns nothing of the person the window has left', async () => {
    await mount()
    await ask()
    expect(buttonNamed('Вернуть')).toBeDefined()
    harness.getUserPackages.mockResolvedValue([pack({ id: 'k2', user_id: 'u2' })])
    userId.value = 'u2'
    // The dialog leaves with a transition.
    await vi.waitFor(() => expect(buttonNamed('Вернуть')).toBeUndefined())
    expect(harness.refundPackageRemainder).not.toHaveBeenCalled()
  })

  it('opens no confirm when the person changes while the list is read again', async () => {
    await mount()
    let answer: (rows: PackageResponse[]) => void = () => {}
    harness.getUserPackages.mockReturnValueOnce(
      new Promise<PackageResponse[]>((resolve) => {
        answer = resolve
      }),
    )
    await ask()
    harness.getUserPackages.mockResolvedValue([pack({ id: 'k2', user_id: 'u2' })])
    userId.value = 'u2'
    await flush()
    answer([pack()])
    await flush()
    expect(buttonNamed('Вернуть')).toBeUndefined()
    expect(harness.toastError).not.toHaveBeenCalled()
  })

  describe('in a demo build', () => {
    beforeEach(() => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
    })

    it('offers no return to a role that only views Finance', async () => {
      mockRoleLevels({ finance: 'view' })
      await mount()
      await roleLevelsReceived()
      await flush()
      expect(document.querySelectorAll('[data-testid="package-row"]')).toHaveLength(1)
      expect(document.body.textContent).toMatch(/15,00/)
      expect(returns()).toHaveLength(0)
    })

    it('offers it to a role that manages Finance', async () => {
      mockRoleLevels()
      await mount()
      await roleLevelsReceived()
      await flush()
      expect(returns()).toHaveLength(1)
    })

    it('offers no return and shows no price before the levels are here', async () => {
      const access = await import('@/api/adminAccess')
      vi.spyOn(access, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))
      await mount()
      expect(document.querySelectorAll('[data-testid="package-row"]')).toHaveLength(1)
      expect(document.body.textContent).not.toMatch(/15,00/)
      expect(returns()).toHaveLength(0)
    })
  })
})
