// =============================================================================
// VELO Frontend -- BookingPopup Component Tests (FE-52)
// =============================================================================
//
// [FE-52] The booking summary's date must render in the VIEWER's own profile
// timezone (useViewerTimezone, the F5 "profile decides" decision -- same as
// the calendar cards and the bookings list), NOT in the practice's own
// timezone: a Berlin viewer booking a Yekaterinburg-mastered practice was
// shown the MASTER's wall clock. The instant (scheduled_at) and the
// practice's timezone are untouched -- only the rendering zone moves.
//
// Pattern: useViewerTimezone is mocked to a MUTABLE zone (two-zone cases);
// the balance store and router are dependencies, mocked wholesale.
// Assertions are literals with the zone math in comments (house style).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import BookingPopup from '@/components/shared/BookingPopup.vue'
import { applyInstanceConfig } from '@/platform/instance'
import type { PracticeResponse } from '@/api/types'

// Mutable harness state the mocked factories close over -- reset per test in
// beforeEach; the feature-gate tests flip both sides.
const harness = vi.hoisted(() => ({
  routerPush: vi.fn(),
  hasEnough: true,
  balanceCents: 0,
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  purchasePractice: vi.fn<(practiceId: string, promoCode?: string) => Promise<unknown>>(() =>
    Promise.resolve({}),
  ),
  createBooking: vi.fn<(practiceId: string) => Promise<unknown>>(() => Promise.resolve({})),
  previewPurchase: vi.fn<(practiceId: string, promoCode?: string) => Promise<unknown>>(),
}))

/** `POST /practices/{id}/preview-purchase` for a 50 € practice paid from the balance. */
function quote(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    practice_id: 'p1',
    amount_cents: 5000,
    discount_cents: 0,
    paid_cents: 5000,
    currency: 'EUR',
    package_id: null,
    company_school_id: null,
    ...overrides,
  }
}

vi.mock('@/api/bookings', () => ({
  purchasePractice: harness.purchasePractice,
  createBooking: harness.createBooking,
  previewPurchase: harness.previewPurchase,
}))

// The purchase mutation (dependency, FE-166 step 1): what it refreshes is
// composables/queries/bookings.test.ts's business; the popup owns the choice
// of endpoint and the error mapping. mutateAsync passes through to the API.
vi.mock('@/composables/queries/bookings', () => ({
  usePurchaseBooking: () => ({
    mutateAsync: ({
      practiceId,
      promoCode,
      viaPurchase,
    }: {
      practiceId: string
      promoCode?: string
      viaPurchase: boolean
    }) =>
      viaPurchase
        ? harness.purchasePractice(practiceId, promoCode)
        : harness.createBooking(practiceId),
  }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: harness.routerPush, back: vi.fn() }),
}))

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: harness.toastSuccess, info: harness.toastInfo }),
}))

vi.mock('@/stores/balance', () => ({
  useBalanceStore: () => ({
    hasEnough: () => harness.hasEnough,
    get balanceCents() {
      return harness.balanceCents
    },
    refresh: vi.fn(),
    formattedBalance: '100,00 €',
  }),
}))

// MUTABLE viewer zone -- each test pins the pair it asserts (undefined =
// the no-profile contract case).
let viewerZone: string | undefined = 'Europe/Berlin'
vi.mock('@/composables/useViewerTimezone', async () => {
  const { computed } = await import('vue')
  return { useViewerTimezone: () => computed(() => viewerZone) }
})

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    title: 'Утренняя медитация',
    description: null,
    scheduled_at: '2026-07-22T10:00:00Z',
    duration_minutes: 60,
    // The MASTER's zone (Yekaterinburg, UTC+5) -- deliberately unlike the
    // viewer's; this is the FE-52 regression shape.
    timezone: 'Asia/Yekaterinburg',
    master_id: 'm1',
    master_name: 'Мастер',
    direction: null,
    difficulty: null,
    practice_type: 'live',
    status: 'scheduled',
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    max_participants: 10,
    current_participants: 3,
    ...overrides,
  } as PracticeResponse
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia | null = null

function mountPopup(p: PracticeResponse): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(BookingPopup, { practice: p, open: true }) }).use(
    createTestI18n(),
  )
  if (pinia === null) throw new Error('pinia is not set up')
  app.use(pinia)
  app.mount(host)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

