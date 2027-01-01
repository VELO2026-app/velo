// =============================================================================
// VELO Frontend -- WaitlistConfirmView tests (Links, 3 October)
// =============================================================================
//
// The spot-freed screen (lead line i18n:user.screens.waitlistConfirm.leadLine):
// the entry from GET /waitlist/me by id,
// the confirm CTA (i18n:user.screens.waitlistConfirm.confirm.cta)
// -> POST /waitlist/{id}/confirm -> the practice page;
// every other state says what it is. A 400 does not say which case it was,
// so the screen re-reads the entry and shows its state.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { readBookingTopup, saveBookingTopup } from '@/composables/bookingTopup'
import WaitlistConfirmView from '@/views/user/WaitlistConfirmView.vue'
import * as waitlistApi from '@/api/waitlist'
import * as bookingsApi from '@/api/bookings'
import * as practicesApi from '@/api/practices'
import { applyInstanceConfig } from '@/platform/instance'
import { ApiResponseError } from '@/api/client'
import type {
  PaginatedWaitlistResponse,
  WaitlistStatus,
  WaitlistWithPracticeResponse,
} from '@/api/types'

vi.mock('@/api/waitlist')
vi.mock('@/api/bookings')
vi.mock('@/api/practices')

// Which row the screen asks to refresh is this file's; what a row refreshes is
// composables/queries/invalidation.test.ts's.
const invalidateAfter = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const bookingMade = vi.hoisted(() => vi.fn())
vi.mock('@/composables/queries/invalidation', () => ({ invalidateAfter }))

const confirmVars = vi.hoisted((): Array<{ waitlistId: string }> => [])

