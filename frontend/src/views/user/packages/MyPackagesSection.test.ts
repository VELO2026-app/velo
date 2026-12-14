// =============================================================================
// VELO Frontend -- MyPackagesSection tests (FE-437)
// =============================================================================
//
// The remainder on the profile: what is listed, that someone without packages
// sees no section, and that a failed read is an error with Retry, not an empty
// list (FE-242).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import MyPackagesSection from '@/views/user/packages/MyPackagesSection.vue'
import { coladaOptions } from '@/composables/queries/setup'
import { createTestI18n } from '@/locales/testing'
import type { PackageResponse } from '@/api/types'

const harness = vi.hoisted(() => ({
  getMyPackages: vi.fn<() => Promise<unknown>>(),
  push: vi.fn(),
}))

vi.mock('@/api/packages', () => ({ getMyPackages: harness.getMyPackages }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: harness.push }) }))
vi.mock('@/views/user/packages/PackageMasterName.vue', () => ({
  default: { props: ['masterId', 'fallback'], template: '<span>{{ masterId }}</span>' },
}))

function pack(overrides: Partial<PackageResponse> = {}): PackageResponse {
  return {
    id: 'k1',
    user_id: 'me',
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
  for (let i = 0; i < 8; i++) await nextTick()
}

async function mount(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(MyPackagesSection) })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

const section = (): Element | null => document.querySelector('[data-testid="my-packages"]')
const cards = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="my-package"]'))

beforeEach(() => {
  harness.getMyPackages.mockReset()
  harness.push.mockClear()
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('MyPackagesSection', () => {
  it('lists the packages with sessions left and leads to the master', async () => {
    harness.getMyPackages.mockResolvedValue([
      pack(),
      pack({ id: 'used', sessions_left: 0 }),
      pack({ id: 'returned', master_id: 'm2', status: 'refunded', sessions_left: 1 }),
    ])
    await mount()
    expect(cards()).toHaveLength(2)
    expect(cards()[0]?.textContent).toContain('Осталось 3 из 5')
    expect(cards()[0]?.textContent).toContain('из них записано: 1')
    expect(cards()[1]?.textContent).toContain('Остаток возвращён')
    cards()[0]?.click()
    expect(harness.push).toHaveBeenCalledWith({
      name: 'user-master-public',
      params: { id: 'm1' },
    })
  })

  it('someone without packages sees no section', async () => {
    harness.getMyPackages.mockResolvedValue([])
    await mount()
    expect(section()).toBeNull()
  })

  it('a failed read is an error with Retry', async () => {
    harness.getMyPackages.mockRejectedValueOnce(new Error('offline'))
    harness.getMyPackages.mockResolvedValue([pack()])
    await mount()
    expect(section()?.textContent).toContain('Не удалось загрузить пакеты')
    document.querySelector('button')?.click()
    await flush()
    expect(cards()).toHaveLength(1)
  })

  it('a failed refresh on return keeps the list and says so', async () => {
    harness.getMyPackages.mockResolvedValueOnce([pack()])
    await mount()
    harness.getMyPackages.mockRejectedValue(new Error('offline'))

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(cards()).toHaveLength(1)
    expect(section()?.textContent).toContain('Не удалось обновить пакеты')
  })
})
