// =============================================================================
// VELO Frontend -- UserPackagesModal tests (FE-437)
// =============================================================================
//
// MONEY: the return of a remainder. It is offered only where there are
// unbooked sessions of an active package, it is confirmed before it runs, it
// runs once, and a press with no answer says so and sends
// the admin to the list.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import UserPackagesModal from '@/components/console/people/UserPackagesModal.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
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

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
}

async function mount(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(UserPackagesModal, { userId: 'u1', name: 'Person', open: true }),
  })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

const returns = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="package-refund"]'))

async function press(label: string): Promise<void> {
  const button = Array.from(document.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === label,
  )
  expect(button, label).toBeDefined()
  button?.click()
  await flush()
}

beforeEach(() => {
  harness.getUserPackages.mockReset()
  harness.getUserPackages.mockResolvedValue([pack()])
  harness.refundPackageRemainder.mockReset()
  harness.toastError.mockClear()
  harness.toastSuccess.mockClear()
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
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
    expect(document.querySelectorAll('[data-testid="package-row"]')).toHaveLength(4)
    expect(returns()).toHaveLength(1)
    expect(harness.getUserPackages).toHaveBeenCalledWith('u1')
  })

  it('asks first, naming N × price and not the booked sessions, then returns once', async () => {
    harness.refundPackageRemainder.mockResolvedValue(pack({ status: 'refunded' }))
    await mount()
    returns()[0]?.click()
    await flush()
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
    returns()[0]?.click()
    await flush()
    await press('Вернуть')
    expect(harness.toastError).toHaveBeenCalledWith(expect.stringContaining(words))
    expect(harness.getUserPackages.mock.calls.length).toBeGreaterThan(1)
  })
})
