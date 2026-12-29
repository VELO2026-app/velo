// =============================================================================
// VELO Frontend -- MasterFinanceView Screen Tests (T8, PROMPT №432)
// =============================================================================
//
// Where a master asks for their money. POST /masters/me/withdraw opens the
// payout an admin later approves in the console (WithdrawalsPanel) -- these two
// screens are the two ends of the same money pipe, and this is the end that
// decides the AMOUNT. So the assertions that matter are the amount arithmetic
// (min, fee, net, "withdraw all"), the not-more-than-you-have guard, and the
// masking of the payout account.
//
// PATTERN A (store-backed) for the balance + a local-ref form on top:
//   - available/frozen/payout come from the master-profile query
//     (useMasterProfile). It is a DEPENDENCY, not the thing under test, so it
//     is mocked wholesale over a mutable object -- the guards.test.ts trick
//     (velo-idiom §5). A real query here would drag its own network path in.
//   - the amount input, the payout form and the history are local refs fed by
//     direct @/api/masters calls -- that is the seam for everything else.
//
// TIME IS PINNED (vi.setSystemTime). formatDateShort compares the entry against
// `new Date()` to decide today/yesterday (i18n:common.today /
// i18n:common.yesterday; utils/format.ts:65-67), so history
// rows are wall-clock dependent; fixtures are literals relative to the frozen
// instant. useViewerTimezone is mocked to a FIXED zone -- it reads the auth
// profile, and an unpinned zone would drift the calendar-date comparison.
//
// The withdrawal minimum and fee come with the profile (min_withdrawal_cents,
// withdrawal_fee_cents). The mock serves the backend's defaults, 50 and 2
// (backend config.py), unless a test names its own terms.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { computed, createApp, nextTick, reactive, type App } from 'vue'
import MasterFinanceView from '@/views/master/MasterFinanceView.vue'
import * as mastersApi from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import type { WithdrawalResponse, PayoutDetails } from '@/api/types'

vi.mock('@/api/masters')

const back = vi.fn()
const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), back, replace }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

// Pinned: the real one derives from the auth profile, and the zone feeds
// formatDateShort's calendar-date comparison.
vi.mock('@/composables/useViewerTimezone', async () => {
  const { computed } = await import('vue')
  return { useViewerTimezone: () => computed(() => 'UTC') }
})

// The master profile behind a mutable object -- tests mutate `profile`
// instead of re-mocking (velo-idiom §5). Reactive, so the re-render after a
// payout write is observable; `setMasterProfile` applies the screen's update
// to it, as the Colada write does (composables/queries/master.ts).
interface Profile {
  available_cents: number
  frozen_cents: number
  payout: PayoutDetails | null
  min_withdrawal_cents?: number
  withdrawal_fee_cents?: number
}
const masterState = reactive<{ profile: Profile | null; failed: boolean; loading: boolean }>({
  profile: null,
  failed: false,
  loading: false,
})
const reloadProfile = vi.fn()
vi.mock('@/composables/queries/master', () => ({
  useMasterProfile: () => ({
    profile: computed(
      () =>
        masterState.profile && {
          min_withdrawal_cents: 5000,
          withdrawal_fee_cents: 200,
          ...masterState.profile,
        },
    ),
    reload: reloadProfile,
    failed: computed(() => masterState.failed),
    loading: computed(() => masterState.loading),
    error: computed(() => null),
  }),
  setMasterProfile: (_queryCache: unknown, update: (p: Profile) => Profile) => {
    if (masterState.profile) masterState.profile = update(masterState.profile)
  },
}))
// No Pinia here: the screen only hands the query cache to setMasterProfile.
vi.mock('@pinia/colada', () => ({ useQueryCache: () => ({}) }))

const NOW = new Date('2026-07-20T12:00:00Z')

function withdrawal(id: string, overrides: Partial<WithdrawalResponse> = {}): WithdrawalResponse {
  return {
    id,
    user_id: 'master_1',
    amount_cents: 10000,
    fee_cents: 200,
    currency: 'EUR',
    status: 'pending',
    payout_details: { method: 'paypal', details: { email: 'm@example.com' } },
    admin_id: null,
    admin_note: null,
    approved_at: null,
    rejected_at: null,
    created_at: '2026-07-20T09:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

function page(items: WithdrawalResponse[], total = items.length) {
  return { items, total, limit: 20, offset: 0 }
}

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterFinanceView).use(createTestI18n())
  app.mount(host)
  return host
}

// onMounted awaits reloadHistory() -- its awaits plus the re-render, so
// three ticks is not enough (velo-idiom §3:
// count the awaits, do not copy the number).
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

// Intl's ru currency format groups thousands with U+00A0, not the space on
// your keyboard: «1 234,56 €». An assertion typed with a plain space fails on
// every amount over 999. Written as ESCAPES, not literal characters -- the
// literals are invisible in a diff and the next editor would "tidy" them away
// without noticing what broke.
function norm(s: string | null | undefined): string {
  // Intl's ru currency format groups thousands with U+00A0 (a NON-BREAKING
  // space), not the space on your keyboard -- so a toContain('1 000,00') typed
  // normally fails on every amount over 999 while the screen is perfectly
  // correct. Matched by ESCAPE, never by pasting the literal character: the
  // literal is invisible in a diff and the next editor would "tidy" it into a
  // plain space without noticing what broke.
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}

