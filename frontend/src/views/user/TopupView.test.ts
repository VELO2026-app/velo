// =============================================================================
// VELO Frontend -- TopupView Screen Tests (T8, PROMPT №432; velpay FE-379)
// =============================================================================
//
// The money-in door. The amount limits come ONLY from the backend's options;
// "Top up" issues an invoice and shows velpay's page in a window; the outcome
// is read at the backend (useTopupFlow, tested on its own). Mount idiom copied
// from MyBookingsView.test.ts (createApp + happy-dom, real Pinia + Colada).
//
// PATTERN: hybrid, and the test mocks each half at ITS OWN layer --
//   - balance display is store-backed: useBalanceStore is REAL over a mocked
//     @/stores/auth (the guards.test.ts trick);
//   - the options, the issue and the status read are the seam @/api/payments;
//   - the payment window is a stand-in: its signal rules have their own test
//     (VelpayWindow.test.ts), here it is only "open with this address".
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import TopupView from '@/views/user/TopupView.vue'
import * as paymentsApi from '@/api/payments'
import * as practicesApi from '@/api/practices'
import { readBookingTopup, saveBookingTopup, type BookingTopup } from '@/composables/bookingTopup'
import { ApiResponseError } from '@/api/client'
import { formatMoney } from '@/utils/format'
import type { TopupInvoice, TopupInvoiceStatus, TopupOptions } from '@/api/payments'
import type { PracticeResponse } from '@/api/types'

// importOriginal keeps the types and nothing else real: every call is a seam.
vi.mock('@/api/payments')
vi.mock('@/api/practices')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

const routeQuery: Record<string, string | string[]> = {}
const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: routeQuery }),
  useRouter: () => ({
    push,
    back,
    replace,
    resolve: (to: { name: string; params: { id: string } }) => ({
      fullPath: `/${to.name}/${to.params.id}`,
    }),
  }),
}))

// The payment window: open or not, and which address; a button stands for velpay.close.
const closeWindow = vi.hoisted(() => ({ emit: (): void => {} }))
vi.mock('@/components/shared/VelpayWindow.vue', async () => {
  const { defineComponent: define, h: render } = await import('vue')
  return {
    default: define({
      props: ['open', 'url', 'externalHosts'],
      emits: ['close'],
      setup(props, { emit }) {
        closeWindow.emit = () => emit('close')
        return () =>
          props.open
            ? render('div', { class: 'window-stub', 'data-url': props.url }, [
                render(
                  'span',
                  { class: 'window-hosts' },
                  (props.externalHosts as string[]).join(','),
                ),
              ])
            : null
      },
    }),
  }
})

// Dependency store, not under test -- mutable module-scope state behind getters.
const authState: { user: { id?: string; balance_cents: number } | null } = { user: null }
const fetchMe = vi.fn()
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
    fetchMe,
  }),
}))

function options(overrides: Partial<TopupOptions> = {}): TopupOptions {
  return {
    currency: 'eur',
    min_cents: 100,
    max_cents: 100000,
    channels: [],
    external_hosts: ['pay.agent.example'],
    ...overrides,
  }
}

function invoice(overrides: Partial<TopupInvoice> = {}): TopupInvoice {
  return {
    invoice_id: 'inv-1',
    status: 'issued',
    amount_cents: 1000,
    currency: 'eur',
    url: 'https://pay.example.com/#signed.token',
    expires_at: '2026-12-10T12:00:00Z',
    ...overrides,
  }
}

function status(overrides: Partial<TopupInvoiceStatus> = {}): TopupInvoiceStatus {
  return {
    invoice_id: 'inv-1',
    status: 'issued',
    last_code: null,
    amount_cents: 1000,
    currency: 'eur',
    ...overrides,
  }
}

const getOptions = vi.mocked(paymentsApi.getTopupOptions)
const issue = vi.mocked(paymentsApi.createTopup)
const read = vi.mocked(paymentsApi.getTopupInvoice)
const getPractice = vi.mocked(practicesApi.getPractice)

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(defineComponent({ render: () => h(TopupView) })).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

// Options (Colada) -> awaited fetch + the entry's state update + the re-render
// (velo-idiom §3). Under fake timers a real setTimeout never fires: advance by 0.
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
  else await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function presets(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.topup__preset') ?? [])
}

