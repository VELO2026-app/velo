// =============================================================================
// VELO Frontend -- PracticePackages tests (FE-437)
// =============================================================================
//
// Which packages a practice page lists (its master, its price, something
// left), where the purchase is offered, that neither exists without the
// payments option or on a free or own practice, and that a failed read is not
// "no packages". FE-459: no offer where the company pays, by
// `company_school_id` of preview-purchase. FE-563: on a booked practice the
// offer only where a package or a company's limit has run out.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import PracticePackages from '@/views/user/packages/PracticePackages.vue'
import { coladaOptions } from '@/composables/queries/setup'
import { ApiResponseError } from '@/api/client'
import { createTestI18n } from '@/locales/testing'
import { applyInstanceConfig } from '@/platform/instance'
import type { PackageResponse, PracticeResponse } from '@/api/types'

const harness = vi.hoisted(() => ({
  getMyPackages: vi.fn<() => Promise<unknown>>(),
  buyPackage: vi.fn<() => Promise<unknown>>(),
  previewPurchase: vi.fn<(practiceId: string) => Promise<unknown>>(),
  getMyCompanySessions: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/api/packages', () => ({
  getMyPackages: harness.getMyPackages,
  buyPackage: harness.buyPackage,
}))
vi.mock('@/api/bookings', () => ({ previewPurchase: harness.previewPurchase }))
vi.mock('@/api/companySessions', () => ({
  getMyCompanySessions: harness.getMyCompanySessions,
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'me' } }) }))
vi.mock('@/stores/balance', () => ({
  useBalanceStore: () => ({ refresh: vi.fn(), formattedBalance: '0,00 €' }),
}))

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'm1',
    master_name: 'Мастер',
    status: 'scheduled',
    scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
    is_free: false,
    price_cents: 1500,
    currency: 'EUR',
    ...overrides,
  } as PracticeResponse
}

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

async function mount(p: PracticeResponse, booked = false): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(PracticePackages, { practice: p, booked }) })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  for (let i = 0; i < 8; i++) await nextTick()
}

const rows = (): string[] =>
  Array.from(document.querySelectorAll('[data-testid="practice-package"]')).map((row) =>
    (row.textContent ?? '').replace(/\s+/g, ' ').trim(),
  )
const offer = (): HTMLElement | null =>
  document.querySelector('[data-testid="practice-buy-package"]')
/** `POST /practices/{id}/preview-purchase`: only who pays is read here. */
const quote = (company: string | null = null) => ({
  company_school_id: company,
  package_id: null,
})
/** Come back to the tab: the queries of the page ask again. */
async function returnToPage(): Promise<void> {
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
}
const failure = (): HTMLElement | null =>
  document.querySelector('[data-testid="practice-packages-failed"]')
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await nextTick()
}