function text(): string {
  return norm(host?.textContent)
}

function pick(selector: string): string {
  return norm(host?.querySelector(selector)?.textContent)
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

function amountField(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('.finance-view__amount-row input') ?? null
}

function typeAmount(value: string): void {
  const input = amountField()
  if (!input) throw new Error('amount input not rendered -- is a payout method configured?')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

const PAYPAL: PayoutDetails = { method: 'paypal', details: { email: 'master@example.com' } }

beforeEach(() => {
  vi.setSystemTime(NOW)
  masterState.profile = { available_cents: 100000, frozen_cents: 0, payout: PAYPAL }
  masterState.failed = false
  masterState.loading = false
  reloadProfile.mockReset().mockResolvedValue({ status: 'success' })
  vi.mocked(mastersApi.getMyWithdrawals).mockReset().mockResolvedValue(page([]))
  vi.mocked(mastersApi.createWithdrawal).mockReset().mockResolvedValue(withdrawal('w1'))
  vi.mocked(mastersApi.updatePayoutDetails).mockReset().mockResolvedValue(PAYPAL)
  vi.mocked(mastersApi.deletePayout).mockReset().mockResolvedValue(undefined)
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('MasterFinanceView', () => {
  describe('balance', () => {
    it('an unread profile shows an error with Retry, not €0,00 and «add a method first» (FE-242)', async () => {
      masterState.profile = null
      masterState.failed = true
      mount()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
      expect(host?.querySelector('.finance-view__balance-value')).toBeNull()
      // Neither the withdrawal form nor the "add a method first" hint: both would
      // be claims about a payout method nobody has read.
      expect(amountField()).toBeNull()
      expect(text()).not.toContain('Сначала добавьте способ выплаты')
      expect(button('Добавить метод оплаты')).toBeUndefined()
      button('Повторить')?.click()
      expect(reloadProfile).toHaveBeenCalled()
    })

    it('while the profile loads or is retried: a loader, no €0,00, no form, no error (FE-242)', async () => {
      masterState.profile = null
      masterState.loading = true
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__loader')).not.toBeNull()
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(host?.querySelector('.finance-view__balance-value')).toBeNull()
      expect(amountField()).toBeNull()
      expect(text()).not.toContain('Сначала добавьте способ выплаты')
    })

    it('renders the available balance from the profile', async () => {
      masterState.profile = { available_cents: 123456, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()

      expect(pick('.finance-view__balance-value')).toContain('1 234,56')
    })

    it('a zero balance renders as €0,00, not «Бесплатно»', async () => {
      masterState.profile = { available_cents: 0, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()

      expect(pick('.finance-view__balance-value')).toContain('0,00')
      expect(text()).not.toContain('Бесплатно')
    })

    it('shows frozen money separately -- it is real money in review', async () => {
      // Kept beyond the SVG on purpose (MasterFinanceView.vue:35). Hiding it
      // would make a master think a pending withdrawal's money vanished.
      masterState.profile = { available_cents: 5000, frozen_cents: 7500, payout: PAYPAL }
      mount()
      await flush()

      expect(text()).toContain('На рассмотрении:')
      expect(pick('.finance-view__balance-frozen')).toContain('75,00')
    })

    it('hides the frozen line when nothing is frozen, rather than showing €0,00', async () => {
      masterState.profile = { available_cents: 5000, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__balance-frozen')).toBeNull()
      expect(text()).not.toContain('На рассмотрении')
    })
  })

  describe('no payout method configured', () => {
    it('offers NO amount field and says what to do first', async () => {
      // Without a payout method there is nowhere to send the money, so the
      // request form is gated entirely (MasterFinanceView.vue:157,191).
      masterState.profile = { available_cents: 100000, frozen_cents: 0, payout: null }
      mount()
      await flush()

      expect(amountField()).toBeNull()
      expect(button('Запросить вывод')).toBeUndefined()
      expect(text()).toContain('Сначала добавьте способ выплаты')
    })
  })

  describe('amount validation (nothing reaches the API)', () => {
    it('refuses below the €50 minimum', async () => {
      mount()
      await flush()
      typeAmount('49.99')
      await flush()

      expect(text()).toContain('Минимальная сумма вывода')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })

    it('accepts EXACTLY the €50 minimum -- it is in range, not out', async () => {
      // `cents < MIN * 100` is strict (MasterFinanceView.vue:242-244); an
      // off-by-one to <= would reject the single most likely amount.
      mount()
      await flush()
      typeAmount('50')
      await flush()

      expect(text()).not.toContain('Минимальная сумма вывода')
      expect(button('Запросить вывод')?.disabled).toBe(false)
    })

    it('refuses more than the available balance', async () => {
      masterState.profile = { available_cents: 10000, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()
      typeAmount('100.01')
      await flush()

      expect(text()).toContain('Недостаточно средств')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })

    it('accepts EXACTLY the available balance', async () => {
      masterState.profile = { available_cents: 10000, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()
      typeAmount('100')
      await flush()

      expect(text()).not.toContain('Недостаточно средств')
      expect(button('Запросить вывод')?.disabled).toBe(false)
    })

    it('does NOT count frozen money as withdrawable', async () => {
      // available_cents only (MasterFinanceView.vue:31,246). Letting a master
      // draw against money already in review is a double-spend of their balance.
      masterState.profile = { available_cents: 6000, frozen_cents: 50000, payout: PAYPAL }
      mount()
      await flush()
      typeAmount('600')
      await flush()

      expect(text()).toContain('Недостаточно средств')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })

    it('refuses a zero amount', async () => {
      mount()
      await flush()
      typeAmount('0')
      await flush()

      expect(text()).toContain('Введите корректную сумму')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })

    it('an empty field shows no scolding but still blocks submit', async () => {
      mount()
      await flush()

      expect(text()).not.toContain('Введите корректную сумму')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })
  })

  describe('the withdrawal terms of the profile', () => {
    beforeEach(() => {
      masterState.profile = {
        available_cents: 100000,
        frozen_cents: 0,
        payout: PAYPAL,
        min_withdrawal_cents: 20000,
        withdrawal_fee_cents: 500,
      }
    })

    it('refuses below ITS minimum and names it', async () => {
      mount()
      await flush()
      typeAmount('199.99')
      await flush()

      expect(text()).toContain('Минимальная сумма вывода 200,00 €')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })

    it('accepts its minimum and takes ITS fee off the amount', async () => {
      mount()
      await flush()
      typeAmount('200')
      await flush()

      expect(button('Запросить вывод')?.disabled).toBe(false)
      expect(text()).toContain('Минимум 200,00 € · Комиссия 5,00 € · Вы получите 195,00 €')
    })
  })

  describe('fee arithmetic (what the master actually receives)', () => {
    it('shows the net after the €2 fee', async () => {
      mount()
      await flush()
      typeAmount('100')
      await flush()

      expect(text()).toContain('Вы получите')
      expect(text()).toContain('98,00')
    })

    // formattedNetAmount's Math.max(0, ...) floor (MasterFinanceView.vue:257) is
    // deliberately NOT tested: the fee-breakdown line
    // (i18n:masterScreens.masterFinance.fields.feeBreakdown) only renders when
    // amountError is empty (:169), which requires amount >= €50, where
    // amount - €2 fee is always positive. The floor is unreachable through the
    // DOM today. It becomes reachable -- and worth a test -- the day the
    // minimum drops below the fee.

    it('converts the typed euro string to cents WITHOUT float math', async () => {
      // W-1 (MasterFinanceView.vue:236): parseFloat('0.575') * 100 rounds wrong.
      // '99.99' must reach the API as exactly 9999 -- a cent off is a real
      // payout error.
      mount()
      await flush()
      typeAmount('99.99')
      await flush()

      button('Запросить вывод')?.click()
      await flush()

      expect(mastersApi.createWithdrawal).toHaveBeenCalledWith(9999, expect.any(String))
    })
  })

  describe('«Вывести все»', () => {
    it('fills the field with the FULL available balance, to the cent', async () => {
      // W-2 (MasterFinanceView.vue:230-232): centsToAmountString avoids float math.
      masterState.profile = { available_cents: 12345, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()

      button('Вывести все')?.click()
      await flush()

      expect(amountField()?.value).toBe('123.45')
      expect(button('Запросить вывод')?.disabled).toBe(false)
    })

    it('fills only AVAILABLE, never available+frozen', async () => {
      masterState.profile = { available_cents: 12345, frozen_cents: 99999, payout: PAYPAL }
      mount()
      await flush()

      button('Вывести все')?.click()
      await flush()

      expect(amountField()?.value).toBe('123.45')
      expect(text()).not.toContain('Недостаточно средств')
    })

    it('«Вывести все» on a sub-minimum balance fills, but submit stays blocked', async () => {
      // fillMaxAmount does not consult the minimum -- the amountError computed
      // is what holds the line.
      masterState.profile = { available_cents: 1000, frozen_cents: 0, payout: PAYPAL }
      mount()
      await flush()

      button('Вывести все')?.click()
      await flush()

      expect(amountField()?.value).toBe('10.00')
      expect(text()).toContain('Минимальная сумма вывода')
      expect(button('Запросить вывод')?.disabled).toBe(true)
    })
  })

  describe('submitting the request', () => {
    it('sends the amount in cents, clears the field, and refreshes balance + history', async () => {
      // The balance MUST be re-fetched (MasterFinanceView.vue:270-273): the money
      // just moved to frozen, and a stale available would let the master
      // immediately request it again.
      mount()
      await flush()
      typeAmount('100')
      await flush()
      vi.mocked(mastersApi.getMyWithdrawals).mockClear()
      reloadProfile.mockClear()

      button('Запросить вывод')?.click()
      await flush()

      expect(mastersApi.createWithdrawal).toHaveBeenCalledWith(10000, expect.any(String))
      expect(toastSuccess).toHaveBeenCalledWith(
        'Запрос на вывод отправлен. Ожидайте решения администратора.',
      )
      expect(amountField()?.value).toBe('')
      expect(reloadProfile).toHaveBeenCalledTimes(1)
      expect(mastersApi.getMyWithdrawals).toHaveBeenCalled()
    })

    it('falls back to the generic message on failure (unmapped code) and KEEPS the amount', async () => {
      // Clearing the field on failure would make the master retype it --
      // that part of the intent stands regardless of the message shown.
      // B8 (PROMPT №747): 'no_funds' is not a real backend code (confirmed:
      // grep backend/app for it returns nothing) -- unmapped, lands on the
      // call site's own fallback (.vue:514). Its message text happens to
      // read identically to the table's real 'insufficient_balance' phrase,
      // but the CODE does not match, so the table is never consulted here.
      vi.mocked(mastersApi.createWithdrawal).mockRejectedValue(
        new ApiResponseError(409, 'Недостаточно средств на балансе', 'no_funds'),
      )
      mount()
      await flush()
      typeAmount('100')
      await flush()

      button('Запросить вывод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать запрос')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(amountField()?.value).toBe('100')
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(mastersApi.createWithdrawal).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()
      typeAmount('100')
      await flush()

      button('Запросить вывод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать запрос')
    })

    it('does NOT create two withdrawals when the button is hit twice in flight', async () => {
      // The `submitting` re-entry guard (MasterFinanceView.vue:263). A second
      // POST is a duplicate payout request against the same balance.
      let resolve!: (v: WithdrawalResponse) => void
      vi.mocked(mastersApi.createWithdrawal).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mount()
      await flush()
      typeAmount('100')
      await flush()

      button('Запросить вывод')?.click()
      await nextTick()
      button('Запросить вывод')?.click()
      await nextTick()

      expect(mastersApi.createWithdrawal).toHaveBeenCalledTimes(1)

      resolve(withdrawal('w1'))
      await flush()
    })

    describe('one attempt, one Idempotency-Key (FE-255)', () => {
      const LOST = new TypeError('Failed to fetch')

      /** The [amount, key] pairs the screen sent, in order. */
      function sent(): [number, string][] {
        return vi.mocked(mastersApi.createWithdrawal).mock.calls
      }

      async function request(amount?: string): Promise<void> {
        if (amount !== undefined) typeAmount(amount)
        await flush()
        button('Запросить вывод')?.click()
        await flush()
      }

      it('a retry after a lost answer sends the SAME key -- never a second payout', async () => {
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(LOST)
        mount()
        await flush()

        await request('100')
        await request()

        expect(sent()).toEqual([
          [10000, expect.any(String)],
          [10000, sent()[0]?.[1]],
        ])
        expect(toastSuccess).toHaveBeenCalledTimes(1)
      })

      it('a changed amount after a lost answer is a new request: a NEW key', async () => {
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(LOST)
        mount()
        await flush()

        await request('100')
        await request('120')

        expect(sent().map(([amount]) => amount)).toEqual([10000, 12000])
        expect(sent()[1]?.[1]).not.toBe(sent()[0]?.[1])
      })

      it('the same amount after a success is a new request: a NEW key', async () => {
        mount()
        await flush()

        await request('100')
        await request('100')

        expect(sent().map(([amount]) => amount)).toEqual([10000, 10000])
        expect(sent()[1]?.[1]).not.toBe(sent()[0]?.[1])
      })

      it('the same amount after a refusal of the backend gets a NEW key', async () => {
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(
          new ApiResponseError(400, 'Insufficient available balance', 'bad_request'),
        )
        mount()
        await flush()

        await request('100')
        await request()

        expect(sent()).toHaveLength(2)
        expect(sent()[1]?.[1]).not.toBe(sent()[0]?.[1])
      })

      it.each([
        ['approved', 'Одобрен'],
        ['rejected', 'Отклонён'],
      ] as const)(
        'a retry answered with an %s request says so, not "await the decision"',
        async (status, label) => {
          vi.mocked(mastersApi.createWithdrawal)
            .mockRejectedValueOnce(LOST)
            .mockResolvedValueOnce(withdrawal('w1', { amount_cents: 10000, status }))
          mount()
          await flush()

          await request('100')
          await request()

          expect(toastInfo.mock.calls.map(([message]) => norm(message))).toEqual([
            expect.stringMatching(new RegExp(`^100,00 .+: ${label}$`)),
          ])
          expect(toastSuccess).not.toHaveBeenCalled()
        },
      )
    })

    describe('a failure that may hide a landed request (FE-255)', () => {
      beforeEach(async () => {
        masterState.profile = { available_cents: 20000, frozen_cents: 0, payout: PAYPAL }
        mount()
        await flush()
        vi.mocked(mastersApi.getMyWithdrawals).mockClear()
      })

      async function requestHundred(): Promise<void> {
        typeAmount('100')
        await flush()
        button('Запросить вывод')?.click()
        await flush()
      }

      it.each([
        ['a lost answer', new TypeError('Failed to fetch')],
        ['a 500', new ApiResponseError(500, 'boom', 'internal_error')],
        ['a 409', new ApiResponseError(409, 'conflict', 'idempotency_conflict')],
      ])('%s: shows the landed request and the balance it left', async (_, failure) => {
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(failure)
        vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue(
          page([withdrawal('w1', { amount_cents: 10000 })]),
        )
        reloadProfile.mockImplementation(() => {
          masterState.profile = { available_cents: 10000, frozen_cents: 10000, payout: PAYPAL }
          return Promise.resolve({ status: 'success' })
        })

        await requestHundred()

        expect(pick('.finance-view__history')).toContain('100,00')
        expect(pick('.finance-view__balance-value')).toContain('100,00')
        // The way to a second payout: another amount, refused, then 100 again.
        // The fresh balance stops it at the form.
        typeAmount('150')
        await flush()
        expect(button('Запросить вывод')?.disabled).toBe(true)
      })

      it('keeps the button locked until the history has answered', async () => {
        let answer!: (value: ReturnType<typeof page>) => void
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(new TypeError('lost'))
        vi.mocked(mastersApi.getMyWithdrawals).mockReturnValue(
          new Promise((resolve) => {
            answer = resolve
          }),
        )

        await requestHundred()
        expect(amountField()?.value).toBe('100')
        expect(host?.querySelector<HTMLButtonElement>('.finance-view__cta')?.disabled).toBe(true)

        answer(page([]))
        await flush()
        expect(host?.querySelector<HTMLButtonElement>('.finance-view__cta')?.disabled).toBe(false)
      })

      it('a refusal of the backend wrote nothing: no re-read', async () => {
        vi.mocked(mastersApi.createWithdrawal).mockRejectedValueOnce(
          new ApiResponseError(400, 'Insufficient available balance', 'bad_request'),
        )

        await requestHundred()

        expect(toastError).toHaveBeenCalledTimes(1)
        expect(reloadProfile).not.toHaveBeenCalled()
        expect(mastersApi.getMyWithdrawals).not.toHaveBeenCalled()
      })
    })
  })

  describe('the configured payout method, masked', () => {
    it('masks an IBAN to the last 4', async () => {
      masterState.profile = {
        available_cents: 100000,
        frozen_cents: 0,
        payout: {
          method: 'bank_transfer',
          details: { iban: 'DE89 3704 0044 0532 0130 00', account_holder: 'Анна П.' },
        },
      }
      mount()
      await flush()

      expect(pick('.finance-view__card-num')).toContain('IBAN ···· 3000')
      expect(text()).not.toContain('DE89')
      expect(pick('.finance-view__card-name')).toContain('Анна П.')
    })

    it('masks a PayPal email to its first letter + domain', async () => {
      masterState.profile = {
        available_cents: 100000,
        frozen_cents: 0,
        payout: { method: 'paypal', details: { email: 'master@example.com' } },
      }
      mount()
      await flush()

      expect(pick('.finance-view__card-num')).toContain('m···@example.com')
      expect(text()).not.toContain('master@example.com')
    })

    it('masks a card number to the last 4', async () => {
      masterState.profile = {
        available_cents: 100000,
        frozen_cents: 0,
        payout: { method: 'card', details: { card_number: '4111111111111234' } },
      }
      mount()
      await flush()

      expect(pick('.finance-view__card-num')).toContain('Карта ···· 1234')
      expect(text()).not.toContain('4111111111111234')
    })

    it('degrades to a safe label when the details are empty rather than showing «···· »', async () => {
      masterState.profile = {
        available_cents: 100000,
        frozen_cents: 0,
        payout: { method: 'bank_transfer', details: {} },
      }
      mount()
      await flush()

      expect(pick('.finance-view__card-num')).toContain('IBAN настроен')
    })
  })

  describe('editing the payout method', () => {
    it('requires an IBAN for a bank transfer', async () => {
      masterState.profile = { available_cents: 100000, frozen_cents: 0, payout: null }
      mount()
      await flush()

      button('Добавить')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(mastersApi.updatePayoutDetails).not.toHaveBeenCalled()
      expect(text()).toContain('IBAN обязателен')
    })

    it('saves a bank transfer with the trimmed IBAN', async () => {
      vi.mocked(mastersApi.updatePayoutDetails).mockResolvedValue({
        method: 'bank_transfer',
        details: { iban: 'DE89370400440532013000' },
      } as PayoutDetails)
      masterState.profile = { available_cents: 100000, frozen_cents: 0, payout: null }
      mount()
      await flush()
      button('Добавить')?.click()
      await flush()

      const iban = host?.querySelector<HTMLInputElement>('.finance-view__payout-form input')
      if (!iban) throw new Error('no IBAN field')
      iban.value = '  DE89370400440532013000  '
      iban.dispatchEvent(new Event('input'))
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(mastersApi.updatePayoutDetails).toHaveBeenCalledWith({
        method: 'bank_transfer',
        details: { iban: 'DE89370400440532013000' },
      })
      expect(toastSuccess).toHaveBeenCalledWith('Реквизиты сохранены')
      // The answer is written into the profile: the card shows the new method.
      expect(pick('.finance-view__card-num')).toContain('IBAN ···· 3000')
    })

    it('falls back to the generic message when saving fails (unmapped code)', async () => {
      // B8 (PROMPT №747): 'bad_iban' is not a real backend code -- unmapped,
      // lands on the call site's own fallback (.vue:405).
      vi.mocked(mastersApi.updatePayoutDetails).mockRejectedValue(
        new ApiResponseError(422, 'IBAN не прошёл проверку', 'bad_iban'),
      )
      masterState.profile = { available_cents: 100000, frozen_cents: 0, payout: null }
      mount()
      await flush()
      button('Добавить')?.click()
      await flush()

      const iban = host?.querySelector<HTMLInputElement>('.finance-view__payout-form input')
      if (!iban) throw new Error('no IBAN field')
      iban.value = 'DE00'
      iban.dispatchEvent(new Event('input'))
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить реквизиты')
      expect(toastSuccess).not.toHaveBeenCalled()
    })
  })

  describe('removing the payout method', () => {
    it('the X calls the real DELETE and reports it', async () => {
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.finance-view__card-x')?.click()
      await flush()

      expect(mastersApi.deletePayout).toHaveBeenCalledTimes(1)
      expect(toastSuccess).toHaveBeenCalledWith('Способ выплаты удалён')
      // Written into the profile: the card is gone.
      expect(host?.querySelector('.finance-view__card-x')).toBeNull()
    })

    it('a FAILED delete does not claim the method is gone', async () => {
      vi.mocked(mastersApi.deletePayout).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.finance-view__card-x')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось удалить способ выплаты')
      expect(toastSuccess).not.toHaveBeenCalled()
    })
  })

  describe('history', () => {
    it('shows the loader while the first page is in flight', async () => {
      vi.mocked(mastersApi.getMyWithdrawals).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__loader')).not.toBeNull()
    })

    it('empty: says so rather than rendering an empty list', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__empty-text')).not.toBeNull()
    })

    it('renders each withdrawal with its amount and its own status icon + label', async () => {
      vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue(
        page([
          withdrawal('w1', { amount_cents: 10000, status: 'pending' }),
          withdrawal('w2', { amount_cents: 5000, status: 'approved' }),
          withdrawal('w3', { amount_cents: 7500, status: 'rejected' }),
        ]),
      )
      mount()
      await flush()

      const items = Array.from(host?.querySelectorAll('.finance-view__hitem') ?? [])
      expect(items).toHaveLength(3)
      expect(text()).toContain('100,00')
      expect(text()).toContain('50,00')
      expect(text()).toContain('75,00')

      const icons = Array.from(host?.querySelectorAll('.finance-view__hicon') ?? [])
      expect(icons[0]?.getAttribute('title')).toBe('На рассмотрении')
      expect(icons[1]?.getAttribute('title')).toBe('Одобрен')
      expect(icons[2]?.getAttribute('title')).toBe('Отклонён')
    })

    it('a history failure surfaces a toast but keeps the balance card working', async () => {
      // reloadHistory now toasts on failure (MasterFinanceView.vue) instead
      // of swallowing it: an empty list must not read as "no withdrawals
      // yet" to a master who actually has pending payouts. The balance card
      // still works regardless -- a broken history never costs the master
      // the ability to see and withdraw their balance.
      vi.mocked(mastersApi.getMyWithdrawals).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      expect(pick('.finance-view__balance-value')).toContain('1 000,00')
      expect(button('Запросить вывод')).toBeDefined()
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить историю выводов')
      // FE-242: and the list itself says "error + Retry", not "no withdrawals yet".
      expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
      expect(host?.textContent).not.toContain('Выводов ещё не было')
    })

    it('Retry after a history failure reloads the first page (FE-242)', async () => {
      vi.mocked(mastersApi.getMyWithdrawals)
        .mockRejectedValueOnce(new TypeError('boom'))
        .mockResolvedValueOnce(page([withdrawal('w1')]))
      mount()
      await flush()
      button('Повторить')?.click()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(host?.querySelectorAll('.finance-view__hitem')).toHaveLength(1)
    })

    it('offers «Показать ещё» only while the loaded count is short of the total', async () => {
      vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue(page([withdrawal('w1')], 5))
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__load-more')).not.toBeNull()
    })

    it('hides «Показать ещё» once everything is loaded', async () => {
      vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue(page([withdrawal('w1')], 1))
      mount()
      await flush()

      expect(host?.querySelector('.finance-view__load-more')).toBeNull()
    })

    it('load-more APPENDS the next page from the loaded offset', async () => {
      vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue(page([withdrawal('w1')], 2))
      mount()
      await flush()

      vi.mocked(mastersApi.getMyWithdrawals).mockResolvedValue({
        items: [withdrawal('w2')],
        total: 2,
        limit: 20,
        offset: 1,
      })
      host?.querySelector<HTMLElement>('.finance-view__load-more')?.click()
      await flush()

      expect(Array.from(host?.querySelectorAll('.finance-view__hitem') ?? [])).toHaveLength(2)
      expect(mastersApi.getMyWithdrawals).toHaveBeenLastCalledWith(20, 1)
    })
  })

  describe('navigation', () => {
    it.each([
      ['nothing behind it, leads home (FE-467)', null, 'home'],
      ['a screen behind it, goes there', { back: '/x' }, 'back'],
    ] as const)('the header back arrow: %s', async (_what, state, goes) => {
      window.history.replaceState(state, '')
      onTestFinished(() => window.history.replaceState(null, ''))
      replace.mockClear()
      mount()
      await flush()

      const backBtn = Array.from(host?.querySelectorAll('button') ?? []).find(
        (b) => b.getAttribute('aria-label') === 'Назад' || b.className.includes('back'),
      )
      backBtn?.click()
      await flush()

      expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
      expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
    })
  })
})

describe('MasterFinanceView: what the payout fields take (FE-550)', () => {
  function withStored(payout: PayoutDetails | null): void {
    masterState.profile = { available_cents: 100000, frozen_cents: 0, payout }
  }

  async function openForm(payout: PayoutDetails | null): Promise<void> {
    withStored(payout)
    mount()
    await flush()
    host?.querySelector<HTMLElement>('.finance-view__add')?.click()
    await flush()
  }

  const inputs = (): HTMLInputElement[] =>
    Array.from(host?.querySelectorAll<HTMLInputElement>('.finance-view__payout-form input') ?? [])

  function input(index = 0): HTMLInputElement {
    const el = inputs()[index]
    if (!el) throw new Error(`no payout input ${index}`)
    return el
  }

  async function type(el: HTMLInputElement | null, value: string): Promise<void> {
    if (!el) throw new Error('field not rendered')
    el.value = value
    el.dispatchEvent(new Event('input'))
    await flush()
  }

  async function chooseMethod(value: string): Promise<void> {
    const select = host?.querySelector<HTMLSelectElement>('select.v-select__field')
    if (!select) throw new Error('no method select')
    select.value = value
    select.dispatchEvent(new Event('change'))
    await flush()
  }

  async function save(): Promise<void> {
    button('Сохранить')?.click()
    await flush()
  }

  function sentDetails(): Record<string, unknown> {
    const call = vi.mocked(mastersApi.updatePayoutDetails).mock.calls[0]
    if (!call) throw new Error('nothing was saved')
    return call[0].details as Record<string, unknown>
  }

  const formError = (): string =>
    Array.from(host?.querySelectorAll('.finance-view__payout-form .v-field-error--open') ?? [])
      .map((el) => el.textContent?.trim())
      .join('|')

  const NOT_AN_ADDRESS = 'Это не похоже на адрес почты.'

  describe('bank transfer', () => {
    const IBAN = 'DE89370400440532013000'
    const bank = (details: Record<string, string>): PayoutDetails => ({
      method: 'bank_transfer',
      details,
    })

    it('keeps the stored bank name with its account, however the IBAN is spelled', async () => {
      await openForm(bank({ iban: IBAN, bank_name: 'N26' }))

      await type(input(), 'de89 3704 0044 0532 0130 00')
      await save()

      expect(sentDetails()).toEqual({ iban: 'de89 3704 0044 0532 0130 00', bank_name: 'N26' })
    })

    it('keeps a bank name stored without an IBAN', async () => {
      await openForm(bank({ bank_name: 'N26' }))

      await type(input(), IBAN)
      await save()

      expect(sentDetails()).toEqual({ iban: IBAN, bank_name: 'N26' })
    })

    it('drops the bank name when the account changes: it belongs to the old one', async () => {
      await openForm(bank({ iban: IBAN, bank_name: 'N26' }))

      await type(input(), 'GB29NWBK60161331926819')
      await save()

      expect(sentDetails()).toEqual({ iban: 'GB29NWBK60161331926819' })
    })

    it('does not carry a bank name over from another method', async () => {
      await openForm({ method: 'paypal', details: { email: 'm@example.com', bank_name: 'N26' } })

      await chooseMethod('bank_transfer')
      await type(input(), IBAN)
      await save()

      expect(sentDetails()).toEqual({ iban: IBAN })
    })

    it('spares the IBAN and the BIC the keyboard help that rewrites codes', async () => {
      await openForm(bank({ iban: IBAN }))

      for (const el of [input(0), input(2)]) {
        expect(el.getAttribute('autocomplete')).toBe('off')
        expect(el.getAttribute('autocapitalize')).toBe('characters')
        expect(el.getAttribute('autocorrect')).toBe('off')
        expect(el.getAttribute('spellcheck')).toBe('false')
      }
    })
  })

  describe('PayPal', () => {
    it('stops the address at 254 characters and judges it when the field is left', async () => {
      await openForm(null)
      await chooseMethod('paypal')
      expect(input().maxLength).toBe(254)

      await type(input(), 'anna')
      expect(formError()).toBe('')

      input().dispatchEvent(new FocusEvent('blur'))
      await flush()
      expect(formError()).toBe(NOT_AN_ADDRESS)
    })

    it('does not save an address that is not one, and saves a corrected one', async () => {
      await openForm(null)
      await chooseMethod('paypal')

      await type(input(), 'anna@nowhere')
      await save()
      expect(mastersApi.updatePayoutDetails).not.toHaveBeenCalled()
      expect(formError()).toBe(NOT_AN_ADDRESS)
      expect(document.activeElement).toBe(input())

      await type(input(), 'anna@nowhere.org')
      await save()
      expect(sentDetails()).toEqual({ email: 'anna@nowhere.org' })
    })

    it('asks for an address when the field is empty, and stops asking once one is typed', async () => {
      await openForm(null)
      await chooseMethod('paypal')

      await save()
      expect(formError()).not.toBe('')
      expect(mastersApi.updatePayoutDetails).not.toHaveBeenCalled()

      await type(input(), 'a')
      expect(formError()).toBe('')
    })

    it('opens a stored value as it is, without an error, and forgets one after «Отмена»', async () => {
      await openForm({ method: 'paypal', details: { email: 'old-value' } })
      expect(input().value).toBe('old-value')
      expect(formError()).toBe('')

      input().dispatchEvent(new FocusEvent('blur'))
      await flush()
      expect(formError()).toBe(NOT_AN_ADDRESS)

      button('Отмена')?.click()
      await flush()
      host?.querySelector<HTMLElement>('.finance-view__add')?.click()
      await flush()
      expect(input().value).toBe('old-value')
      expect(formError()).toBe('')
    })

    it('forgets the error when the method is switched away and back', async () => {
      await openForm(null)
      await chooseMethod('paypal')
      await type(input(), 'anna')
      input().dispatchEvent(new FocusEvent('blur'))
      await flush()
      expect(formError()).toBe(NOT_AN_ADDRESS)

      await chooseMethod('revolut')
      await chooseMethod('paypal')

      expect(input().value).toBe('anna')
      expect(formError()).toBe('')
    })
  })

  describe('Revolut', () => {
    it('cleans a pasted phone number and leaves a tag as typed', async () => {
      await openForm(null)
      await chooseMethod('revolut')

      await type(input(), '+49 (170) 123-45-67')
      expect(input().value).toBe('+491701234567')

      await type(input(), '@anna.k-7')
      expect(input().value).toBe('@anna.k-7')
      await save()
      expect(sentDetails()).toEqual({ tag: '@anna.k-7' })
    })

    it('spares the tag the keyboard help', async () => {
      await openForm(null)
      await chooseMethod('revolut')

      expect(input().getAttribute('autocomplete')).toBe('off')
      expect(input().getAttribute('autocapitalize')).toBe('none')
      expect(input().getAttribute('autocorrect')).toBe('off')
      expect(input().getAttribute('spellcheck')).toBe('false')
    })
  })

  describe('card', () => {
    it('takes digits and spaces only, on a keypad of digits', async () => {
      await openForm(null)
      await chooseMethod('card')
      expect(input().getAttribute('inputmode')).toBe('numeric')
      expect(input().getAttribute('autocomplete')).toBe('cc-number')

      await type(input(), '4111-1111 1111x1111')
      expect(input().value).toBe('41111111 11111111')
    })

    it('keeps the name on the card with its number and shows it (FE-550)', async () => {
      vi.mocked(mastersApi.updatePayoutDetails).mockImplementation(async (body) => body)
      await openForm(null)
      await chooseMethod('card')
      await type(input(), '4111 1111 1111 1234')
      await type(input(1), '  IVAN IVANOV  ')
      await save()

      expect(sentDetails()).toEqual({
        card_number: '4111111111111234',
        account_holder: 'IVAN IVANOV',
      })
      expect(pick('.finance-view__card-name')).toContain('IVAN IVANOV')
    })

    it('opens a stored card with its name and keeps it through a save (FE-550)', async () => {
      const stored = { card_number: '4111111111111234', account_holder: 'IVAN IVANOV' }
      await openForm({ method: 'card', details: stored })
      expect(input(1).value).toBe('IVAN IVANOV')

      await save()

      expect(sentDetails()).toEqual(stored)
    })

    it.each([
      ['bank_transfer', { iban: 'DE89370400440532013000' }, 'card'],
      ['card', { card_number: '4111111111111234' }, 'bank_transfer'],
    ] as const)(
      'does not move the stored name of %s to the other method (FE-550)',
      async (method, details, other) => {
        await openForm({ method, details: { ...details, account_holder: 'ACME LLC' } })
        const holder = (): HTMLInputElement | undefined =>
          Array.from(host?.querySelectorAll<HTMLInputElement>('input') ?? []).find(
            (el) => el.value === 'ACME LLC',
          )
        expect(holder()).toBeDefined()

        await chooseMethod(other)
        expect(holder()).toBeUndefined()

        await chooseMethod(method)
        expect(holder()).toBeDefined()
      },
    )

    it('forgets a typed name with the form it was typed in (FE-550)', async () => {
      await openForm(null)
      await chooseMethod('card')
      await type(input(1), 'IVAN IVANOV')
      button('Отмена')?.click()
      await flush()

      button('Добавить метод оплаты')?.click()
      await flush()
      await chooseMethod('card')

      expect(input(1).value).toBe('')
    })

    it('sends the number alone when no name is typed (FE-550)', async () => {
      await openForm(null)
      await chooseMethod('card')
      await type(input(), '4111 1111 1111 1234')
      await type(input(1), '   ')
      await save()

      expect(sentDetails()).toEqual({ card_number: '4111111111111234' })
    })
  })

  describe('the amount to withdraw', () => {
    it('is a text field: a minus, a letter and an exponent stay out of it', async () => {
      mount()
      await flush()
      expect(amountField()?.type).toBe('text')
      expect(amountField()?.getAttribute('inputmode')).toBe('decimal')

      await type(amountField(), '100')
      for (const refused of ['-100', '1e3', '100€']) {
        await type(amountField(), refused)
        expect(amountField()?.value).toBe('100')
      }
    })

    it('takes a comma as the decimal mark', async () => {
      mount()
      await flush()

      await type(amountField(), '123,45')
      button('Запросить вывод')?.click()
      await flush()

      expect(mastersApi.createWithdrawal).toHaveBeenCalledWith(12345, expect.any(String))
    })

    // The parser alone would cut "250.555" to 250.55 and send that, and read
    // "1.000" as one unit of money below the minimum.
    it.each(['1,000.50', '250.555', '1.000'])(
      'leaves %j on show, says it is not an amount, and does not send it',
      async (typed) => {
        mount()
        await flush()

        await type(amountField(), typed)
        button('Запросить вывод')?.click()
        await flush()

        expect(amountField()?.value).toBe(typed)
        expect(pick('#err-amount')).toContain('Введите корректную сумму')
        expect(button('Запросить вывод')?.disabled).toBe(true)
        expect(mastersApi.createWithdrawal).not.toHaveBeenCalled()
      },
    )
  })
})