describe('BookingPopup · [FE-52] viewer-timezone date', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    viewerZone = 'Europe/Berlin'
    harness.routerPush.mockClear()
    harness.hasEnough = true
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    app?.unmount()
    host?.remove()
    app = null
    host = null
  })

  it('renders the date in the VIEWER zone, not the master zone (same calendar day)', async () => {
    // 10:00 UTC -> 12:00 Europe/Berlin (CEST, July) vs 15:00 Asia/Yekaterinburg.
    mountPopup(practice())
    await flush()
    const text = document.body.textContent ?? ''
    expect(text).toContain('22 июля')
    expect(text).toContain('12:00')
    expect(text).not.toContain('15:00')
  })

  it('the calendar DAY follows the viewer zone when the zones disagree on the date', async () => {
    // 23:30 UTC -> 19:30 on July 22 in America/New_York (EDT) -- but 04:30
    // on July 23 in the master's Asia/Yekaterinburg. The popup must show
    // the VIEWER's day, not the master's.
    viewerZone = 'America/New_York'
    mountPopup(practice({ scheduled_at: '2026-07-22T23:30:00Z' }))
    await flush()
    const text = document.body.textContent ?? ''
    expect(text).toContain('22 июля')
    expect(text).toContain('19:30')
    expect(text).not.toContain('23 июля')
    expect(text).not.toContain('04:30')
  })

  it('no viewer profile zone -> formatDate neutral default (UTC), never the master zone', async () => {
    // useViewerTimezone's contract: undefined when unauthenticated -> the
    // format helpers apply their own neutral default. The master zone must
    // not leak in through that path either.
    viewerZone = undefined
    mountPopup(practice())
    await flush()
    const text = document.body.textContent ?? ''
    // 10:00 UTC rendered as 10:00 (neutral default), not 15:00 (master).
    expect(text).toContain('10:00')
    expect(text).not.toContain('15:00')
  })
})

describe('BookingPopup · feature gates (tz-whitelabel §4)', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    viewerZone = 'Europe/Berlin'
    harness.routerPush.mockClear()
    harness.hasEnough = true
    harness.previewPurchase.mockReset()
    harness.previewPurchase.mockImplementation(() => Promise.resolve(quote()))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    app?.unmount()
    host?.remove()
    app = null
    host = null
  })

  it('an edition WITH payments: insufficient balance -> the topup CTA (control)', async () => {
    harness.hasEnough = false
    mountPopup(practice({ is_free: false, price_cents: 5000 }))
    await flush()
    expect(document.body.textContent).toContain('Пополнить баланс')
  })

  it('the topup CTA sends the shortfall to the top-up screen (FE-379)', async () => {
    harness.hasEnough = false
    harness.balanceCents = 1800
    onTestFinished(() => {
      harness.balanceCents = 0
    })
    mountPopup(practice({ is_free: false, price_cents: 5000 }))
    await flush()
    for (const button of Array.from(document.querySelectorAll('button'))) {
      if ((button.textContent ?? '').includes('Пополнить баланс')) button.click()
    }
    await flush()
    expect(harness.routerPush).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { amount_cents: '3200' },
    })
  })

  it('the payments option OFF: the CTA falls back to «Оплатить», never the dead redirect', async () => {
    harness.hasEnough = false
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    mountPopup(practice({ is_free: false, price_cents: 5000 }))
    await flush()
    // The preview route is closed with the option off: nothing is quoted.
    expect(harness.previewPurchase).not.toHaveBeenCalled()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Оплатить')
    expect(text).not.toContain('Пополнить баланс')
    // The redirect guard and the label share one condition (topupAvailable):
    // exercising the CTA proves the insufficient-balance tap cannot navigate
    // into the unregistered route.
    for (const button of Array.from(document.querySelectorAll('button'))) {
      if ((button.textContent ?? '').trim() === 'Оплатить') button.click()
    }
    await flush()
    expect(harness.routerPush).not.toHaveBeenCalled()
  })

  // FE-151: the purchase router is closed with the payments option off
  // (BE-182); the bookings router runs the same service and stays open.
  it('the payments option OFF: a free practice books through POST /bookings', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    harness.purchasePractice.mockClear()
    harness.createBooking.mockClear()
    mountPopup(practice({ is_free: true, price_cents: 0 }))
    await flush()
    for (const button of Array.from(document.querySelectorAll('button'))) {
      if ((button.textContent ?? '').trim() === 'Записаться') button.click()
    }
    await flush()
    expect(harness.createBooking).toHaveBeenCalledWith('p1')
    expect(harness.purchasePractice).not.toHaveBeenCalled()
  })

  it('the payments option ON (golden): the booking is a purchase, as before', async () => {
    harness.purchasePractice.mockClear()
    harness.createBooking.mockClear()
    mountPopup(practice({ is_free: true, price_cents: 0 }))
    await flush()
    for (const button of Array.from(document.querySelectorAll('button'))) {
      if ((button.textContent ?? '').trim() === 'Записаться') button.click()
    }
    await flush()
    expect(harness.purchasePractice).toHaveBeenCalledWith('p1', undefined)
    expect(harness.createBooking).not.toHaveBeenCalled()
  })
})

