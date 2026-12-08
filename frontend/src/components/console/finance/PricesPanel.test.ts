// =============================================================================
// VELO Frontend -- PricesPanel, PriceEditor and BillableRuleCard tests (FE-356)
// =============================================================================
//
// What the price screen owns: it writes the data layer's values as they come
// (in the data's currency), sends a new value with the day it starts on -- any
// day, the server says which are closed --, refuses what is not a change before
// asking, shows a saved value even when reading it back fails, keeps what was
// typed over a background refetch, and saves the billing rule as one piece.
// The invented values of the demo are api/financePrices.test.ts. The seam
// mocked is @/api/financePrices.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import PricesPanel from '@/components/console/finance/PricesPanel.vue'
import { ApiResponseError } from '@/api/client'
import * as pricesApi from '@/api/financePrices'
import type { FinancePrices, Priced } from '@/api/financePrices'
import { applyInstanceConfig } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/financePrices')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function priced(cents: number, from = '2026-06-01'): Priced {
  const current = {
    amount_cents: cents,
    effective_from: from,
    effective_to: null,
    changed_by_name: 'Admin A',
  }
  return {
    currency: 'PLN',
    current,
    history: [
      current,
      {
        amount_cents: cents - 100_00,
        effective_from: '2025-06-01',
        effective_to: '2026-05-31',
        changed_by_name: 'Admin B',
      },
    ],
  }
}

let data: FinancePrices

function fixture(): FinancePrices {
  return {
    currency: 'PLN',
    b2c_consultation: priced(2_400_00),
    default_master_rate: priced(900_00),
    rate_distribution: [
      { rate_cents: 1_200_00, masters: 1 },
      { rate_cents: 900_00, masters: 5 },
    ],
    companies: [
      { company_id: 'c1', company_name: 'Company one', current: priced(1_500_00).current },
      { company_id: 'c2', company_name: 'Company two', current: null },
    ],
    rule: {
      late_cancel_threshold_hours: 24,
      late_cancel_billable: true,
      no_show_billable: false,
      master_paid_late_cancel: true,
      master_paid_no_show: false,
    },
    platform_commission_pct: 12,
  }
}

let app: App | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 4; n++) await nextTick()
}

let refetch: () => Promise<void>

async function mount(): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/finance', name: 'console-finance' },
      { path: '/admin/masters', name: 'console-masters' },
      { path: '/admin/schools', name: 'console-schools' },
      { path: '/admin/schools/:id', name: 'console-schools-detail' },
    ].map((route) => ({ ...route, component: { render: () => null } })),
  })
  await router.push('/admin/finance')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { timezone: 'Europe/Kyiv' } as NonNullable<
    ReturnType<typeof useAuthStore>['user']
  >
  app = createApp(PricesPanel)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  const cache = app.runWithContext(() => useQueryCache())
  // What a window focus does: ask again over the values already shown.
  refetch = async () => {
    await cache.invalidateQueries()
    await flush()
  }
  await flush()
}

/** Text with every run of spaces (Intl uses no-break ones) as one space. */
function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}
function get<T extends Element = HTMLElement>(selector: string): T {
  const found = host?.querySelector<T>(selector)
  if (!found) throw new Error(`no ${selector}`)
  return found
}
const card = (id: string) => get(`[data-testid="${id}"]`)
function field(card: string, label: string): HTMLInputElement {
  const box = Array.from(get(`[data-testid="${card}"]`).querySelectorAll('.v-input')).find((el) =>
    text(el.querySelector('label')).startsWith(label),
  )
  const input = box?.querySelector('input')
  if (!input) throw new Error(`no field ${label} in ${card}`)
  return input
}
async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}
function button(scope: string, label: string): HTMLButtonElement {
  const found = Array.from(card(scope).querySelectorAll('button')).find((b) => text(b) === label)
  if (!found) throw new Error(`no button ${label} in ${scope}`)
  return found
}
async function save(scope = 'prices-b2c'): Promise<void> {
  get(`[data-testid="${scope}"] form`).dispatchEvent(
    new Event('submit', { bubbles: true, cancelable: true }),
  )
  await flush()
}
/** The reasons on screen: a closed row keeps its last text while it folds. */
const errors = (scope: string) =>
  Array.from(card(scope).querySelectorAll('.v-field-error--open')).map((el) => text(el))