beforeEach(() => {
  harness.getMyPackages.mockReset()
  harness.getMyPackages.mockResolvedValue([])
  harness.buyPackage.mockReset()
  harness.previewPurchase.mockReset()
  harness.previewPurchase.mockResolvedValue(quote())
  harness.getMyCompanySessions.mockReset()
  harness.getMyCompanySessions.mockResolvedValue([])
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('PracticePackages', () => {
  it('lists only packages that could pay this practice', async () => {
    harness.getMyPackages.mockResolvedValue([
      pack(),
      pack({ id: 'other-master', master_id: 'm2' }),
      pack({ id: 'other-price', price_cents: 2000 }),
      pack({ id: 'used', sessions_left: 0 }),
      pack({ id: 'returned', status: 'refunded' }),
    ])
    await mount(practice())
    expect(rows()).toEqual(['Ваш пакет: осталось 3 из 5из них записано: 1'])
    expect(offer()).not.toBeNull()
  })

  it('offers nothing to buy once the practice has started, and keeps the remainder', async () => {
    harness.getMyPackages.mockResolvedValue([pack()])
    await mount(practice({ scheduled_at: '2020-01-01T00:00:00Z' }))
    expect(rows()).toHaveLength(1)
    expect(offer()).toBeNull()
    expect(harness.previewPurchase).not.toHaveBeenCalled()
  })

  it('a failed read is an error with Retry, not an empty block', async () => {
    harness.getMyPackages.mockRejectedValueOnce(new Error('offline'))
    harness.getMyPackages.mockResolvedValue([pack()])
    await mount(practice())
    expect(failure()?.textContent).toContain('Не удалось загрузить пакеты')
    expect(rows()).toEqual([])

    failure()?.querySelector('button')?.click()
    await flush()
    expect(rows()).toHaveLength(1)
    expect(failure()).toBeNull()
  })

  it('a failed refresh on return keeps the packages and says so', async () => {
    harness.getMyPackages.mockResolvedValueOnce([pack()])
    await mount(practice())
    harness.getMyPackages.mockRejectedValue(new Error('offline'))

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(harness.getMyPackages).toHaveBeenCalledTimes(2)
    expect(rows()).toHaveLength(1)
    expect(failure()?.textContent).toContain('Не удалось обновить пакеты')
  })

  it.each([
    ['a free practice', { is_free: true, price_cents: 0 }],
    ['the viewer’s own practice', { master_id: 'me' }],
  ])('%s: no block and nothing asked', async (_name, overrides) => {
    await mount(practice(overrides))
    expect(offer()).toBeNull()
    expect(harness.getMyPackages).not.toHaveBeenCalled()
    expect(harness.previewPurchase).not.toHaveBeenCalled()
  })
})

describe('PracticePackages: who pays (FE-459)', () => {
  it('the company pays: no offer and no empty block', async () => {
    harness.previewPurchase.mockResolvedValue(quote('school-1'))
    await mount(practice())
    expect(harness.previewPurchase).toHaveBeenCalledWith('p1')
    expect(offer()).toBeNull()
    expect(document.querySelector('.practice-packages')).toBeNull()
  })

  it('the company pays: what is left of a bought package stays', async () => {
    harness.previewPurchase.mockResolvedValue(quote('school-1'))
    harness.getMyPackages.mockResolvedValue([pack()])
    await mount(practice())
    expect(rows()).toHaveLength(1)
    expect(offer()).toBeNull()
  })

  it('no company in the answer (its limit used up too): the offer stands', async () => {
    harness.previewPurchase.mockResolvedValue(quote(null))
    await mount(practice())
    expect(harness.previewPurchase).toHaveBeenCalledWith('p1')
    expect(offer()).not.toBeNull()
  })

  it('no offer until the answer is in', async () => {
    let answer: (value: unknown) => void = () => {}
    harness.previewPurchase.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    harness.getMyPackages.mockResolvedValue([pack()])
    await mount(practice())
    expect(rows()).toHaveLength(1)
    expect(offer()).toBeNull()

    answer(quote())
    await flush()
    expect(offer()).not.toBeNull()
  })

  it('an answer that never came leaves the offer, also while it is asked again', async () => {
    harness.previewPurchase.mockRejectedValueOnce(new Error('offline'))
    let answer: (value: unknown) => void = () => {}
    harness.previewPurchase.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await mount(practice())
    expect(offer()).not.toBeNull()

    await returnToPage()
    expect(harness.previewPurchase).toHaveBeenCalledTimes(2)
    expect(offer()).not.toBeNull()

    answer(quote('school-1'))
    await flush()
    expect(offer()).toBeNull()
  })

  it('a failed re-read keeps the answer held', async () => {
    harness.previewPurchase.mockResolvedValueOnce(quote('school-1'))
    harness.previewPurchase.mockRejectedValue(new Error('offline'))
    await mount(practice())

    await returnToPage()
    expect(harness.previewPurchase).toHaveBeenCalledTimes(2)
    expect(offer()).toBeNull()
  })

  it('the company started paying meanwhile: the window refuses, the offer leaves', async () => {
    await mount(practice())
    harness.previewPurchase.mockResolvedValue(quote('school-1'))
    harness.buyPackage.mockRejectedValue(new ApiResponseError(409, 'raw', 'company_pays'))

    offer()?.click()
    await flush()
    document.querySelector<HTMLElement>('[data-testid="package-buy"]')?.click()
    await flush()

    expect(offer()).toBeNull()
    // The window outlives the offer: the refusal is read in it.
    expect(document.querySelector('[data-testid="package-problem"]')?.textContent).toContain(
      'Эти сессии оплачивает ваша компания',
    )
  })
})

describe('PracticePackages on a booked practice (FE-563)', () => {
  const own = { school_id: 's1' }
  const company = (session_limit: number | null, school_id = 's1') => ({
    school_id,
    session_limit,
  })
  /** Three paid for, `booked` of them taken and not yet held. */
  const threePack = (booked: number, overrides: Partial<PackageResponse> = {}): PackageResponse =>
    pack({
      sessions_bought: 3,
      sessions_available: 3 - booked,
      sessions_booked: booked,
      sessions_left: 3,
      ...overrides,
    })

  it('a free session is left: no offer, the remainder stays', async () => {
    harness.getMyPackages.mockResolvedValue([threePack(2)])
    await mount(practice(), true)
    expect(rows()).toHaveLength(1)
    expect(offer()).toBeNull()
  })

  it('every session of the package is taken: the next package is offered', async () => {
    harness.getMyPackages.mockResolvedValue([threePack(3)])
    await mount(practice(), true)
    expect(rows()).toHaveLength(1)
    expect(offer()).not.toBeNull()
  })

  it.each([
    ['used up', pack({ sessions_available: 0, sessions_booked: 0, sessions_left: 0 })],
    [
      'returned by an admin',
      pack({ status: 'refunded', sessions_available: 0, sessions_booked: 0, sessions_left: 0 }),
    ],
  ])('a package %s: a new one is offered', async (_name, held) => {
    harness.getMyPackages.mockResolvedValue([held])
    await mount(practice(), true)
    expect(offer()).not.toBeNull()
  })

  it('a free session in any package of this master and price hides the offer', async () => {
    harness.getMyPackages.mockResolvedValue([threePack(3), pack({ id: 'k2' })])
    await mount(practice(), true)
    expect(offer()).toBeNull()
  })

  it.each([
    ['another master', { master_id: 'm2' }],
    ['another price', { price_cents: 2000 }],
  ])('a package of %s was never one for this practice', async (_name, overrides) => {
    harness.getMyPackages.mockResolvedValue([threePack(3, overrides)])
    await mount(practice(), true)
    expect(offer()).toBeNull()
  })

  it('a cancellation that frees a session takes the offer away again', async () => {
    harness.getMyPackages.mockResolvedValueOnce([threePack(3)])
    harness.getMyPackages.mockResolvedValue([threePack(2)])
    await mount(practice(), true)
    expect(offer()).not.toBeNull()

    await returnToPage()
    expect(offer()).toBeNull()
  })

  it('the company pays the next session: no offer beside a used up package', async () => {
    harness.previewPurchase.mockResolvedValue(quote('s1'))
    harness.getMyPackages.mockResolvedValue([threePack(3)])
    await mount(practice(own), true)
    expect(offer()).toBeNull()
  })

  it('the server names a package that would pay: no offer', async () => {
    harness.previewPurchase.mockResolvedValue({ company_school_id: null, package_id: 'k2' })
    harness.getMyPackages.mockResolvedValue([threePack(3)])
    await mount(practice(), true)
    expect(offer()).toBeNull()
  })

  it('the company limit is used up: the offer stands', async () => {
    harness.getMyCompanySessions.mockResolvedValue([company(3)])
    await mount(practice(own), true)
    expect(offer()).not.toBeNull()
  })

  it.each([
    ['no package and no company', []],
    ['a company paying events alone', [company(0)]],
    ['a company with no limit', [company(null)]],
    ['a limit in another company', [company(3, 's2')]],
  ])('a first purchase, %s: no offer and no empty block', async (_name, companies) => {
    harness.getMyCompanySessions.mockResolvedValue(companies)
    await mount(practice(own), true)
    expect(offer()).toBeNull()
    expect(document.querySelector('.practice-packages')).toBeNull()
  })

  it.each([
    ['the packages', harness.getMyPackages],
    ['who pays', harness.previewPurchase],
  ])('%s not answered or failed: no offer', async (_name, read) => {
    harness.getMyCompanySessions.mockResolvedValue([company(3)])
    read.mockReturnValue(new Promise(() => {}))
    await mount(practice(own), true)
    expect(offer()).toBeNull()
    app?.unmount()
    document.body.innerHTML = ''

    read.mockRejectedValue(new Error('offline'))
    await mount(practice(own), true)
    expect(offer()).toBeNull()
  })

  it('a booked session of a company asks for the limit', async () => {
    await mount(practice(own), true)
    expect(harness.getMyCompanySessions).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a free practice', { ...own, is_free: true }],
    ['the viewer’s own practice', { ...own, master_id: 'me' }],
    ['a started practice', { ...own, scheduled_at: '2020-01-01T00:00:00Z' }],
    ['a cancelled practice', { ...own, status: 'cancelled' as const }],
    ['a practice of no school', {}],
  ])('%s: the limit is not asked for', async (_name, overrides) => {
    await mount(practice(overrides), true)
    expect(harness.getMyCompanySessions).not.toHaveBeenCalled()
  })

  it('the company list failed and no package is held: no offer', async () => {
    harness.getMyCompanySessions.mockRejectedValue(new Error('offline'))
    await mount(practice(own), true)
    expect(offer()).toBeNull()
  })
})

describe('PracticePackages without the payments option', () => {
  beforeEach(() => applyInstanceConfig({ options: { payments: 'false' } }))
  afterEach(() => applyInstanceConfig(null))

  it('draws nothing and asks nothing', async () => {
    await mount(practice())
    expect(offer()).toBeNull()
    expect(harness.getMyPackages).not.toHaveBeenCalled()
    expect(harness.previewPurchase).not.toHaveBeenCalled()
  })
})