// The confirm mutation (dependency, FE-166 step 1): what it refreshes is
// composables/queries/bookings.test.ts's business; this screen owns the call,
// the states and the toasts. mutateAsync passes through to the mocked API.
vi.mock('@/composables/queries/bookings', async () => {
  const api = await import('@/api/waitlist')
  return {
    useBookingMade: () => bookingMade,
    useConfirmWaitlist: () => ({
      mutateAsync: (vars: { waitlistId: string }) => {
        confirmVars.push(vars)
        return api.confirmWaitlist(vars.waitlistId)
      },
    }),
  }
})

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
const current = { value: { meta: {} as { alone?: boolean } } }
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace, currentRoute: current }),
  useRoute: () => ({ params: { id: 'w1' } }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

const HOUR = 3600 * 1000

function entry(
  overrides: Partial<WaitlistWithPracticeResponse> = {},
): WaitlistWithPracticeResponse {
  return {
    id: 'w1',
    practice_id: 'p1',
    user_id: 'u1',
    position: 1,
    status: 'notified',
    joined_at: '2026-10-01T10:00:00Z',
    notified_at: new Date(Date.now() - HOUR).toISOString(),
    expires_at: new Date(Date.now() + HOUR).toISOString(),
    created_at: '2026-10-01T10:00:00Z',
    updated_at: null,
    practice: {
      id: 'p1',
      title: 'Утренняя медитация',
      scheduled_at: '2026-10-05T07:00:00Z',
      timezone: 'Europe/Berlin',
      master_name: 'Анна',
    },
    ...overrides,
  } as WaitlistWithPracticeResponse
}

/** `POST /practices/{id}/preview-purchase` for a 15 € practice paid from the balance. */
function quote(overrides: Record<string, unknown> = {}) {
  return {
    practice_id: 'p1',
    amount_cents: 1500,
    discount_cents: 0,
    paid_cents: 1500,
    currency: 'EUR',
    package_id: null,
    company_school_id: null,
    ...overrides,
  }
}

const payer = (): string =>
  host?.querySelector('[data-testid="waitlist-payer"]')?.textContent?.trim() ?? ''

function page(items: WaitlistWithPracticeResponse[]): PaginatedWaitlistResponse {
  return { items, total: items.length, limit: 100, offset: 0 }
}

let app: App | null = null
let host: HTMLElement | null = null

/** The viewer's profile timezone (useViewerTimezone); null -- no signed-in user. */
let viewerTz: string | null = null
/** The viewer's balance (the profile's balance_cents); null -- no signed-in user. */
let balanceCents: number | null = null

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(WaitlistConfirmView).use(createTestI18n())
  const pinia = createPinia()
  app.use(pinia)
  setActivePinia(pinia)
  if (viewerTz !== null || balanceCents !== null) {
    useAuthStore().user = {
      id: 'u1',
      timezone: viewerTz ?? 'UTC',
      balance_cents: balanceCents ?? 0,
    } as never
  }
  app.mount(host)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function buttonWith(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

beforeEach(() => {
  viewerTz = null
  balanceCents = null
  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  vi.mocked(waitlistApi.getMyWaitlist)
    .mockReset()
    .mockResolvedValue(page([entry()]))
  vi.mocked(waitlistApi.confirmWaitlist)
    .mockReset()
    .mockResolvedValue({
      waitlist_entry: entry({ status: 'converted' }),
      booking_id: 'b1',
    } as never)
  vi.mocked(bookingsApi.previewPurchase).mockReset().mockResolvedValue(quote())
  vi.mocked(practicesApi.getPractice)
    .mockReset()
    .mockResolvedValue({ is_booked: false } as never)
  invalidateAfter.mockClear()
  bookingMade.mockClear()
  localStorage.clear()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('WaitlistConfirmView', () => {
  it('shows the practice and the deadline; «Подтвердить место» confirms THAT entry, then the practice', async () => {
    mount()
    await flush()

    expect(text()).toContain('Утренняя медитация')
    expect(text()).toContain('Подтвердите участие до')
    buttonWith('Подтвердить место')?.click()
    await flush()

    expect(waitlistApi.confirmWaitlist).toHaveBeenCalledWith('w1')
    expect(confirmVars.at(-1)).toEqual({ waitlistId: 'w1' })
    expect(toastSuccess).toHaveBeenCalledWith('Место подтверждено')
    expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
  })

  it('a deadline already passed says so honestly, with no confirm button', async () => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(
      page([entry({ expires_at: new Date(Date.now() - HOUR).toISOString() })]),
    )
    mount()
    await flush()

    expect(text()).toContain('Срок подтверждения истёк')
    expect(buttonWith('Подтвердить место')).toBeUndefined()
    buttonWith('Открыть практику')?.click()
    expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
  })

  it.each([
    ['expired', 'Срок подтверждения истёк'],
    ['converted', 'Место уже подтверждено'],
    ['waiting', 'Вы в очереди'],
  ] as const)('status %s -> its own text and the practice link', async (status, phrase) => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([entry({ status })]))
    mount()
    await flush()

    expect(text()).toContain(phrase)
    expect(buttonWith('Подтвердить место')).toBeUndefined()
    expect(buttonWith('Открыть практику')).toBeDefined()
  })

  it('a status the screen does not know -> the unavailable text, no confirm', async () => {
    // A newer backend may add a status; the paragraph must not come out empty.
    const unknown = 'archived' as unknown as WaitlistStatus
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([entry({ status: unknown })]))
    mount()
    await flush()

    expect(text()).toContain('Запись больше недоступна.')
    expect(buttonWith('Подтвердить место')).toBeUndefined()
  })

  it('no such entry -> «Запись не найдена», no confirm', async () => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([entry({ id: 'other' })]))
    mount()
    await flush()

    expect(text()).toContain('Запись не найдена')
    expect(buttonWith('Подтвердить место')).toBeUndefined()
  })

  it('load failing -> a load error with Retry, not «Запись не найдена»; Retry recovers (FE-242)', async () => {
    vi.mocked(waitlistApi.getMyWaitlist)
      .mockRejectedValueOnce(new TypeError('net'))
      .mockResolvedValueOnce(page([entry()]))
    mount()
    await flush()

    expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
    expect(text()).not.toContain('Запись не найдена')
    buttonWith('Повторить')?.click()
    await flush()

    expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
    expect(buttonWith('Подтвердить место')).toBeDefined()
  })

  it('confirm 400 -> the entry is re-read and shows what happened (here: expired)', async () => {
    vi.mocked(waitlistApi.getMyWaitlist)
      .mockResolvedValueOnce(page([entry()]))
      .mockResolvedValueOnce(page([entry({ status: 'expired' })]))
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(
      new ApiResponseError(400, 'Waitlist offer has expired', 'bad_request'),
    )
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()

    expect(waitlistApi.getMyWaitlist).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Срок подтверждения истёк')
    expect(push).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('confirm 400 insufficient_balance -> says the balance is short and leads to the top-up with the shortfall (FE-471)', async () => {
    // The quote says 15 € from the balance; the balance holds 5 €.
    balanceCents = 500
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(
      new ApiResponseError(400, 'Insufficient balance', 'insufficient_balance'),
    )
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()

    const alert = host?.querySelector('[data-testid="waitlist-short"]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent).toContain('не хватает денег')
    // The hold is still the person's: no re-read, the confirm button stays.
    expect(waitlistApi.getMyWaitlist).toHaveBeenCalledTimes(1)
    expect(buttonWith('Подтвердить место')).toBeDefined()
    expect(push).not.toHaveBeenCalled()

    buttonWith('Пополнить баланс')?.click()
    expect(push).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1', waitlist_id: 'w1', amount_cents: '1000' },
    })
  })

  it.each([
    [
      'no quote came',
      () => vi.mocked(bookingsApi.previewPurchase).mockRejectedValue(new Error('x')),
    ],
    [
      'the quote says a package pays',
      () => vi.mocked(bookingsApi.previewPurchase).mockResolvedValue(quote({ package_id: 'k1' })),
    ],
  ])('insufficient_balance when %s: the top-up opens with no amount', async (_what, arrange) => {
    balanceCents = 500
    arrange()
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(
      new ApiResponseError(400, 'Insufficient balance', 'insufficient_balance'),
    )
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()

    buttonWith('Пополнить баланс')?.click()
    expect(push).toHaveBeenCalledWith({
      name: 'user-topup',
      query: { practice_id: 'p1', waitlist_id: 'w1' },
    })
  })

  it('insufficient_balance with the payments option off: the words without a call to top up, no button', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(
      new ApiResponseError(400, 'Insufficient balance', 'insufficient_balance'),
    )
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()

    const alert = host?.querySelector('[data-testid="waitlist-short"]')?.textContent ?? ''
    expect(alert).toContain('не хватает денег')
    expect(alert).not.toContain('Пополните')
    expect(buttonWith('Пополнить баланс')).toBeUndefined()
  })

  it('a second press clears the shortfall line (FE-471)', async () => {
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(
      new ApiResponseError(400, 'Insufficient balance', 'insufficient_balance'),
    )
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()
    expect(host?.querySelector('[data-testid="waitlist-short"]')).not.toBeNull()

    buttonWith('Подтвердить место')?.click()
    await flush()
    expect(host?.querySelector('[data-testid="waitlist-short"]')).toBeNull()
    expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
  })

  it("times are the viewer's: the practice and the deadline in the profile timezone (FE-471)", async () => {
    // 07:00 UTC is 09:00 in Berlin (the practice's own zone) and 16:00 in Tokyo.
    viewerTz = 'Asia/Tokyo'
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(
      page([entry({ expires_at: '2099-10-05T07:00:00Z' })]),
    )
    mount()
    await flush()

    const meta = host?.querySelector('.waitlist-confirm__meta')?.textContent ?? ''
    const deadline = host?.querySelector('.waitlist-confirm__lead b')?.textContent ?? ''
    expect(meta).toContain('16:00')
    expect(meta).not.toContain('09:00')
    expect(deadline).toContain('16:00')
    expect(deadline).not.toContain('09:00')
  })

  it('confirm failing otherwise -> the error toast, the button stays, no navigation', async () => {
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(new TypeError('net'))
    mount()
    await flush()
    buttonWith('Подтвердить место')?.click()
    await flush()

    expect(toastError).toHaveBeenCalled()
    expect(buttonWith('Подтвердить место')).toBeDefined()
    expect(push).not.toHaveBeenCalled()
  })
})