const toggle = (key: string) => get<HTMLButtonElement>(`[data-testid="rule-${key}"]`)
const sent = () => vi.mocked(pricesApi.setPrice).mock.calls

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
  applyInstanceConfig({ options: { schools: 'true' } })
  data = fixture()
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(pricesApi.getFinancePrices)
    .mockReset()
    .mockImplementation(async () => structuredClone(data))
  vi.mocked(pricesApi.setPrice)
    .mockReset()
    .mockImplementation(async (_target, change) => priced(change.amount_cents))
  vi.mocked(pricesApi.setBillableRule)
    .mockReset()
    .mockImplementation(async (rule) => {
      data.rule = { ...rule }
      return { ...rule }
    })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
})

describe('PricesPanel', () => {
  it('writes the values of the data layer in its currency', async () => {
    await mount()

    expect(field('prices-b2c', 'Цена консультации').value).toBe('2400')
    expect(text(card('prices-b2c').querySelector('[data-testid="price-current"]'))).toBe(
      'Сейчас 2 400 zł, действует с 01.06.2026',
    )
    expect(text(card('prices-b2c'))).toContain('с 01.06.2026')
    expect(text(card('prices-b2c'))).toContain('01.06.2025 — 31.05.2026')
    expect(
      Array.from(
        card('prices-companies').querySelectorAll('[data-testid="console-table-row"]'),
      ).map((row) => Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => text(cell))),
    ).toEqual([
      ['Company one', '1 500 zł', '01.06.2026', ''],
      ['Company two', 'не задана', '—', ''],
    ])
    expect(text(card('prices-rates'))).toContain(
      'Сейчас: 1 мастер по 1 200 zł, 5 мастеров по 900 zł.',
    )
    expect(text(card('prices-periods'))).toContain('PLN')
    expect(text(card('prices-periods'))).toContain('12%')
  })

  it('names the currency as a code is written, not as the instance stores it', async () => {
    data.currency = 'uah'
    await mount()

    expect(text(card('prices-periods'))).toContain('UAH')
    expect(text(card('prices-periods'))).not.toContain('uah')
  })

  it('says nothing of a distribution no master has', async () => {
    data.rate_distribution = []
    await mount()

    expect(text(card('prices-rates'))).toContain('Личная ставка задаётся в карточке мастера.')
    expect(text(card('prices-rates'))).not.toContain('Сейчас:')
  })

  it('leads to the company cards only on an instance with schools', async () => {
    await mount()

    expect(
      Array.from(card('prices-companies').querySelectorAll('a')).map((a) => a.getAttribute('href')),
    ).toEqual(['/admin/schools?tab=company', '/admin/schools/c1', '/admin/schools/c2'])

    app?.unmount()
    host?.remove()
    applyInstanceConfig({ options: { schools: 'false' } })
    await mount()

    expect(card('prices-companies').querySelectorAll('a')).toHaveLength(0)
  })

  it('a failed load offers a retry', async () => {
    vi.mocked(pricesApi.getFinancePrices).mockRejectedValueOnce(new Error('down'))
    await mount()

    expect(text(host)).toContain('Не удалось загрузить')
    button('finance-prices', 'Повторить').click()
    await flush()

    expect(field('prices-b2c', 'Цена консультации').value).toBe('2400')
  })
})

