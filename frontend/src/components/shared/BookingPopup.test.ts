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
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import type { PracticeResponse } from '@/api/types'

// Mutable harness state the mocked factories close over -- reset per test in
// beforeEach; the feature-gate tests flip both sides.
const harness = vi.hoisted(() => ({
  routerPush: vi.fn(),
  hasEnough: true,
  balanceCents: 0,
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  createRequest: vi.fn<(practiceId: string) => Promise<unknown>>(),
  purchasePractice: vi.fn<(practiceId: string, promoCode?: string) => Promise<unknown>>(() =>
    Promise.resolve({}),
  ),
  createBooking: vi.fn<(practiceId: string) => Promise<unknown>>(() => Promise.resolve({})),
  previewPurchase: vi.fn<(practiceId: string, promoCode?: string) => Promise<unknown>>(),
  getPractice: vi.fn<(id: string) => Promise<{ is_booked: boolean }>>(),
  bookingMade: vi.fn(),
  invalidateAfter: vi.fn(() => Promise.resolve()),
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

// The promo field is behind a constant that is off (utils/promoFlag.ts).
const promo = vi.hoisted(() => ({ on: false }))
vi.mock('@/utils/promoFlag', () => ({
  get PROMO_ENABLED() {
    return promo.on
  },
}))

vi.mock('@/api/oneOnOne', () => ({
  createOneOnOneRequest: harness.createRequest,
}))

vi.mock('@/api/bookings', () => ({
  purchasePractice: harness.purchasePractice,
  createBooking: harness.createBooking,
  previewPurchase: harness.previewPurchase,
}))

vi.mock('@/api/practices', () => ({ getPractice: harness.getPractice }))

// What it refreshes is composables/queries/invalidation.test.ts's business; which
// row the popup asks for is this file's.
vi.mock('@/composables/queries/invalidation', () => ({
  invalidateAfter: harness.invalidateAfter,
}))

// The purchase mutation (dependency, FE-166 step 1): what it refreshes is
// composables/queries/bookings.test.ts's business; the popup owns the choice
// of endpoint and the error mapping. mutateAsync passes through to the API.
vi.mock('@/composables/queries/bookings', () => ({
  useBookingMade: () => harness.bookingMade,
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
  useToast: () => ({
    error: harness.toastError,
    success: harness.toastSuccess,
    info: harness.toastInfo,
  }),
}))

vi.mock('@/stores/balance', () => ({
  useBalanceStore: () => ({
    hasEnough: () => harness.hasEnough,
    get balanceCents() {
      return harness.balanceCents
    },
    refresh: vi.fn(),
    formattedBalance: '100,00 €',
    currency: 'EUR',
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

  it('the promo code takes the 50 characters the backend takes (FE-550)', async () => {
    promo.on = true
    onTestFinished(() => {
      promo.on = false
    })
    mountPopup(practice({ is_free: false, price_cents: 5000 }))
    await flush()

    expect(document.querySelector('.popup__promo-input')?.getAttribute('maxlength')).toBe('50')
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
      query: { practice_id: 'p1', amount_cents: '3200' },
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

describe('BookingPopup · a request for a one-on-one session (FE-446)', () => {
  const paid = { is_free: false, price_cents: 5000 }
  const sent = { id: 'r1', practice_id: 'p1', status: 'open', held_cents: 5000 }
  const emitted = { requested: vi.fn(), stale: vi.fn(), close: vi.fn() }

  function mountRequest(p: PracticeResponse): void {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () =>
        h(BookingPopup, {
          practice: p,
          open: true,
          request: true,
          onRequested: emitted.requested,
          onStale: emitted.stale,
          onClose: emitted.close,
        }),
    }).use(createTestI18n())
    if (pinia === null) throw new Error('pinia is not set up')
    app.use(pinia)
    app.mount(host)
  }

  async function press(label: string): Promise<void> {
    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === label,
    )
    expect(button, label).toBeDefined()
    button?.click()
    await flush()
  }

  function text(): string {
    return document.body.textContent ?? ''
  }

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    viewerZone = 'Europe/Berlin'
    harness.routerPush.mockClear()
    harness.purchasePractice.mockClear()
    harness.createBooking.mockClear()
    harness.toastError.mockClear()
    harness.hasEnough = true
    harness.balanceCents = 0
    harness.previewPurchase.mockReset().mockResolvedValue(quote())
    harness.createRequest.mockReset().mockResolvedValue(sent)
    emitted.requested.mockClear()
    emitted.stale.mockClear()
    emitted.close.mockClear()
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
    harness.balanceCents = 0
  })

  it('sends a request instead of booking and hands the answer to the screen', async () => {
    mountRequest(practice(paid))
    await flush()
    expect(text()).toContain('Запрос на запись')

    await press('Отправить запрос')

    expect(harness.createRequest).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.purchasePractice).not.toHaveBeenCalled()
    expect(harness.createBooking).not.toHaveBeenCalled()
    expect(emitted.requested).toHaveBeenCalledExactlyOnceWith(sent)
    expect(emitted.stale).not.toHaveBeenCalled()
  })

  it('says the balance is charged now when the balance pays', async () => {
    mountRequest(practice(paid))
    await flush()

    expect(text()).toContain(
      'Деньги спишутся сейчас. Если запрос отклонят, они вернутся на баланс.',
    )
  })

  it.each([
    ['a free session', {}, quote()],
    ['a package pays', paid, quote({ package_id: 'pkg1' })],
    ['the company pays', paid, quote({ company_school_id: 's1' })],
  ])('%s: nothing is said about a charge', async (_who, overrides, answer) => {
    harness.previewPurchase.mockResolvedValue(answer)
    mountRequest(practice(overrides))
    await flush()

    expect(text()).toContain('Место станет вашим, когда мастер подтвердит запись.')
    expect(text()).not.toContain('Деньги спишутся сейчас')
    expect(text()).toContain('Отправить запрос')
  })

  it('a short balance: the ordinary top-up, no request and no word of a charge', async () => {
    harness.hasEnough = false
    harness.balanceCents = 1800
    mountRequest(practice(paid))
    await flush()
    expect(text()).not.toContain('Деньги спишутся сейчас')

    await press('Пополнить баланс')

    expect(harness.routerPush).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1', amount_cents: '3200' },
    })
    expect(harness.createRequest).not.toHaveBeenCalled()
  })

  it('a balance the server finds short: to the top-up with what is missing', async () => {
    harness.balanceCents = 1800
    harness.createRequest.mockRejectedValue(
      new ApiResponseError(400, 'short', 'insufficient_balance'),
    )
    mountRequest(practice(paid))
    await flush()

    await press('Отправить запрос')

    expect(harness.routerPush).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1', amount_cents: '3200' },
    })
    expect(emitted.close).toHaveBeenCalled()
    expect(emitted.requested).not.toHaveBeenCalled()
  })

  it('the server finds it short but the balance covers the list price: no amount is named', async () => {
    harness.balanceCents = 9000
    harness.createRequest.mockRejectedValue(
      new ApiResponseError(400, 'short', 'insufficient_balance'),
    )
    mountRequest(practice(paid))
    await flush()

    await press('Отправить запрос')

    expect(harness.routerPush).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1' },
    })
  })

  it('a short balance on an instance without payments: the refusal is shown, no redirect', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    harness.createRequest.mockRejectedValue(
      new ApiResponseError(400, 'short', 'insufficient_balance'),
    )
    mountRequest(practice(paid))
    await flush()

    await press('Отправить запрос')

    expect(harness.routerPush).not.toHaveBeenCalled()
    expect(harness.toastError).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the session closed for requests', new ApiResponseError(409, 'closed', 'practice_not_open')],
    ['the session is no longer there', new ApiResponseError(404, 'gone', 'not_found')],
  ])('%s: says so, closes and asks the screen to read again', async (_what, refusal) => {
    harness.createRequest.mockRejectedValue(refusal)
    mountRequest(practice(paid))
    await flush()

    await press('Отправить запрос')

    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith('Запись уже закрыта')
    expect(emitted.close).toHaveBeenCalled()
    expect(emitted.stale).toHaveBeenCalledTimes(1)
    expect(emitted.requested).not.toHaveBeenCalled()
  })

  it('any other failure: an error, the popup stays and reads who pays again', async () => {
    harness.createRequest.mockRejectedValue(new Error('offline'))
    mountRequest(practice(paid))
    await flush()
    expect(harness.previewPurchase).toHaveBeenCalledTimes(1)

    await press('Отправить запрос')

    expect(harness.toastError).toHaveBeenCalledTimes(1)
    expect(harness.previewPurchase).toHaveBeenCalledTimes(2)
    expect(emitted.close).not.toHaveBeenCalled()
    expect(emitted.stale).not.toHaveBeenCalled()
    expect(text()).toContain('Отправить запрос')
  })

  it('a second tap while the request is on its way sends nothing', async () => {
    let answer: (value: unknown) => void = () => {}
    harness.createRequest.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    mountRequest(practice(paid))
    await flush()

    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === 'Отправить запрос',
    )
    button?.click()
    button?.click()
    await flush()

    expect(harness.createRequest).toHaveBeenCalledTimes(1)
    answer(sent)
    await flush()
    expect(emitted.requested).toHaveBeenCalledTimes(1)
  })

  it('without the flag the popup is the booking window it was', async () => {
    mountPopup(practice(paid))
    await flush()

    expect(text()).toContain('Оплатить')
    expect(document.querySelector('[data-testid="booking-request"]')).toBeNull()
    expect(text()).not.toContain('Запрос на запись')
  })
})