// FE-425: a link may open this screen alone at a computer (no tab bar); a new
// tab from a letter has nothing behind it.
it.each([
  ['alone with nothing behind it, leads home', true, null, 'home'],
  ['alone with a screen behind it, goes there', true, { back: '/x' }, 'back'],
  ['not alone with nothing behind it, leads home (FE-467)', false, null, 'home'],
  ['not alone with a screen behind it, goes there', false, { back: '/x' }, 'back'],
] as const)('back: %s', async (_what, alone, state, goes) => {
  window.history.replaceState(state, '')
  current.value.meta = { alone }
  mount()
  await flush()
  back.mockClear()
  replace.mockClear()

  document.querySelector<HTMLButtonElement>('.v-back')?.click()

  expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'user-dashboard' }]] : [])
  expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
  current.value.meta = {}
  window.history.replaceState(null, '')
})

describe('WaitlistConfirmView · who pays (FE-437)', () => {
  it.each([
    ['a package', { package_id: 'pkg1' }, 'Оплатит пакет сессий'],
    ['the company', { paid_cents: 0, company_school_id: 's1' }, 'оплачивает ваша компания'],
    ['the balance', {}, 'С баланса спишется 15'],
  ])('%s pays: said before the press', async (_name, answer, phrase) => {
    vi.mocked(bookingsApi.previewPurchase).mockResolvedValue(quote(answer))
    mount()
    await flush()
    expect(bookingsApi.previewPurchase).toHaveBeenCalledWith('p1')
    expect(payer()).toContain(phrase)
  })

  it('no quote: it says it does not know, and the spot can still be confirmed', async () => {
    vi.mocked(bookingsApi.previewPurchase).mockRejectedValue(new Error('offline'))
    mount()
    await flush()
    expect(payer()).toContain('Не удалось проверить')
    expect(buttonWith('Подтвердить место')).toBeDefined()
  })

  it('a free practice is not quoted', async () => {
    const free = entry()
    free.practice.is_free = true
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([free]))
    mount()
    await flush()
    expect(bookingsApi.previewPurchase).not.toHaveBeenCalled()
    expect(payer()).toBe('')
  })

  it('the payments option off: nothing is quoted', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    mount()
    await flush()
    expect(bookingsApi.previewPurchase).not.toHaveBeenCalled()
  })
})