describe('PriceEditor', () => {
  it('sends the value and the day for the target it stands for', async () => {
    await mount()

    await type(field('prices-b2c', 'Цена консультации'), '2500,5')
    await save()
    await type(field('prices-rates', 'Ставка по умолчанию'), '950')
    await save('prices-rates')

    expect(sent()).toEqual([
      [{ kind: 'b2c_consultation' }, { amount_cents: 250050, effective_from: '2026-11-20' }],
      [{ kind: 'default_master_rate' }, { amount_cents: 95000, effective_from: '2026-11-20' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
    // Saved is not typed any more: the form follows the server again.
    data.b2c_consultation = priced(2_600_00)
    await refetch()
    expect(field('prices-b2c', 'Цена консультации').value).toBe('2600')
  })

  it('drops the reason of a field as soon as the field is typed in', async () => {
    await mount()
    await type(field('prices-b2c', 'Цена консультации'), '0')
    await type(field('prices-b2c', 'Действует с'), '2026-06-01')
    await save()
    expect(errors('prices-b2c')).toHaveLength(1)
    await type(field('prices-b2c', 'Действует с'), '')
    await save()
    expect(errors('prices-b2c')).toHaveLength(2)

    await type(field('prices-b2c', 'Цена консультации'), '2500')
    expect(errors('prices-b2c')).toEqual(['Укажите дату'])
    await type(field('prices-b2c', 'Действует с'), '2026-12-01')
    expect(errors('prices-b2c')).toEqual([])
  })

  it('forgets "already set" when the day changes, but not a bad amount', async () => {
    await mount()
    await save()
    expect(errors('prices-b2c')).toEqual(['Это значение уже задано'])

    await type(field('prices-b2c', 'Действует с'), '2026-05-01')
    expect(errors('prices-b2c')).toEqual([])

    await type(field('prices-b2c', 'Цена консультации'), '0')
    await save()
    await type(field('prices-b2c', 'Действует с'), '2026-05-02')
    expect(errors('prices-b2c')).toEqual(['Сумма больше нуля, не более двух знаков после запятой'])
  })

  it.each([
    ['', '2026-11-20', 'Сумма больше нуля, не более двух знаков после запятой'],
    ['0', '2026-11-20', 'Сумма больше нуля, не более двух знаков после запятой'],
    ['2400', '2026-11-20', 'Это значение уже задано'],
    // The value in force on that day, not the latest one.
    ['2300', '2025-07-01', 'Это значение уже задано'],
    ['10000000,01', '2026-11-20', 'Не больше 10 000 000 zł'],
    ['2500', '', 'Укажите дату'],
  ])('refuses amount "%s" from "%s" without asking the server', async (amount, from, reason) => {
    await mount()

    await type(field('prices-b2c', 'Цена консультации'), amount)
    await type(field('prices-b2c', 'Действует с'), from)
    await save()

    expect(errors('prices-b2c')).toEqual([reason])
    expect(sent()).toEqual([])
  })

  it.each([
    ['2500', '2026-06-01'],
    ['2400', '2026-05-01'],
    ['2500', '2024-01-01'],
    ['10000000', '2026-11-20'],
  ])('leaves amount "%s" from "%s" to the server', async (amount, from) => {
    await mount()

    await type(field('prices-b2c', 'Цена консультации'), amount)
    await type(field('prices-b2c', 'Действует с'), from)
    await save()

    expect(errors('prices-b2c')).toEqual([])
    expect(sent()).toEqual([
      [{ kind: 'b2c_consultation' }, { amount_cents: Number(amount) * 100, effective_from: from }],
    ])
  })

  it.each([
    ['prices-b2c', 'Цена консультации'],
    ['prices-rates', 'Ставка по умолчанию'],
  ])('shows the value saved in %s when reading it back fails', async (scope, label) => {
    await mount()
    vi.mocked(pricesApi.getFinancePrices).mockRejectedValue(new Error('down'))

    await type(field(scope, label), '2500')
    await save(scope)

    expect(text(card(scope).querySelector('[data-testid="price-current"]'))).toBe(
      'Сейчас 2 500 zł, действует с 01.06.2026',
    )
    expect(field(scope, label).value).toBe('2500')
    expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
  })

  it('asks for a day where there is no period yet', async () => {
    data.b2c_consultation = { currency: 'PLN', current: null, history: [] }
    await mount()

    expect(text(card('prices-b2c').querySelector('[data-testid="price-current"]'))).toBe(
      'Значение ещё не задано',
    )
    await type(field('prices-b2c', 'Цена консультации'), '10')
    await type(field('prices-b2c', 'Действует с'), '')
    await save()

    expect(errors('prices-b2c')).toEqual(['Укажите дату'])
    expect(sent()).toEqual([])
  })

  it('opens on today even with a value set for a coming day', async () => {
    data.b2c_consultation = priced(2_400_00, '2026-12-01')
    await mount()

    expect(field('prices-b2c', 'Действует с').value).toBe('2026-11-20')
  })

  it('sends one change for two presses', async () => {
    let answer = (): void => {}
    vi.mocked(pricesApi.setPrice).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve(priced(1)))),
    )
    await mount()
    await type(field('prices-b2c', 'Цена консультации'), '2500')

    await save()
    await save()
    answer()
    await flush()

    expect(sent()).toHaveLength(1)
  })

  it('tells that the day is taken and reads the values again', async () => {
    vi.mocked(pricesApi.setPrice).mockRejectedValue(
      new ApiResponseError(409, 'taken', 'price_period_closed'),
    )
    await mount()
    const asked = vi.mocked(pricesApi.getFinancePrices).mock.calls.length

    await type(field('prices-b2c', 'Цена консультации'), '2500')
    await save()

    expect(toastError).toHaveBeenCalledWith(
      'На эту дату значение изменить нельзя. Выберите более позднюю',
    )
    expect(vi.mocked(pricesApi.getFinancePrices).mock.calls.length).toBe(asked + 1)
    expect(field('prices-b2c', 'Цена консультации').value).toBe('2500')
  })

  it('keeps what was typed over a background refetch, and follows it when untouched', async () => {
    await mount()
    await type(field('prices-b2c', 'Цена консультации'), '2500')

    data.b2c_consultation = priced(3_000_00)
    data.default_master_rate = priced(990_00)
    await refetch()

    expect(field('prices-b2c', 'Цена консультации').value).toBe('2500')
    expect(field('prices-rates', 'Ставка по умолчанию').value).toBe('990')
  })
})

describe('BillableRuleCard', () => {
  const saveRule = () => button('billable-rule', 'Сохранить правило')

  it('saves the whole rule, and only once something changed', async () => {
    await mount()
    expect(saveRule().disabled).toBe(true)

    toggle('no_show_billable').click()
    await type(field('billable-rule', 'Отмена поздняя'), '12')
    expect(saveRule().disabled).toBe(false)
    saveRule().click()
    await flush()

    expect(vi.mocked(pricesApi.setBillableRule).mock.calls).toEqual([
      [{ ...fixture().rule, no_show_billable: true, late_cancel_threshold_hours: 12 }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Правило сохранено')
    expect(saveRule().disabled).toBe(true)
  })

  it.each(['0', '721', '1,5', ''])('refuses a threshold of "%s" hours', async (hours) => {
    await mount()

    await type(field('billable-rule', 'Отмена поздняя'), hours)
    saveRule().click()
    await flush()

    expect(errors('billable-rule')).toEqual(['Целое число часов от 1 до 720'])
    expect(pricesApi.setBillableRule).not.toHaveBeenCalled()
    await type(field('billable-rule', 'Отмена поздняя'), '48')
    expect(errors('billable-rule')).toEqual([])
  })

  it('sends one rule for two presses', async () => {
    await mount()
    toggle('no_show_billable').click()
    await flush()

    saveRule().click()
    saveRule().click()
    await flush()

    expect(pricesApi.setBillableRule).toHaveBeenCalledTimes(1)
  })

  it('keeps the edits over a background refetch, and follows it when untouched', async () => {
    await mount()

    data.rule = { ...data.rule, late_cancel_billable: false }
    await refetch()
    expect(toggle('late_cancel_billable').getAttribute('aria-checked')).toBe('false')

    toggle('master_paid_no_show').click()
    data.rule = { ...data.rule, late_cancel_billable: true }
    await refetch()

    expect(toggle('master_paid_no_show').getAttribute('aria-checked')).toBe('true')
    expect(toggle('late_cancel_billable').getAttribute('aria-checked')).toBe('false')
  })

  it('a refusal leaves the edits in place', async () => {
    vi.mocked(pricesApi.setBillableRule).mockRejectedValue(new Error('down'))
    await mount()

    toggle('no_show_billable').click()
    await flush()
    saveRule().click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось сохранить правило')
    expect(toggle('no_show_billable').getAttribute('aria-checked')).toBe('true')
    expect(saveRule().disabled).toBe(false)
  })
})

// FE-371: the prices and the rule are changed by a role that manages Finance;
// a company's price is changed on its card, which takes managing the schools too.
describe.each([
  { finance: 'manage', schools: 'manage', forms: 2, save: true, pens: 2 },
  { finance: 'manage', schools: 'view', forms: 2, save: true, pens: 0 },
  { finance: 'view', schools: 'manage', forms: 0, save: false, pens: 0 },
] as const)(
  'PricesPanel at Finance "$finance", schools "$schools"',
  ({ finance, schools, forms, save, pens }) => {
    it('offers the changes the role may make', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      mockRoleLevels({ finance, schools })
      await mount()
      await roleLevelsReceived()
      await flush()

      expect(host?.querySelectorAll('form')).toHaveLength(forms)
      expect(host?.querySelector('.billable-rule__save') !== null).toBe(save)
      expect(toggle('no_show_billable').disabled).toBe(!save)
      expect(host?.querySelectorAll('.finance-prices__pen')).toHaveLength(pens)
    })
  },
)