// The words of these states live in the brands' texts (brand-keys.json), so
// the test catalog renders their key paths.
describe('BookingPopup · a company pays, or has stopped paying (FE-387)', () => {
  const paid = { is_free: false, price_cents: 5000 }
  const company = quote({ amount_cents: 0, paid_cents: 0, company_school_id: 's1' })
  const DUE = 'user.screens.companyDue'

  function mount(props: Record<string, unknown> = {}): void {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () => h(BookingPopup, { practice: practice(paid), open: true, ...props }),
    }).use(createTestI18n())
    if (pinia === null) throw new Error('pinia is not set up')
    app.use(pinia)
    app.mount(host)
  }

  function buttonOf(label: string): HTMLButtonElement {
    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === label,
    )
    expect(button, label).toBeDefined()
    return button as HTMLButtonElement
  }

  /** A tap, then every answer it was waiting for: up to three reads in a row. */
  async function press(label: string): Promise<void> {
    buttonOf(label).click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await flush()
  }

  const text = (): string => document.body.textContent ?? ''
  const balanceRow = (): Element | null => document.querySelector('[data-testid="booking-balance"]')

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    viewerZone = 'Europe/Berlin'
    harness.routerPush.mockClear()
    harness.hasEnough = true
    harness.balanceCents = 9000
    harness.previewPurchase.mockReset().mockResolvedValue(company)
    harness.purchasePractice.mockReset().mockResolvedValue({ company_school_id: 's1' })
    harness.createRequest.mockReset().mockResolvedValue({})
    harness.getPractice.mockReset().mockResolvedValue({ is_booked: false })
    harness.bookingMade.mockClear()
    harness.invalidateAfter.mockClear()
    harness.toastSuccess.mockClear()
    harness.toastInfo.mockClear()
    harness.toastError.mockClear()
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
    harness.balanceCents = 0
    harness.hasEnough = true
  })

  it('the company still pays: asked again, then booked once', async () => {
    mount()
    await flush()

    await press('Записаться')

    expect(harness.previewPurchase).toHaveBeenCalledTimes(2)
    expect(harness.purchasePractice).toHaveBeenCalledExactlyOnceWith('p1', undefined)
    expect(harness.toastSuccess).toHaveBeenCalledTimes(1)
    expect(harness.toastInfo).not.toHaveBeenCalled()
  })

  it('the limit ran out in between: nothing is bought until the new total is confirmed', async () => {
    harness.previewPurchase.mockResolvedValueOnce(company).mockResolvedValue(quote())
    harness.purchasePractice.mockResolvedValue({ company_school_id: null, package_id: null })
    mount()
    await flush()

    await press('Записаться')

    expect(harness.purchasePractice).not.toHaveBeenCalled()
    expect(harness.toastInfo).toHaveBeenCalledExactlyOnceWith(`${DUE}.changed`)
    // The screen and the profile under the popup hold the old answer.
    expect(harness.invalidateAfter).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'companyCoverageLost',
    )
    expect(document.querySelector('.popup__total-value')?.textContent).toContain('50,00')
    expect(text()).toContain(`${DUE}.selfPays`)

    await press(`${DUE}.payFromBalance`)

    expect(harness.purchasePractice).toHaveBeenCalledExactlyOnceWith('p1', undefined)
  })

  it.each([
    ['the network drops', () => Promise.reject(new Error('offline'))],
    ['the answer is empty', () => Promise.resolve(null)],
  ])('%s on the second read: nothing is bought, the tap can be repeated', async (_how, fail) => {
    harness.previewPurchase.mockResolvedValueOnce(company).mockImplementationOnce(fail)
    mount()
    await flush()

    await press('Записаться')

    expect(harness.purchasePractice).not.toHaveBeenCalled()
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith('Ошибка при бронировании')

    await press('Записаться')

    expect(harness.purchasePractice).toHaveBeenCalledTimes(1)
  })

  it('a second tap while the price is read again books once', async () => {
    let answer: (value: unknown) => void = () => {}
    mount()
    await flush()
    harness.previewPurchase.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )

    const button = buttonOf('Записаться')
    button.click()
    button.click()
    await flush()
    answer(company)
    await flush()

    expect(harness.purchasePractice).toHaveBeenCalledTimes(1)
  })

  it('a retry after a lost answer hears "already booked", not a second charge', async () => {
    harness.previewPurchase.mockResolvedValue(quote())
    harness.purchasePractice
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new ApiResponseError(409, 'booked', 'conflict'))
    mount()
    await flush()

    await press('Оплатить')
    await press('Оплатить')

    expect(harness.purchasePractice).toHaveBeenCalledTimes(2)
    expect(harness.toastError.mock.calls.map((call) => call[0])).toEqual([
      'Ошибка при бронировании',
      'Вы уже записаны на эту практику',
    ])
    expect(harness.toastSuccess).not.toHaveBeenCalled()
    // The person's own money was to pay: no company preview to correct.
    expect(harness.getPractice).not.toHaveBeenCalled()
  })

  it('charged to the balance although the company was to pay: the toast says so', async () => {
    harness.purchasePractice.mockResolvedValue({ company_school_id: null, package_id: null })
    mount()
    await flush()

    await press('Записаться')

    expect(harness.toastInfo).toHaveBeenCalledExactlyOnceWith(`${DUE}.paidFromBalance`)
    expect(harness.toastSuccess).not.toHaveBeenCalled()
  })

  it('an empty purchase answer is a booking with no word of who paid', async () => {
    harness.purchasePractice.mockResolvedValue(null)
    mount()
    await flush()

    await press('Записаться')

    expect(harness.toastSuccess).toHaveBeenCalledTimes(1)
    expect(harness.toastInfo).not.toHaveBeenCalled()
  })

  it('a request is not sent either when the company stopped paying', async () => {
    harness.previewPurchase.mockResolvedValueOnce(company).mockResolvedValue(quote())
    mount({ request: true })
    await flush()

    await press('Отправить запрос')

    expect(harness.createRequest).not.toHaveBeenCalled()
    expect(text()).toContain(`${DUE}.selfPays`)
  })

  it('the limit is used up: the person pays, sees the balance and the price', async () => {
    harness.previewPurchase.mockResolvedValue(quote())
    mount({ companyLimitSpent: true })
    await flush()

    expect(text()).toContain(`${DUE}.selfPays`)
    expect(balanceRow()?.textContent).toContain('100,00 €')
    await press(`${DUE}.payFromBalance`)

    // Nothing to ask again: the company was not the payer.
    expect(harness.previewPurchase).toHaveBeenCalledTimes(1)
    expect(harness.purchasePractice).toHaveBeenCalledExactlyOnceWith('p1', undefined)
  })

  it('the limit is used up and the balance is short: the top-up, then nothing is booked', async () => {
    harness.previewPurchase.mockResolvedValue(quote())
    harness.hasEnough = false
    harness.balanceCents = 1000
    mount({ companyLimitSpent: true })
    await flush()

    expect(balanceRow()).toBeNull()
    await press('Пополнить баланс')

    expect(harness.routerPush).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1', amount_cents: '4000' },
    })
    expect(harness.purchasePractice).not.toHaveBeenCalled()
  })

  it('the limit is used up but no quote came: the popup says it does not know', async () => {
    harness.previewPurchase.mockRejectedValue(new Error('offline'))
    mount({ companyLimitSpent: true })
    await flush()

    expect(text()).toContain('Не удалось проверить, чем оплатится запись')
    expect(text()).not.toContain(`${DUE}.selfPays`)
    expect(balanceRow()).toBeNull()
  })

  it.each([
    ['a package pays', quote({ package_id: 'pkg1' })],
    ['the company pays after all', company],
  ])('the screen said the limit is used up, but %s: the quote wins', async (_who, answer) => {
    harness.previewPurchase.mockResolvedValue(answer)
    mount({ companyLimitSpent: true })
    await flush()

    expect(text()).not.toContain(`${DUE}.selfPays`)
    expect(balanceRow()).toBeNull()
  })

  // -- A lost answer: the booking may be made, the preview does not count it in --

  /** The popup with a switch for `open` and `practice`, and what it emits. */
  function mountLive() {
    const open = ref(true)
    const shown = ref(practice(paid))
    const purchased = vi.fn()
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () =>
        h(BookingPopup, { practice: shown.value, open: open.value, onPurchased: purchased }),
    }).use(createTestI18n())
    if (pinia === null) throw new Error('pinia is not set up')
    app.use(pinia)
    app.mount(host)
    return {
      purchased,
      async reopen(p: PracticeResponse = shown.value): Promise<void> {
        open.value = false
        await flush()
        shown.value = p
        open.value = true
        await flush()
      },
    }
  }

  /** The company pays up to the lost answer; after it the limit reads as used up. */
  function companyUntilTheLostAnswer(lost: unknown): void {
    harness.previewPurchase
      .mockResolvedValueOnce(company)
      .mockResolvedValueOnce(company)
      .mockResolvedValue(quote())
    harness.purchasePractice.mockRejectedValue(lost)
    // The last session of the limit and an empty balance: the worst case.
    harness.hasEnough = false
    harness.balanceCents = 0
  }

  function expectBooked(purchased: ReturnType<typeof vi.fn>): void {
    expect(purchased).toHaveBeenCalledTimes(1)
    expect(harness.toastSuccess).toHaveBeenCalledTimes(1)
    expect(harness.bookingMade).toHaveBeenCalledTimes(1)
    expect(harness.purchasePractice).toHaveBeenCalledTimes(1)
    expect(harness.routerPush).not.toHaveBeenCalled()
    expect(text()).not.toContain(`${DUE}.selfPays`)
  }

  it.each([
    ['the network drops', new ApiNetworkError()],
    ['the request times out', new ApiTimeoutError()],
    ['a gateway answers', new ApiResponseError(502, 'Bad gateway')],
  ])('%s after a company booking was made: it is told as booked', async (_how, lost) => {
    companyUntilTheLostAnswer(lost)
    harness.getPractice.mockResolvedValue({ is_booked: true })
    const popup = mountLive()
    await flush()

    await press('Записаться')

    expect(harness.getPractice).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.toastError).not.toHaveBeenCalled()
    expectBooked(popup.purchased)
  })

  it('the practice is unread too: the next tap finds the booking, no money is asked', async () => {
    companyUntilTheLostAnswer(new ApiNetworkError())
    harness.getPractice
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValue({ is_booked: true })
    const popup = mountLive()
    await flush()

    await press('Записаться')
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith('Ошибка при бронировании')
    expect(popup.purchased).not.toHaveBeenCalled()

    await press('Записаться')

    expectBooked(popup.purchased)
  })

  it('reopened after an unread practice: the tap finds the booking, not the top-up', async () => {
    companyUntilTheLostAnswer(new ApiNetworkError())
    harness.getPractice
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValue({ is_booked: true })
    const popup = mountLive()
    await flush()
    await press('Записаться')

    await popup.reopen()
    await press('Пополнить баланс')

    expectBooked(popup.purchased)
  })

  it('still unread on the next tap: nothing is sent and nothing is asked for', async () => {
    companyUntilTheLostAnswer(new ApiNetworkError())
    harness.getPractice.mockRejectedValue(new ApiNetworkError())
    const popup = mountLive()
    await flush()
    await press('Записаться')

    await popup.reopen()
    await press('Пополнить баланс')

    expect(harness.routerPush).not.toHaveBeenCalled()
    expect(harness.purchasePractice).toHaveBeenCalledTimes(1)
    expect(harness.toastError).toHaveBeenCalledTimes(2)
    expect(buttonOf('Пополнить баланс').disabled).toBe(false)
  })

  it('a lost answer that booked nothing: the tap can be repeated', async () => {
    harness.purchasePractice.mockRejectedValueOnce(new ApiNetworkError())
    mount()
    await flush()

    await press('Записаться')
    expect(harness.toastError).toHaveBeenCalledExactlyOnceWith('Ошибка при бронировании')
    await press('Записаться')

    expect(harness.purchasePractice).toHaveBeenCalledTimes(2)
    expect(harness.toastSuccess).toHaveBeenCalledTimes(1)
  })

  it('a refusal is an answer: the practice is not read', async () => {
    harness.purchasePractice.mockRejectedValue(new ApiResponseError(409, 'booked', 'conflict'))
    mount()
    await flush()

    await press('Записаться')

    expect(harness.getPractice).not.toHaveBeenCalled()
  })

  it('booked elsewhere while the popup was open: no price is asked', async () => {
    harness.previewPurchase.mockResolvedValueOnce(company).mockResolvedValue(quote())
    harness.getPractice.mockResolvedValue({ is_booked: true })
    const popup = mountLive()
    await flush()

    await press('Записаться')

    expect(popup.purchased).toHaveBeenCalledTimes(1)
    expect(harness.purchasePractice).not.toHaveBeenCalled()
    expect(harness.toastInfo).not.toHaveBeenCalled()
  })

  it('opened again for another practice: its own price is not called a limit overrun', async () => {
    harness.previewPurchase.mockResolvedValueOnce(company).mockResolvedValue(quote())
    const popup = mountLive()
    await flush()
    await press('Записаться')
    expect(text()).toContain(`${DUE}.selfPays`)

    await popup.reopen(practice({ ...paid, id: 'p2' }))

    expect(text()).not.toContain(`${DUE}.selfPays`)
    expect(balanceRow()).toBeNull()
    expect(buttonOf('Оплатить').disabled).toBe(false)
  })
})

describe('BookingPopup · opened again after a top-up (FE-561)', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    harness.hasEnough = true
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
  })

  it.each([
    ['a booking', false, true, 'Вы ещё не записаны — подтвердите запись'],
    ['a request', true, true, 'Заявка ещё не отправлена'],
    ['still short', false, false, 'Вы ещё не записаны.'],
    ['a request still short', true, false, 'Вы ещё не записаны.'],
  ])('%s: says what was credited and what is still ahead', async (_what, request, enough, next) => {
    harness.hasEnough = enough
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({
      render: () =>
        h(BookingPopup, {
          practice: practice({ is_free: false, price_cents: 5000 }),
          open: true,
          request,
          toppedUpCents: 3200,
        }),
    }).use(createTestI18n())
    if (pinia === null) throw new Error('pinia is not set up')
    app.use(pinia)
    app.mount(host)
    await flush()

    const notice = document.querySelector('[data-testid="booking-topped-up"]')?.textContent ?? ''
    expect(notice).toContain('32,00')
    expect(notice).toContain('100,00')
    expect(notice).toContain(next)
    // Nothing to confirm while the money does not cover the price.
    if (!enough) expect(notice).not.toMatch(/подтвердите|отправьте/)
  })
})