describe('WaitlistConfirmView · the company stops paying (FE-387)', () => {
  const company = quote({ paid_cents: 0, company_school_id: 's1' })

  /** A press, then every answer it was waiting for. */
  async function press(): Promise<void> {
    buttonWith('Подтвердить место')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await flush()
  }

  it('still paying: asked again, then confirmed', async () => {
    vi.mocked(bookingsApi.previewPurchase).mockResolvedValue(company)
    mount()
    await flush()

    await press()

    expect(bookingsApi.previewPurchase).toHaveBeenCalledTimes(2)
    expect(waitlistApi.confirmWaitlist).toHaveBeenCalledExactlyOnceWith('w1')
  })

  it('no longer paying: the balance is named and nothing is confirmed until a second press', async () => {
    vi.mocked(bookingsApi.previewPurchase).mockResolvedValueOnce(company)
    mount()
    await flush()

    await press()

    expect(waitlistApi.confirmWaitlist).not.toHaveBeenCalled()
    expect(payer()).toContain('С баланса спишется 15')
    // The words live in the brand packages: with no package the key shows.
    expect(toastInfo).toHaveBeenCalledExactlyOnceWith('user.screens.companyDue.changed')
    expect(invalidateAfter).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'companyCoverageLost',
    )

    await press()

    expect(waitlistApi.confirmWaitlist).toHaveBeenCalledTimes(1)
  })

  it('the second read drops on the network: nothing is confirmed, the press can be repeated', async () => {
    vi.mocked(bookingsApi.previewPurchase)
      .mockResolvedValueOnce(company)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(company)
    mount()
    await flush()

    await press()

    expect(waitlistApi.confirmWaitlist).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledTimes(1)

    await press()

    expect(waitlistApi.confirmWaitlist).toHaveBeenCalledTimes(1)
  })

  it('a lost answer confirmed the spot: told as confirmed, no price is asked', async () => {
    vi.mocked(bookingsApi.previewPurchase)
      .mockResolvedValueOnce(company)
      .mockResolvedValueOnce(company)
      .mockResolvedValue(quote())
    vi.mocked(waitlistApi.confirmWaitlist).mockRejectedValueOnce(new TypeError('net'))
    vi.mocked(practicesApi.getPractice).mockResolvedValue({ is_booked: true } as never)
    mount()
    await flush()
    await press()
    expect(toastError).toHaveBeenCalledTimes(1)

    await press()

    expect(practicesApi.getPractice).toHaveBeenCalledExactlyOnceWith('p1')
    expect(waitlistApi.confirmWaitlist).toHaveBeenCalledTimes(1)
    expect(toastInfo).not.toHaveBeenCalled()
    expect(bookingMade).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Место подтверждено')
    expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
  })
})

