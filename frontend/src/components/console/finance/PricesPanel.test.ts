// =============================================================================
// VELO Frontend -- PricesPanel and PriceEditor tests (FE-356)
// =============================================================================
//
// What the price screen owns: it writes the data layer's values as they come
// (in the data's currency), sends a new value with the day it starts on -- any
// day, the server says which are closed --, refuses what is not a change before
// asking, shows a saved value even when reading it back fails, and keeps what
// was typed over a background refetch. The billing rule and the platform's
// share are not on this screen: the session's outcome and the shares own them.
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
import type { FinancePricesResponse, PricedResponse } from '@/api/types'
import { applyInstanceConfig } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/financePrices')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function priced(cents: number, from = '2026-06-01'): PricedResponse {
  const current = {
    amount_cents: cents,
    effective_from: from,
    effective_to: null,
    changed_by_name: 'Admin A',
  }
  return {
    currency: 'PLN',
    today: '2026-11-20',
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

let data: FinancePricesResponse

function fixture(): FinancePricesResponse {
  return {
    currency: 'PLN',
    default_practice_price: priced(2_400_00),
    default_master_rate: priced(900_00),
    rate_distribution: [
      { rate_cents: 1_200_00, masters: 1 },
      { rate_cents: 900_00, masters: 5 },
    ],
    companies: [
      { company_id: 'c1', company_name: 'Company one', current: priced(1_500_00).current },
      { company_id: 'c2', company_name: 'Company two', current: null },
    ],
    masters_without_rate: 4,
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

/** `cards: false` -- a build without the company card (a normal build today). */
async function mount({
  cards = true,
  zone = 'Europe/Kyiv',
}: { cards?: boolean; zone?: string } = {}): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/finance', name: 'console-finance' },
      { path: '/admin/masters', name: 'console-masters' },
      { path: '/admin/schools', name: 'console-schools' },
      ...(cards ? [{ path: '/admin/schools/:id', name: 'console-schools-detail' }] : []),
    ].map((route) => ({ ...route, component: { render: () => null } })),
  })
  await router.push('/admin/finance')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { timezone: zone } as NonNullable<ReturnType<typeof useAuthStore>['user']>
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
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
})