describe('BookingPopup · who pays (FE-437)', () => {
  const paid = { is_free: false, price_cents: 5000 }

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    viewerZone = 'Europe/Berlin'
    harness.routerPush.mockClear()
    harness.purchasePractice.mockClear()
    // The balance is empty: only a package or the company can carry the booking.
    harness.hasEnough = false
    harness.previewPurchase.mockReset()
    harness.toastSuccess.mockClear()
    harness.toastInfo.mockClear()
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
  })

  function press(label: string): void {
    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === label,
    )
    expect(button, label).toBeDefined()
    button?.click()
  }

  it('a package pays: it says so and books, with no top-up on the way', async () => {
    harness.previewPurchase.mockResolvedValue(quote({ package_id: 'pkg1' }))
    mountPopup(practice(paid))
    await flush()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Оплатит пакет сессий')
    expect(text).not.toContain('Недостаточно средств')
    press('Записаться из пакета')
    await flush()
    expect(harness.purchasePractice).toHaveBeenCalledWith('p1', undefined)
    expect(harness.routerPush).not.toHaveBeenCalled()
  })

  it('the company pays: a plain sign-up, with no top-up on the way', async () => {
    harness.previewPurchase.mockResolvedValue(
      quote({ amount_cents: 0, paid_cents: 0, company_school_id: 's1' }),
    )
    mountPopup(practice(paid))
    await flush()
    expect(document.body.textContent).toContain('оплачивает ваша компания')
    press('Записаться')
    await flush()
    expect(harness.purchasePractice).toHaveBeenCalledWith('p1', undefined)
    expect(harness.routerPush).not.toHaveBeenCalled()
  })

  it('no quote: it says it does not know and leaves the decision to the purchase', async () => {
    harness.previewPurchase.mockRejectedValue(new Error('offline'))
    mountPopup(practice(paid))
    await flush()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Не удалось проверить, чем оплатится запись')
    expect(text).not.toContain('Недостаточно средств')
    press('Оплатить')
    await flush()
    expect(harness.purchasePractice).toHaveBeenCalledWith('p1', undefined)
    expect(harness.routerPush).not.toHaveBeenCalled()
  })

  it.each([
    ['from the package', { package_id: 'pkg1' }, false],
    ['from the balance: the package got used up in between', { package_id: null }, true],
  ])('a promised package, paid %s', async (_name, answer, fromBalance) => {
    harness.previewPurchase.mockResolvedValue(quote({ package_id: 'pkg1' }))
    harness.purchasePractice.mockResolvedValueOnce({ company_school_id: null, ...answer })
    mountPopup(practice(paid))
    await flush()
    press('Записаться из пакета')
    await flush()

    const told = fromBalance ? harness.toastInfo : harness.toastSuccess
    const silent = fromBalance ? harness.toastSuccess : harness.toastInfo
    expect(told).toHaveBeenCalledTimes(1)
    expect(silent).not.toHaveBeenCalled()
  })

  it('a quote that answers after the popup was reopened is dropped', async () => {
    const answers: Array<(value: unknown) => void> = []
    harness.previewPurchase.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    )
    const open = ref(true)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () => h(BookingPopup, { practice: practice(paid), open: open.value }),
    })
      .use(createTestI18n())
      .use(pinia as Pinia)
    app.mount(host)
    await flush()
    open.value = false
    await flush()
    open.value = true
    await flush()
    expect(answers).toHaveLength(2)

    answers[1]?.(quote({ package_id: 'pkg1' }))
    await flush()
    answers[0]?.(quote({ amount_cents: 0, paid_cents: 0, company_school_id: 's1' }))
    await flush()

    const text = document.body.textContent ?? ''
    expect(text).toContain('Оплатит пакет сессий')
    expect(text).not.toContain('оплачивает ваша компания')
  })

  it('nothing to quote for a free practice', async () => {
    mountPopup(practice())
    await flush()
    expect(harness.previewPurchase).not.toHaveBeenCalled()
  })
})