function submitBtn(): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes('Пополнить'),
  )
}

function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

function toggleCustom(): void {
  host?.querySelector<HTMLElement>('.topup__custom-toggle')?.click()
}

function customInput(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('.topup__custom input') ?? null
}

function typeCustom(value: string): void {
  const input = customInput()
  if (!input) throw new Error('custom input is not rendered -- call toggleCustom() first')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

/** Mount with the options answered and the form drawn. */
async function mountForm(): Promise<void> {
  mount()
  await flush()
}

/** Press "Top up" with the default amount: the window opens. */
async function pressTopup(): Promise<void> {
  submitBtn()?.click()
  await flush()
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  authState.user = { balance_cents: 0 }
  fetchMe.mockReset().mockResolvedValue(undefined)
  getOptions.mockReset().mockResolvedValue(options())
  issue.mockReset().mockResolvedValue(invoice())
  read.mockReset().mockResolvedValue(status())
  toastError.mockReset()
  push.mockReset()
  back.mockReset()
  replace.mockReset()
  for (const key of Object.keys(routeQuery)) delete routeQuery[key]
  localStorage.clear()
  getPractice.mockReset().mockResolvedValue({ is_booked: false } as PracticeResponse)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
})

describe('TopupView', () => {
  describe('balance', () => {
    it('renders the balance the auth store actually holds, through the real balance store', async () => {
      authState.user = { balance_cents: 1500 }
      await mountForm()

      expect(text()).toContain('15,00')
    })

    it('a zero balance renders as money, not as «Бесплатно»', async () => {
      authState.user = { balance_cents: 0 }
      await mountForm()

      expect(text()).toContain('0,00')
      expect(text()).not.toContain('Бесплатно')
    })

    it('refreshes the balance from the API on mount', async () => {
      await mountForm()

      expect(fetchMe).toHaveBeenCalledTimes(1)
    })
  })

  describe('the options (limits come only from the backend)', () => {
    it('shows a loader and no form while the options are on the way', async () => {
      getOptions.mockReturnValue(new Promise(() => {}))
      mount()
      await nextTick()

      expect(host?.querySelector('.v-loader')).not.toBeNull()
      expect(presets()).toHaveLength(0)
      expect(submitBtn()).toBeUndefined()
    })

    it('says the limits it was given, in the instance currency', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 500, max_cents: 150000 }))
      await mountForm()

      expect(text()).toContain(`От ${formatMoney(500, 'eur')} до ${formatMoney(150000, 'eur')}`)
    })

    it('draws no form when the options failed, and a retry asks again', async () => {
      getOptions.mockRejectedValue(new ApiResponseError(500, 'boom', 'internal_error'))
      await mountForm()

      expect(presets()).toHaveLength(0)
      expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
      getOptions.mockClear().mockResolvedValue(options())
      buttonByText('Повторить')?.click()
      await flush()

      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(presets().length).toBeGreaterThan(0)
    })

    it('says the top-up is closed when no channel is available (null limits)', async () => {
      getOptions.mockResolvedValue(options({ min_cents: null, max_cents: null }))
      await mountForm()

      expect(text()).toContain('Пополнение сейчас недоступно')
      expect(presets()).toHaveLength(0)
      expect(submitBtn()).toBeUndefined()
      // Not a load failure: the e2e crash detector must not count it as one.
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
    })

    it('says the same when the backend refuses the options with no_payment_method', async () => {
      getOptions.mockRejectedValue(new ApiResponseError(503, 'none', 'no_payment_method'))
      await mountForm()

      expect(text()).toContain('Пополнение сейчас недоступно')
      expect(submitBtn()).toBeUndefined()
    })

    it('says the same when no payment service is connected (no_payment_service)', async () => {
      getOptions.mockRejectedValue(new ApiResponseError(503, 'none', 'no_payment_service'))
      await mountForm()

      expect(text()).toContain('Пополнение сейчас недоступно')
      expect(submitBtn()).toBeUndefined()
      // A deliberate state, not a load failure: no error state, and the e2e crash detector stays quiet.
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(text()).not.toContain('Не удалось загрузить')
    })
  })

  // The screen is on Colada with staleTime 0: every return to the app (focus,
  // visibilitychange) asks the limits again while the cached answer stays.
  describe('a return to the app (the background refresh of the limits)', () => {
    function returnToApp(): void {
      document.dispatchEvent(new Event('visibilitychange'))
    }

    it('keeps the form on screen while the limits are asked again, then takes the new ones', async () => {
      await mountForm()
      let answer!: (value: TopupOptions) => void
      getOptions.mockClear().mockReturnValue(new Promise((resolve) => (answer = resolve)))

      returnToApp()
      await flush()

      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(host?.querySelector('.topup__loader')).toBeNull()
      expect(presets()).toHaveLength(4)
      expect(submitBtn()).toBeDefined()

      answer(options({ min_cents: 2000, max_cents: 50000 }))
      await flush()

      expect(text()).toContain(`От ${formatMoney(2000, 'eur')} до ${formatMoney(50000, 'eur')}`)
      expect(submitBtn()?.textContent).toContain('20,00')
    })

    it('keeps the form when the refresh fails: the failure screen is for a form that never loaded', async () => {
      await mountForm()
      getOptions.mockClear().mockRejectedValue(new ApiResponseError(500, 'boom', 'internal_error'))

      returnToApp()
      await flush()

      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(presets()).toHaveLength(4)
      expect(submitBtn()).toBeDefined()
    })

    it('does not touch an open payment window or the invoice under it', async () => {
      await mountForm()
      await pressTopup()
      getOptions.mockClear().mockResolvedValue(options({ min_cents: 2000, max_cents: 50000 }))

      returnToApp()
      await flush()

      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(host?.querySelector('.window-stub')?.getAttribute('data-url')).toBe(
        'https://pay.example.com/#signed.token',
      )
      expect(issue).toHaveBeenCalledTimes(1)
    })
  })

  describe('amount selection', () => {
    it('offers the four quick picks that fit the limits', async () => {
      await mountForm()

      const labels = presets().map((b) => b.textContent?.trim())
      expect(labels).toHaveLength(4)
      expect(labels.join('|')).toContain('5,00')
      expect(labels.join('|')).toContain('10,00')
      expect(labels.join('|')).toContain('20,00')
      expect(labels.join('|')).toContain('50,00')
    })

    it('hides the quick picks outside the limits', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 1000, max_cents: 2000 }))
      await mountForm()

      const labels = presets().map((b) => b.textContent?.trim())
      expect(labels).toHaveLength(2)
      expect(labels.join('|')).toContain('10,00')
      expect(labels.join('|')).toContain('20,00')
      expect(labels.join('|')).not.toContain('5,00')
      expect(labels.join('|')).not.toContain('50,00')
    })

    it('defaults to 10 and says so on the button', async () => {
      await mountForm()

      expect(submitBtn()?.textContent).toContain('10,00')
      expect(presets()[1]?.className).toContain('topup__preset--active')
    })

    it('defaults to the first pick that fits when 10 does not', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 2000, max_cents: 100000 }))
      await mountForm()

      expect(submitBtn()?.textContent).toContain('20,00')
    })

    it('goes straight to a custom amount at the minimum when no quick pick fits', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 600, max_cents: 900 }))
      await mountForm()

      expect(presets()).toHaveLength(0)
      expect(host?.querySelector('.topup__custom-toggle')).toBeNull()
      expect(customInput()?.value).toBe('6.00')
      expect(submitBtn()?.textContent).toContain('6,00')
      expect(submitBtn()?.disabled).toBe(false)
    })

    it('picking a quick pick issues THAT amount in cents', async () => {
      await mountForm()

      presets()[3]?.click() // 50
      await flush()
      await pressTopup()

      expect(issue).toHaveBeenCalledWith(5000, expect.any(String))
    })

    it('picking a quick pick clears a previously typed custom amount', async () => {
      await mountForm()

      toggleCustom()
      await flush()
      typeCustom('300')
      await flush()
      expect(submitBtn()?.textContent).toContain('300,00')

      presets()[0]?.click() // 5
      await flush()

      expect(submitBtn()?.textContent).toContain('5,00')
      expect(customInput()).toBeNull()
      await pressTopup()
      expect(issue).toHaveBeenCalledWith(500, expect.any(String))
    })

    it('"another amount" is a native button that reports its pressed state', async () => {
      await mountForm()

      const toggle = host?.querySelector<HTMLButtonElement>('.topup__custom-toggle')
      expect(toggle?.tagName).toBe('BUTTON')
      expect(toggle?.getAttribute('type')).toBe('button')
      expect(toggle?.getAttribute('aria-pressed')).toBe('false')
      toggleCustom()
      await flush()
      expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    })
  })

  describe('custom amount against the limits', () => {
    it('converts the typed string to cents WITHOUT float math', async () => {
      // FP-03: parseFloat('0.575') * 100 rounds to 57, not 58.
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('15.99')
      await flush()
      await pressTopup()

      expect(issue).toHaveBeenCalledWith(1599, expect.any(String))
    })

    it('blocks an amount below the minimum and names the minimum', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 500, max_cents: 100000 }))
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('4.99')
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(text()).toContain('Минимальная сумма — 5,00')
      await pressTopup()
      expect(issue).not.toHaveBeenCalled()
    })

    it('blocks an amount above the maximum and names the maximum', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 100, max_cents: 20000 }))
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('200.01')
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(text()).toContain('Максимальная сумма — 200,00')
    })

    it('lets the amounts exactly at the limits through', async () => {
      getOptions.mockResolvedValue(options({ min_cents: 500, max_cents: 20000 }))
      await mountForm()
      toggleCustom()
      await flush()

      typeCustom('5')
      await flush()
      expect(submitBtn()?.disabled).toBe(false)
      typeCustom('200')
      await flush()
      expect(submitBtn()?.disabled).toBe(false)
    })

    it('an empty custom field blocks submit', async () => {
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('')
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
    })

    it('a negative amount is wiped from the field and cannot be submitted', async () => {
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('-5')
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(customInput()?.value).toBe('')
    })

    it('reads a typed comma as the decimal point and keeps an "e" out (FE-550)', async () => {
      await mountForm()
      toggleCustom()
      await flush()
      typeCustom('15,99')
      await flush()
      typeCustom('1e3')
      await flush()

      expect(customInput()?.value).toBe('15,99')
      expect(customInput()?.getAttribute('inputmode')).toBe('decimal')
      await pressTopup()
      expect(issue).toHaveBeenCalledWith(1599, expect.any(String))
    })

    // Limits wide enough that "1,00", the amount a cut draft would hold, is payable.
    it.each(['1,000.50', '1,000', '10.555'])(
      '%j typed key by key stays as typed, says so and is not sent (FE-550)',
      async (typed) => {
        getOptions.mockResolvedValue(options({ min_cents: 100, max_cents: 10_000_000 }))
        await mountForm()
        toggleCustom()
        await flush()
        for (const key of typed) {
          typeCustom(`${customInput()?.value ?? ''}${key}`)
          await flush()
        }

        expect(customInput()?.value).toBe(typed)
        expect(text()).toContain('Проверьте введённые данные')
        expect(submitBtn()?.disabled).toBe(true)
        await pressTopup()
        expect(issue).not.toHaveBeenCalled()
      },
    )
  })

  describe('a shortfall from a booking (?amount_cents=)', () => {
    it('fills the amount field with the shortfall', async () => {
      routeQuery['amount_cents'] = '2550'
      await mountForm()

      expect(customInput()?.value).toBe('25.50')
      expect(submitBtn()?.textContent).toContain('25,50')
      await pressTopup()
      expect(issue).toHaveBeenCalledWith(2550, expect.any(String))
    })

    it('lifts a shortfall below the minimum to the minimum', async () => {
      routeQuery['amount_cents'] = '300'
      getOptions.mockResolvedValue(options({ min_cents: 1000, max_cents: 100000 }))
      await mountForm()

      expect(customInput()?.value).toBe('10.00')
    })

    it('cuts a shortfall above the maximum to the maximum', async () => {
      routeQuery['amount_cents'] = '999999'
      getOptions.mockResolvedValue(options({ min_cents: 100, max_cents: 5000 }))
      await mountForm()

      expect(customInput()?.value).toBe('50.00')
    })

    it.each([
      ['junk', 'abc'],
      ['zero', '0'],
      ['negative', '-5'],
      ['fractional', '12.5'],
      ['beyond 32 bits', '99999999999'],
    ])('ignores a shortfall that is %s', async (_name, value) => {
      routeQuery['amount_cents'] = value
      await mountForm()

      expect(customInput()).toBeNull()
      expect(submitBtn()?.textContent).toContain('10,00')
    })

    it('takes the first of a repeated parameter', async () => {
      routeQuery['amount_cents'] = ['2000', '3000']
      await mountForm()

      expect(customInput()?.value).toBe('20.00')
    })
  })

  describe('issuing the invoice', () => {
    it('opens the payment window on the invoice address', async () => {
      await mountForm()
      expect(host?.querySelector('.window-stub')).toBeNull()

      await pressTopup()

      expect(host?.querySelector('.window-stub')?.getAttribute('data-url')).toBe(
        'https://pay.example.com/#signed.token',
      )
    })

    it('hands the window the trusted hosts of the options, nothing from the signal', async () => {
      await mountForm()
      await pressTopup()

      expect(host?.querySelector('.window-hosts')?.textContent).toBe('pay.agent.example')
    })

    it('waits under the window, with the form gone', async () => {
      await mountForm()
      await pressTopup()

      expect(text()).toContain('Ждём оплату')
      expect(presets()).toHaveLength(0)
      expect(host?.querySelector('[role="status"]')).not.toBeNull()
    })

    it('does NOT issue twice when the button is clicked twice while in flight', async () => {
      issue.mockReturnValue(new Promise(() => {}))
      await mountForm()

      submitBtn()?.click()
      submitBtn()?.click()
      await flush()

      expect(issue).toHaveBeenCalledTimes(1)
      expect(submitBtn()?.disabled).toBe(true)
    })

    it('shows the refusal as a toast, keeps the form and frees the button', async () => {
      issue.mockRejectedValue(new ApiResponseError(503, 'none', 'no_payment_service'))
      await mountForm()
      await pressTopup()

      expect(toastError).toHaveBeenCalledWith(
        'Пополнение пока недоступно — нет работающих платёжных сервисов',
      )
      expect(presets().length).toBeGreaterThan(0)
      expect(submitBtn()?.disabled).toBe(false)
    })

    it('falls back to the generic message for an unmapped code', async () => {
      issue.mockRejectedValue(new ApiResponseError(500, 'boom', 'something_unmapped'))
      await mountForm()
      await pressTopup()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать платёж')
    })

    it('falls back to the generic message on a non-API error', async () => {
      issue.mockRejectedValue(new Error('network down'))
      await mountForm()
      await pressTopup()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать платёж')
    })

    it('reads the limits again when the backend says the amount is out of range', async () => {
      issue.mockRejectedValue(new ApiResponseError(422, 'out', 'amount_out_of_range'))
      await mountForm()
      getOptions.mockClear().mockResolvedValue(options({ min_cents: 2000, max_cents: 50000 }))
      await pressTopup()

      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Сумма вне допустимых пределов пополнения')
    })

    it('draws "not available" when the backend refuses with no_payment_method, once the options say so', async () => {
      issue.mockRejectedValue(new ApiResponseError(503, 'none', 'no_payment_method'))
      await mountForm()
      getOptions.mockClear().mockResolvedValue(options({ min_cents: null, max_cents: null }))
      await pressTopup()
      await flush()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(getOptions).toHaveBeenCalledTimes(1)
      expect(text()).toContain('Пополнение сейчас недоступно')
      expect(submitBtn()).toBeUndefined()
    })

    it('shows no window for an invoice the backend already has paid (a retry of a lost answer)', async () => {
      issue.mockResolvedValue(invoice({ status: 'paid' }))
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      await pressTopup()
      await flush()

      expect(host?.querySelector('.window-stub')).toBeNull()
      expect(text()).toContain('Баланс пополнен')
    })

    it('moves the choice when the limits move under a quick pick', async () => {
      issue.mockRejectedValue(new ApiResponseError(422, 'out', 'amount_out_of_range'))
      await mountForm()
      getOptions.mockClear().mockResolvedValue(options({ min_cents: 2000, max_cents: 50000 }))
      await pressTopup()
      await flush()

      expect(
        presets()
          .map((b) => b.textContent?.trim())
          .join('|'),
      ).not.toContain('5,00 ')
      expect(submitBtn()?.textContent).toContain('20,00')
    })
  })

  describe('the outcome (read at the backend, never from the window)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    it('a close signal alone credits nothing: the screen keeps asking', async () => {
      await mountForm()
      await pressTopup()
      fetchMe.mockClear()

      closeWindow.emit()
      await flush()

      expect(host?.querySelector('.window-stub')).toBeNull()
      expect(text()).toContain('Проверяем оплату')
      expect(text()).not.toContain('Баланс пополнен')
      expect(fetchMe).not.toHaveBeenCalled()
    })

    it('shows the success and refreshes the balance when the backend says paid', async () => {
      read.mockResolvedValue(status({ status: 'paid', amount_cents: 1000 }))
      authState.user = { balance_cents: 1000 }
      await mountForm()
      await pressTopup()
      fetchMe.mockClear()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(text()).toContain('Баланс пополнен')
      expect(text()).toContain('Зачислено 10,00')
      expect(host?.querySelector('.window-stub')).toBeNull()
      expect(fetchMe).toHaveBeenCalledTimes(1)
    })

    it('leaves the success screen by going back, or to the dashboard when there is no history', async () => {
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      buttonByText('Готово')?.click()
      await flush()

      expect(replace).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })

    it('shows the phrase of the velpay code when the invoice is refused', async () => {
      read.mockResolvedValue(status({ status: 'refused', last_code: 'bad_currency' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(text()).toContain('Оплата не прошла')
      expect(text()).toContain('Оплата в этой валюте здесь недоступна.')
      expect(text()).not.toContain('bad_currency')
      expect(buttonByText('Оплатить ещё раз')).toBeUndefined()
    })

    it('offers to pay the same invoice again after a failed attempt', async () => {
      read.mockResolvedValue(status({ last_code: 'declined' }))
      await mountForm()
      await pressTopup()
      closeWindow.emit()
      await flush()
      await vi.advanceTimersByTimeAsync(3000)
      await flush()

      expect(text()).toContain('Платёжная система отклонила оплату')
      buttonByText('Оплатить ещё раз')?.click()
      await flush()

      expect(host?.querySelector('.window-stub')?.getAttribute('data-url')).toBe(
        'https://pay.example.com/#signed.token',
      )
      expect(issue).toHaveBeenCalledTimes(1)
    })

    it('says on the failure screen of an unpaid invoice that a payment on its way is counted, and turns to success when it lands', async () => {
      read
        .mockResolvedValueOnce(status({ last_code: 'declined' }))
        .mockResolvedValueOnce(status({ last_code: 'declined' }))
        .mockResolvedValue(status({ status: 'paid', last_code: 'declined' }))
      await mountForm()
      await pressTopup()
      closeWindow.emit()
      await flush()
      await vi.advanceTimersByTimeAsync(3000)
      await flush()

      expect(text()).toContain('Платёжная система отклонила оплату')
      expect(text()).toContain('баланс обновится сам')

      await vi.advanceTimersByTimeAsync(5000)
      await flush()

      expect(text()).toContain('Баланс пополнен')
      expect(text()).not.toContain('Платёжная система отклонила оплату')
    })

    it('says the same on an expired invoice (a payment can land after it) but not on a refused one', async () => {
      read.mockResolvedValue(status({ status: 'expired', last_code: 'cancelled' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(text()).toContain('Срок оплаты истёк')
      expect(text()).not.toContain('Вы закрыли форму оплаты')
      expect(text()).toContain('баланс обновится сам')
    })

    it('does not promise a late payment on an invoice the backend refused', async () => {
      read.mockResolvedValue(status({ status: 'refused', last_code: 'bad_currency' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(text()).toContain('Оплата в этой валюте здесь недоступна.')
      expect(text()).not.toContain('баланс обновится сам')
    })

    it('goes back to the amount from a failure, with a new invoice on the next press', async () => {
      read.mockResolvedValue(status({ status: 'expired' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()
      expect(text()).toContain('Срок оплаты истёк')

      buttonByText('Выбрать сумму заново')?.click()
      await flush()
      expect(presets().length).toBeGreaterThan(0)
      await pressTopup()

      expect(issue).toHaveBeenCalledTimes(2)
      expect(issue.mock.calls[1]?.[1]).not.toBe(issue.mock.calls[0]?.[1])
    })

    it('says "not confirmed yet" and claims nothing when the budget runs out', async () => {
      await mountForm()
      await pressTopup()
      closeWindow.emit()
      await flush()
      await vi.advanceTimersByTimeAsync(3000 * 40)
      await flush()

      expect(text()).toContain('Оплата пока не подтверждена')
      expect(text()).not.toContain('Баланс пополнен')
    })

    it('lets the person leave the waiting screen for the amount', async () => {
      await mountForm()
      await pressTopup()
      closeWindow.emit()
      await flush()

      buttonByText('Вернуться к выбору суммы')?.click()
      await flush()

      expect(presets().length).toBeGreaterThan(0)
    })
  })

  describe('a top-up made for a booking (FE-561)', () => {
    const session = { practiceId: 'p1', waitlistId: null }
    const toPractice = { name: 'practice-detail', params: { id: 'p1' } }

    function remember(overrides: Partial<BookingTopup> = {}): void {
      saveBookingTopup('u1', {
        ...session,
        invoiceId: 'inv-1',
        amountCents: 1000,
        credited: false,
        autoReturn: true,
        ...overrides,
      })
    }

    beforeEach(() => {
      vi.useFakeTimers()
      authState.user = { id: 'u1', balance_cents: 0 }
      routeQuery['practice_id'] = 'p1'
    })

    it('remembers the session and the invoice when the window opens', async () => {
      await mountForm()
      await pressTopup()

      expect(readBookingTopup('u1')).toMatchObject({
        ...session,
        invoiceId: 'inv-1',
        amountCents: 1000,
        credited: false,
        autoReturn: true,
      })
    })

    it('takes the person to the confirmation of the same booking once credited', async () => {
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(readBookingTopup('u1')?.credited).toBe(true)
    })

    it('takes a freed spot back to its confirmation screen', async () => {
      routeQuery['waitlist_id'] = 'w1'
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(replace).toHaveBeenCalledWith({ name: 'waitlist-confirm', params: { id: 'w1' } })
    })

    it('opened anew, waits for the known invoice instead of asking for an amount', async () => {
      remember()
      mount()
      await flush()

      expect(text()).toContain('Проверяем оплату')
      expect(text()).toContain('Вы ещё не записаны')
      expect(presets()).toHaveLength(0)
      expect(read).toHaveBeenCalledWith('inv-1')
      expect(issue).not.toHaveBeenCalled()

      read.mockResolvedValue(status({ status: 'paid' }))
      await vi.advanceTimersByTimeAsync(3000)
      await flush()

      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(issue).not.toHaveBeenCalled()
    })

    it('an unconfirmed payment can be asked about again, with no second invoice', async () => {
      remember()
      mount()
      await flush()
      await vi.advanceTimersByTimeAsync(3000 * 40)
      await flush()
      expect(text()).toContain('Оплата пока не подтверждена')
      expect(text()).toContain('Вы ещё не записаны — не платите повторно.')

      read.mockClear().mockResolvedValue(status({ status: 'paid' }))
      buttonByText('Проверить снова')?.click()
      await flush()

      expect(read).toHaveBeenCalledWith('inv-1')
      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(issue).not.toHaveBeenCalled()
    })

    it('a session booked already is shown, and the top-up is forgotten', async () => {
      getPractice.mockResolvedValue({ is_booked: true } as PracticeResponse)
      remember()
      mount()
      await flush()

      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(readBookingTopup('u1')).toBeNull()
    })

    it('goes "back" when the booking screen is the entry behind, and the return stays on', async () => {
      window.history.replaceState({ back: '/practice-detail/p1' }, '')
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()
      app?.unmount()
      app = null

      expect(back).toHaveBeenCalledTimes(1)
      expect(replace).not.toHaveBeenCalled()
      expect(readBookingTopup('u1')).toMatchObject({ credited: true, autoReturn: true })
      window.history.replaceState(null, '')
    })

    it('a resumed invoice with a failed attempt asks again instead of leading to a second payment', async () => {
      read.mockResolvedValue(status({ last_code: 'declined' }))
      remember()
      mount()
      await flush()
      await vi.advanceTimersByTimeAsync(3000 * 2)
      await flush()

      expect(text()).toContain('Платёжная система отклонила оплату')
      // A payment on its way may still land, and the person is told so.
      expect(text()).toContain('баланс обновится сам')
      expect(buttonByText('Оплатить ещё раз')).toBeUndefined()
      expect(buttonByText('Проверить снова')).toBeDefined()
      expect(buttonByText('Выбрать сумму заново')).toBeDefined()
      expect(readBookingTopup('u1')).not.toBeNull()

      read.mockClear().mockResolvedValue(status({ status: 'paid' }))
      buttonByText('Проверить снова')?.click()
      await flush()

      expect(read).toHaveBeenCalledWith('inv-1')
      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(issue).not.toHaveBeenCalled()
    })

    it('a credited record read again keeps its age', async () => {
      remember({ credited: true })
      const savedAt = readBookingTopup('u1')?.savedAt
      vi.advanceTimersByTime(59 * 60 * 1000)
      read.mockResolvedValue(status({ status: 'paid' }))
      mount()
      await flush()

      expect(replace).toHaveBeenCalledWith(toPractice)
      expect(readBookingTopup('u1')?.savedAt).toBe(savedAt)
    })

    it('a record of a freed spot is not taken up by a top-up without one', async () => {
      remember({ waitlistId: 'w1' })
      await mountForm()

      expect(presets().length).toBeGreaterThan(0)
      expect(read).not.toHaveBeenCalled()
    })

    it('waiting again turns the return at the start of the app back on', async () => {
      remember({ autoReturn: false })
      mount()
      await flush()

      expect(readBookingTopup('u1')?.autoReturn).toBe(true)
    })

    it('a booking read that answers after the payment is confirmed moves the person once', async () => {
      let answer: (practice: never) => void = () => {}
      vi.mocked(practicesApi.getPractice).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      read.mockResolvedValue(status({ status: 'paid' }))
      remember()
      mount()
      await flush()
      expect(replace).toHaveBeenCalledTimes(1)

      answer({ is_booked: true } as never)
      await flush()

      expect(replace).toHaveBeenCalledTimes(1)
      expect(readBookingTopup('u1')?.credited).toBe(true)
    })

    it('a booking read that fails leaves the payment check running', async () => {
      getPractice.mockRejectedValue(new TypeError('net'))
      remember()
      mount()
      await flush()

      expect(text()).toContain('Проверяем оплату')
      expect(replace).not.toHaveBeenCalled()
    })

    it('a booking read that answers after the screen is gone leads nowhere', async () => {
      let answer: (practice: PracticeResponse) => void = () => {}
      getPractice.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      remember()
      mount()
      await flush()
      app?.unmount()
      app = null
      answer({ is_booked: true } as PracticeResponse)
      await flush()

      expect(replace).not.toHaveBeenCalled()
    })

    it('does not resume the invoice of another session', async () => {
      remember({ practiceId: 'p2' })
      await mountForm()

      expect(presets().length).toBeGreaterThan(0)
      expect(read).not.toHaveBeenCalled()
    })

    it('forgets an invoice that ended without money', async () => {
      read.mockResolvedValue(status({ status: 'expired' }))
      await mountForm()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(readBookingTopup('u1')).toBeNull()
    })

    it('stops leading back once the person leaves the wait', async () => {
      await mountForm()
      await pressTopup()
      app?.unmount()
      app = null

      expect(readBookingTopup('u1')).toMatchObject({ invoiceId: 'inv-1', autoReturn: false })
    })

    it('a top-up from the profile stays a top-up: nothing resumed, nowhere led', async () => {
      delete routeQuery['practice_id']
      remember()
      read.mockResolvedValue(status({ status: 'paid' }))
      await mountForm()
      expect(read).not.toHaveBeenCalled()
      await pressTopup()
      await vi.advanceTimersByTimeAsync(2000)
      await flush()

      expect(text()).toContain('Баланс пополнен')
      expect(replace).not.toHaveBeenCalled()
      expect(readBookingTopup('u1')).toMatchObject({ credited: false, autoReturn: true })
    })
  })
})