describe('WaitlistConfirmView · back from a top-up made for this spot (FE-561)', () => {
  const toPractice = { name: 'practice-detail', params: { id: 'p1' } }

  // The record is per account: the screen needs a signed-in one to read it.
  beforeEach(() => {
    balanceCents = 2000
  })

  function credited(waitlistId = 'w1'): void {
    saveBookingTopup('u1', {
      practiceId: 'p1',
      waitlistId,
      invoiceId: 'inv-1',
      amountCents: 1000,
      credited: true,
      autoReturn: true,
    })
  }

  const toppedUp = (): string =>
    host?.querySelector('[data-testid="waitlist-topped-up"]')?.textContent?.trim() ?? ''

  it('says what was credited and that the spot is still to be confirmed', async () => {
    credited()
    mount()
    await flush()

    expect(toppedUp()).toContain('10,00')
    expect(toppedUp()).toContain('Вы ещё не записаны — подтвердите запись')
    expect(host?.querySelector('[data-testid="waitlist-short"]')).toBeNull()
    expect(waitlistApi.confirmWaitlist).not.toHaveBeenCalled()
    expect(readBookingTopup('u1')).toBeNull()
  })

  it('a wallet still short is said without a press', async () => {
    balanceCents = 500
    credited()
    mount()
    await flush()

    expect(host?.querySelector('[data-testid="waitlist-short"]')).not.toBeNull()
    expect(toppedUp()).toContain('Вы ещё не записаны.')
    expect(toppedUp()).not.toContain('подтвердите')
  })

  it('a spot booked already leads to the practice', async () => {
    vi.mocked(practicesApi.getPractice).mockResolvedValue({ is_booked: true } as never)
    credited()
    mount()
    await flush()

    expect(push).toHaveBeenCalledWith(toPractice)
    expect(toppedUp()).toBe('')
  })

  it('a spot the list already shows as confirmed leads to the practice', async () => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([entry({ status: 'converted' })]))
    credited()
    mount()
    await flush()

    expect(push).toHaveBeenCalledWith(toPractice)
  })

  it('an answer that arrives after the person has left moves nobody', async () => {
    let answer: (practice: never) => void = () => {}
    vi.mocked(practicesApi.getPractice).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    credited()
    mount()
    await flush()
    app?.unmount()
    app = null

    answer({ is_booked: true } as never)
    await flush()

    expect(push).not.toHaveBeenCalled()
    expect(bookingMade).not.toHaveBeenCalled()
  })

  it('the shortage goes when a balance that arrives late covers the price', async () => {
    balanceCents = 500
    const fetchMe = vi.fn(async () => {
      const auth = useAuthStore()
      auth.user = { ...auth.user, balance_cents: 1500 } as never
    })
    credited()
    mount()
    useAuthStore().fetchMe = fetchMe as never
    await flush()

    expect(fetchMe).toHaveBeenCalled()
    expect(host?.querySelector('[data-testid="waitlist-short"]')).toBeNull()
    expect(toppedUp()).toContain('подтвердите запись')
  })

  it('a spot that is no longer open says what was credited and offers nothing to confirm', async () => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([entry({ status: 'expired' })]))
    credited()
    mount()
    await flush()

    expect(toppedUp()).toContain('10,00')
    expect(toppedUp()).not.toContain('подтвердите')
  })

  it('a spot gone from the list says the money stays and forgets the top-up', async () => {
    vi.mocked(waitlistApi.getMyWaitlist).mockResolvedValue(page([]))
    credited()
    mount()
    await flush()

    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
    expect(readBookingTopup('u1')).toBeNull()
  })

  it('a top-up for another spot changes nothing here', async () => {
    credited('w2')
    mount()
    await flush()

    expect(toppedUp()).toBe('')
    expect(readBookingTopup('u1')).not.toBeNull()
  })
})