describe('PricesPanel', () => {
  it('writes the values of the data layer in its currency', async () => {
    await mount()

    // FE-420: the row is the default price of a paid practice.
    expect(text(card('prices-b2c'))).toContain('Цена практики по умолчанию')
    expect(field('prices-b2c', 'Цена практики').value).toBe('2400')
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
  })

  it('has no billing rule and no commission: the session and the shares own them', async () => {
    await mount()

    expect(host?.querySelector('[data-testid="billable-rule"]')).toBeNull()
    expect(text(host)).not.toContain('Комиссия')
    expect(text(host)).not.toContain('Отмены и неявки')
  })

  it('counts the masters who have no rate at all, own or default', async () => {
    await mount()

    expect(text(card('prices-rates'))).toContain('Без ставки (ни личной, ни по умолчанию): 4.')

    app?.unmount()
    host?.remove()
    data.masters_without_rate = 0
    await mount()

    expect(text(card('prices-rates'))).not.toContain('Без ставки')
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

  it('has no pen and no link where the build has no company card', async () => {
    await mount({ cards: false })

    expect(card('prices-companies').querySelectorAll('a')).toHaveLength(0)
    expect(text(card('prices-companies'))).toContain('Company one')
  })

  it('a failed load offers a retry', async () => {
    vi.mocked(pricesApi.getFinancePrices).mockRejectedValueOnce(new Error('down'))
    await mount()

    expect(text(host)).toContain('Не удалось загрузить')
    button('finance-prices', 'Повторить').click()
    await flush()

    expect(field('prices-b2c', 'Цена практики').value).toBe('2400')
  })
})

describe('PriceEditor', () => {
  it('sends the value and the day for the target it stands for', async () => {
    await mount()

    await type(field('prices-b2c', 'Цена практики'), '2500,5')
    await save()
    await type(field('prices-rates', 'Ставка по умолчанию'), '950')
    await save('prices-rates')

    expect(sent()).toEqual([
      [{ kind: 'default_practice_price' }, { amount_cents: 250050, effective_from: '2026-11-20' }],
      [{ kind: 'default_master_rate' }, { amount_cents: 95000, effective_from: '2026-11-20' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
    // Saved is not typed any more: the form follows the server again.
    data.default_practice_price = priced(2_600_00)
    await refetch()
    expect(field('prices-b2c', 'Цена практики').value).toBe('2600')
  })

  it('drops the reason of a field as soon as the field is typed in', async () => {
    await mount()
    await type(field('prices-b2c', 'Цена практики'), '5,555')
    await type(field('prices-b2c', 'Действует с'), '2026-06-01')
    await save()
    expect(errors('prices-b2c')).toHaveLength(1)
    await type(field('prices-b2c', 'Действует с'), '')
    await save()
    expect(errors('prices-b2c')).toHaveLength(2)

    await type(field('prices-b2c', 'Цена практики'), '2500')
    expect(errors('prices-b2c')).toEqual(['Укажите дату'])
    await type(field('prices-b2c', 'Действует с'), '2026-12-01')
    expect(errors('prices-b2c')).toEqual([])
  })

  // FE-550.
  it('keeps a minus, an "e" and letters out of the amount', async () => {
    await mount()
    const stored = field('prices-b2c', 'Цена практики').value

    for (const refused of ['-5', '1e3', 'abc']) {
      await type(field('prices-b2c', 'Цена практики'), refused)
      expect(field('prices-b2c', 'Цена практики').value).toBe(stored)
    }
  })

  it('goes on following the server after a refused key', async () => {
    await mount()
    const stored = field('prices-b2c', 'Цена практики').value

    await type(field('prices-b2c', 'Цена практики'), `${stored}-`)
    data.default_practice_price = priced(2_600_00)
    await refetch()

    expect(field('prices-b2c', 'Цена практики').value).toBe('2600')
  })

  it('forgets "already set" when the day changes, but not a bad amount', async () => {
    await mount()
    await save()
    expect(errors('prices-b2c')).toEqual(['Это значение уже задано'])

    await type(field('prices-b2c', 'Действует с'), '2026-05-01')
    expect(errors('prices-b2c')).toEqual([])

    await type(field('prices-b2c', 'Цена практики'), '5,555')
    await save()
    await type(field('prices-b2c', 'Действует с'), '2026-05-02')
    expect(errors('prices-b2c')).toEqual([
      'Сумма не меньше нуля, не более двух знаков после запятой',
    ])
  })

  it.each([
    ['', '2026-11-20', 'Сумма не меньше нуля, не более двух знаков после запятой'],
    ['1,000.50', '2026-11-20', 'Сумма не меньше нуля, не более двух знаков после запятой'],
    ['2400', '2026-11-20', 'Это значение уже задано'],
    // The value in force on that day, not the latest one.
    ['2300', '2025-07-01', 'Это значение уже задано'],
    ['10000000,01', '2026-11-20', 'Не больше 10 000 000 zł'],
    ['2500', '', 'Укажите дату'],
  ])('refuses amount "%s" from "%s" without asking the server', async (amount, from, reason) => {
    await mount()

    await type(field('prices-b2c', 'Цена практики'), amount)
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
    // The API takes 0 as a value: a free consultation, not "not set".
    ['0', '2026-11-20'],
  ])('leaves amount "%s" from "%s" to the server', async (amount, from) => {
    await mount()

    await type(field('prices-b2c', 'Цена практики'), amount)
    await type(field('prices-b2c', 'Действует с'), from)
    await save()

    expect(errors('prices-b2c')).toEqual([])
    expect(sent()).toEqual([
      [
        { kind: 'default_practice_price' },
        { amount_cents: Number(amount) * 100, effective_from: from },
      ],
    ])
  })

  it.each([
    ['prices-b2c', 'Цена практики'],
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
    data.default_practice_price = {
      currency: 'PLN',
      today: '2026-12-14',
      current: null,
      history: [],
    }
    await mount()

    expect(text(card('prices-b2c').querySelector('[data-testid="price-current"]'))).toBe(
      'Значение ещё не задано',
    )
    await type(field('prices-b2c', 'Цена практики'), '10')
    await type(field('prices-b2c', 'Действует с'), '')
    await save()

    expect(errors('prices-b2c')).toEqual(['Укажите дату'])
    expect(sent()).toEqual([])
  })

  it('opens on today even with a value set for a coming day', async () => {
    data.default_practice_price = priced(2_400_00, '2026-12-01')
    await mount()

    expect(field('prices-b2c', 'Действует с').value).toBe('2026-11-20')
  })

  // FE-438: the server counts days in the instance's zone and says its day in the answer.
  it("opens on the instance's day when the admin's own is already the next one", async () => {
    // 12:00 UTC on the 20th is 01:00 on the 21st in Auckland: the browser and the profile.
    vi.stubEnv('TZ', 'Pacific/Auckland')
    expect(new Date().getDate()).toBe(21)
    await mount({ zone: 'Pacific/Auckland' })

    await type(field('prices-b2c', 'Цена практики'), '2500')
    await save()
    await type(field('prices-rates', 'Ставка по умолчанию'), '950')
    await save('prices-rates')

    expect(sent().map(([, change]) => change.effective_from)).toEqual(['2026-11-20', '2026-11-20'])
  })

  it('sends one change for two presses', async () => {
    let answer = (): void => {}
    vi.mocked(pricesApi.setPrice).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve(priced(1)))),
    )
    await mount()
    await type(field('prices-b2c', 'Цена практики'), '2500')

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

    await type(field('prices-b2c', 'Цена практики'), '2500')
    await save()

    expect(toastError).toHaveBeenCalledWith(
      'На эту дату значение изменить нельзя. Выберите более позднюю',
    )
    expect(vi.mocked(pricesApi.getFinancePrices).mock.calls.length).toBe(asked + 1)
    expect(field('prices-b2c', 'Цена практики').value).toBe('2500')
  })

  it('keeps what was typed over a background refetch, and follows it when untouched', async () => {
    await mount()
    await type(field('prices-b2c', 'Цена практики'), '2500')

    data.default_practice_price = priced(3_000_00)
    data.default_master_rate = priced(990_00)
    await refetch()

    expect(field('prices-b2c', 'Цена практики').value).toBe('2500')
    expect(field('prices-rates', 'Ставка по умолчанию').value).toBe('990')
  })
})

// FE-371: the prices are changed by a role that manages Finance;
// a company's price is changed on its card, which takes managing the schools too.
describe.each([
  { finance: 'manage', schools: 'manage', forms: 2, pens: 2 },
  { finance: 'manage', schools: 'view', forms: 2, pens: 0 },
  { finance: 'view', schools: 'manage', forms: 0, pens: 0 },
] as const)(
  'PricesPanel at Finance "$finance", schools "$schools"',
  ({ finance, schools, forms, pens }) => {
    it('offers the changes the role may make', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      mockRoleLevels({ finance, schools })
      await mount()
      await roleLevelsReceived()
      await flush()

      expect(host?.querySelectorAll('form')).toHaveLength(forms)
      expect(host?.querySelectorAll('.finance-prices__pen')).toHaveLength(pens)
    })
  },
)
