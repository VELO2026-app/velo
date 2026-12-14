// =============================================================================
// VELO Frontend -- HeldFactsPanel tests (FE-392, FE-439)
// =============================================================================
//
// What the held payments own: they write the data layer's facts as they come
// (the person, the sum and the payment number of the API, nothing worked out
// here), say what each reason means and what to do about it, offer the mark
// "refund made" where the server says the fact takes one and show who set it,
// keep the reason, "left to refund", the page and the open fact in the URL,
// never swap an open fact for another one (the mark lands on the fact that was
// read), show a dash for a currency or a time of a third party's fact that
// cannot be written, link a payment number only when it is an https address,
// show a narrow window the list and the fact in turn, and keep the list on
// screen over a failed refetch. The requests and the invented facts of the demo
// are api/velpayHeldFacts.test.ts. The seam mocked is @/api/velpayHeldFacts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { setLocale } from '@/locales'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { ApiResponseError } from '@/api/client'
import type { AdminHeldFact, AdminHeldFactsPage } from '@/api/types'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { coladaOptions } from '@/composables/queries/setup'
import HeldFactsPanel from '@/components/console/finance/HeldFactsPanel.vue'
import * as heldApi from '@/api/velpayHeldFacts'
import type { HeldFactsFilter } from '@/api/velpayHeldFacts'
import { ADMIN_HELD_FACTS_PAGE_SIZE } from '@/composables/queries/admin'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/velpayHeldFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/velpayHeldFacts')>()),
  getHeldFacts: vi.fn(),
  setHeldFactRefunded: vi.fn(),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

const media = vi.hoisted(() => ({ max: 1920 }))
vi.mock('@/composables/useMediaQuery', async () => {
  const { computed } = await import('vue')
  return {
    // A window `media.max` px wide.
    useMediaQuery: (query: string) =>
      computed(() => media.max <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0)),
  }
})

const ADMIN = { id: 'admin-1', name: 'Admin One' }
const MARKED_AT = '2026-12-09T08:00:00Z'
/** A fact somebody has marked already. */
const MARKED = { refunded_at: MARKED_AT, refunded_by: ADMIN }

function fact(id: string, over: Partial<AdminHeldFact> = {}): AdminHeldFact {
  return {
    id,
    reason: 'overpaid',
    held_at: '2026-12-08T10:30:00Z',
    fact_id: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    fact_type: 'invoice.overpaid',
    fact_at: '2026-12-08T10:29:46Z',
    key: `key-${id}`,
    // Not the invoice's sum on purpose: the screen writes the fact's own.
    amount_cents: 1_234_00,
    currency: 'UAH',
    payment: `pay-${id}`,
    invoice: {
      id: `inv-${id}`,
      status: 'paid',
      amount_cents: 1_234_00,
      // velo keeps the code in lower case, the fact's own is velpay's.
      currency: 'uah',
      issued_at: '2026-12-07T09:00:00Z',
    },
    person: { id: `person-${id}`, name: `Person ${id}` },
    fact: { id: `fact-${id}`, type: 'invoice.overpaid', data: { payment: `order-${id}` } },
    refundable: true,
    refunded_at: null,
    refunded_by: null,
    ...over,
  }
}

let held: AdminHeldFact[]

/** The server's list: the filters and the page as the API applies them. */
function pageOf(
  { reason, leftToRefund }: HeldFactsFilter,
  limit: number,
  offset: number,
): AdminHeldFactsPage {
  const matching = held.filter(
    (f) =>
      (reason === '' || f.reason === reason) &&
      (!leftToRefund || (f.refundable && f.refunded_at === null)),
  )
  return { items: matching.slice(offset, offset + limit), total: matching.length, limit, offset }
}

/** The server's mark: the stored fact changes and comes back. */
async function markOnServer(id: string, refunded: boolean): Promise<AdminHeldFact> {
  const found = held.find((f) => f.id === id)
  if (!found) throw new ApiResponseError(404, 'gone', 'held_fact_not_found')
  const answer = refunded
    ? { ...found, ...MARKED }
    : { ...found, refunded_at: null, refunded_by: null }
  held = held.map((f) => (f.id === id ? answer : f))
  return answer
}

const EVERY = { reason: '', leftToRefund: false }

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 4; n++) await nextTick()
}

async function mount(url = '/admin/finance?tab=held'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/finance', component: { render: () => null } }],
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { timezone: 'Europe/Kyiv' } as NonNullable<
    ReturnType<typeof useAuthStore>['user']
  >
  app = createApp(HeldFactsPanel)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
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
const rows = () => Array.from(host?.querySelectorAll('[data-testid="held-row"]') ?? [])
/** The text nodes of an element, one space between them: two lines read as two words. */
function words(el: Element): string {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    parts.push(node.textContent ?? '')
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
const rowTexts = () => rows().map((row) => words(row))
const detail = () => host?.querySelector('[data-testid="held-detail"]') ?? null
const field = (testid: string) => text(host?.querySelector(`[data-testid="${testid}"] dd`))
const reasonSelect = () => get<HTMLSelectElement>('.held-column select')
/** Pick a reason in the filter, as a person does with the native select. */
function choose(value: string): void {
  const select = reasonSelect()
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
function button(label: string): HTMLButtonElement {
  const found = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    text(b).startsWith(label),
  )
  if (!found) throw new Error(`no button ${label}`)
  return found
}
const asked = () => vi.mocked(heldApi.getHeldFacts).mock.calls
const marked = () => vi.mocked(heldApi.setHeldFactRefunded).mock.calls
const markBlock = () => host?.querySelector('[data-testid="held-mark"]') ?? null
const markButton = () =>
  host?.querySelector<HTMLButtonElement>('[data-testid="held-mark-button"]') ?? null
async function pressMark(): Promise<void> {
  get<HTMLButtonElement>('[data-testid="held-mark-button"]').click()
  await flush()
}
/** The app comes back to the screen: its queries refetch. */
async function comeBack(): Promise<void> {
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
}
/** Pick "all" or "left to refund" in the segment over the list. */
async function showOnly(label: 'Все' | 'Ещё не возвращено'): Promise<void> {
  const tab = Array.from(
    host?.querySelectorAll<HTMLButtonElement>('.held-column [role="tab"]') ?? [],
  ).find((el) => text(el) === label)
  if (!tab) throw new Error(`no segment ${label}`)
  tab.click()
  await flush()
}

beforeEach(() => {
  media.max = 1920
  held = [
    fact('1'),
    fact('2', { reason: 'key_already_paid', fact_type: 'invoice.paid', payment: null }),
    fact('3', { reason: 'unknown_key', invoice: null, person: null }),
  ]
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(heldApi.getHeldFacts)
    .mockReset()
    .mockImplementation(async (filter, limit, offset) => pageOf(filter, limit, offset))
  vi.mocked(heldApi.setHeldFactRefunded).mockReset().mockImplementation(markOnServer)
})

afterEach(async () => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await setLocale('ru')
})

describe('HeldFactsPanel', () => {
  it('lists the facts newest first as the API gave them, each with its reason, time, person and sum', async () => {
    await mount()

    expect(rowTexts()).toEqual([
      'Переплата 08.12, 12:30 Person 1 1 234 ₴',
      'Повторная оплата 08.12, 12:30 Person 2 1 234 ₴',
      'Неизвестный инвойс 08.12, 12:30 Не определён 1 234 ₴',
    ])
    expect(asked()).toEqual([[EVERY, ADMIN_HELD_FACTS_PAGE_SIZE, 0]])
  })

  it('opens the first fact: what it means, what to do, who, the sum and the payment to refund', async () => {
    await mount()

    expect(text(get('[data-testid="held-meaning"]'))).toBe(
      'Человек заплатил ещё раз по уже оплаченному инвойсу. Второй платёж не зачислен.',
    )
    expect(text(get('[data-testid="held-action"]'))).toBe(
      'Верните весь платёж по заказу у платёжного агента: номер платежа ниже. Сумму с комиссией, списанную с человека, видно у агента.',
    )
    expect(field('held-person')).toBe('Person 1')
    expect(text(get('[data-testid="held-amount"] dt'))).toBe(
      'Сумма в платеже (без комиссии агента)',
    )
    expect(field('held-amount')).toBe('1 234 ₴')
    expect(field('held-invoice')).toBe('Оплачен, 1 234 ₴, выписан 07.12.2026')
    // The payment number is an id, not an address: text, not a link.
    expect(field('held-order')).toBe('pay-1')
    expect(host?.querySelector('[data-testid="held-order"] a')).toBeNull()
  })

  it('links the payment when it is an https address', async () => {
    held = [fact('1', { payment: 'https://agent.example.test/orders/1' })]
    await mount()

    const link = get<HTMLAnchorElement>('[data-testid="held-order"] a')
    expect(link.getAttribute('href')).toBe('https://agent.example.test/orders/1')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  it('writes the sum in the currency of the fact, not the invoice', async () => {
    held = [fact('1', { amount_cents: 20_00, currency: 'EUR' })]
    await mount()

    expect(field('held-amount')).toBe('20 €')
  })

  it.each([
    ['ru', 'Сумма в платеже (без комиссии агента)'],
    ['uk', 'Сума в платежі (без комісії агента)'],
    ['en', "Amount in the payment (before the agent's fee)"],
  ])(
    "names the sum as the payment's where it differs from the invoice's (%s)",
    async (locale, label) => {
      held = [fact('1', { reason: 'amount_mismatch', amount_cents: 1_500_00 })]
      await setLocale(locale)

      await mount()

      expect(text(get('[data-testid="held-amount"] dt'))).toBe(label)
      expect(field('held-amount')).toMatch(/1\D?500/)
      expect(field('held-invoice')).toMatch(/1\D?234/)
    },
  )

  it('shows the sum as a dash when the fact carries none', async () => {
    held = [fact('1', { reason: 'bad_profile', amount_cents: null, currency: null, payment: null })]
    await mount()

    expect(field('held-amount')).toBe('—')
    expect(rowTexts()[0]).toContain('—')
  })

  it.each([
    ['http://agent.example.test/orders/1', 'a plain http address'],
    ['javascript:alert(1)', 'a script'],
    ['order 1042', 'an order number'],
  ])('shows %s (%s) as text, never as a link', async (payment) => {
    held = [fact('1', { payment })]
    await mount()

    expect(host?.querySelector('[data-testid="held-order"] a')).toBeNull()
    expect(field('held-order')).toBe(payment)
  })

  it('says a second payment has no payment number when the fact has none', async () => {
    held = [fact('1', { payment: null })]
    await mount()

    expect(field('held-order')).toBe('В факте нет номера платежа')
  })

  it.each([
    ['an empty one', ''],
    ['a word', 'hryvnia'],
    ['four letters', 'UAHX'],
  ])(
    'writes a fact with %s as its currency as a dash and keeps the list and the tab',
    async (_name, currency) => {
      held = [fact('1', { currency }), fact('2')]
      await mount()

      expect(rowTexts()).toEqual([
        'Переплата 08.12, 12:30 Person 1 —',
        'Переплата 08.12, 12:30 Person 2 1 234 ₴',
      ])
      expect(field('held-amount')).toBe('—')
    },
  )

  it('writes a time of the fact that is no date as a dash and keeps the card', async () => {
    held = [fact('1', { fact_at: 'not a date' })]
    await mount()

    expect(field('held-fact-at')).toBe('—')
    expect(field('held-person')).toBe('Person 1')
  })

  it('writes the time of the fact in the admin zone when it is a date', async () => {
    await mount()

    expect(field('held-fact-at')).toContain('2026')
  })

  it('names the step only where the reason has one, and not the order of a fact that is not a refund', async () => {
    held = [
      fact('1', { reason: 'currency_not_instance', payment: null }),
      fact('2', { reason: 'amount_mismatch', payment: null }),
    ]
    await mount()

    expect(host?.querySelector('[data-testid="held-action"]')).toBeNull()
    expect(host?.querySelector('[data-testid="held-order"]')).toBeNull()

    rows()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(text(get('[data-testid="held-action"]'))).toContain('поддержку платёжного сервиса')
  })

  const GIVE_BACK = 'Деньги нужно вернуть человеку у платёжного агента.'
  const THEN_MARK = 'После возврата поставьте отметку «возврат сделан».'
  const IF_TWICE = 'Если деньги списаны дважды, второй платёж нужно вернуть человеку.'
  const refundLine = () => host?.querySelector('[data-testid="held-refund"]') ?? null

  it.each([
    ['unknown_key', `${GIVE_BACK} ${THEN_MARK}`],
    ['amount_mismatch', `${GIVE_BACK} ${THEN_MARK}`],
    ['currency_mismatch', `${GIVE_BACK} ${THEN_MARK}`],
    ['currency_not_instance', `${GIVE_BACK} ${THEN_MARK}`],
    ['key_already_paid', `${IF_TWICE} ${THEN_MARK}`],
    // Its own step already says to give the payment back.
    ['overpaid', THEN_MARK],
  ] as const)(
    'says what to do with the money of a fact that takes the mark (%s)',
    async (reason, line) => {
      held = [fact('1', { reason })]

      await mount()

      expect(text(refundLine())).toBe(line)
    },
  )

  it.each(['unknown_key', 'bad_field', 'bad_profile'] as const)(
    'says nothing about giving money back where the server offers no mark (%s)',
    async (reason) => {
      held = [fact('1', { reason, refundable: false })]

      await mount()

      expect(detail()).not.toBeNull()
      expect(refundLine()).toBeNull()
    },
  )

  it.each(['overpaid', 'amount_mismatch'] as const)(
    'no longer says to give money back once the fact is marked (%s)',
    async (reason) => {
      held = [fact('1', { reason })]
      await mount()

      await pressMark()

      expect(refundLine()).toBeNull()
      expect(text(host)).not.toContain('Верните весь платёж')
    },
  )

  it.each([
    [
      'uk',
      'Гроші треба повернути людині в платіжного агента. Після повернення поставте позначку «повернення зроблено».',
      'Якщо гроші списано двічі, другий платіж треба повернути людині.',
    ],
    [
      'en',
      'The money has to be given back to the person at the payment agent. After the refund, set the "refund made" mark.',
      'If the money was taken twice, the second payment has to be given back to the person.',
    ],
  ])('says it in the language of the admin (%s)', async (locale, mismatch, twice) => {
    held = [fact('1', { reason: 'amount_mismatch' }), fact('2', { reason: 'key_already_paid' })]
    await setLocale(locale)

    await mount()
    expect(text(refundLine())).toBe(mismatch)

    rows()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(text(refundLine())).toContain(twice)
  })

  it('calls a malformed fact and a malformed profile a defect of the payment service, and no other reason', async () => {
    held = [
      fact('1', { reason: 'bad_field', payment: null }),
      fact('2', { reason: 'bad_profile', payment: null }),
      fact('3', { reason: 'amount_mismatch', payment: null }),
    ]
    await mount()

    const step = async (row: number): Promise<string> => {
      rows()[row]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      return text(get('[data-testid="held-action"]'))
    }
    expect(await step(0)).toBe(
      'Это дефект платёжного сервиса. Передайте факт в поддержку платёжного сервиса.',
    )
    expect(await step(1)).toBe(
      'Это дефект платёжного сервиса. Передайте факт в поддержку платёжного сервиса.',
    )
    expect(await step(2)).toContain('дефект платёжного сервиса или приложения')
  })

  it('opens another fact on a click, and the choice rides the URL', async () => {
    await mount()

    rows()[2]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(router.currentRoute.value.query).toEqual({ tab: 'held', fact: '3' })
    expect(field('held-person')).toBe('Не определён')
    expect(host?.querySelector('[data-testid="held-invoice"]')).toBeNull()
    expect(get('[data-testid="held-row"][aria-current="true"]')).toBe(rows()[2])
  })

  it('opens the fact a kept link names', async () => {
    await mount('/admin/finance?tab=held&fact=2')

    expect(text(get('[data-testid="held-meaning"]'))).toContain('второй раз сообщил')
  })

  it('does not open the first fact when the one named is not on the page: it says the fact is gone', async () => {
    await mount('/admin/finance?tab=held&fact=gone')

    expect(detail()).toBeNull()
    expect(text(get('[data-testid="held-gone"]'))).toContain('Факт ушёл с этой страницы')
    // Not the e2e crash detector's error state.
    expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
    expect(host?.querySelector('[data-testid="held-person"]')).toBeNull()
    // No row claims to be open, and the URL still names the fact.
    expect(host?.querySelector('[aria-current="true"]')).toBeNull()
    expect(router.currentRoute.value.query.fact).toBe('gone')

    // A pick replaces it.
    rows()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(host?.querySelector('[data-testid="held-gone"]')).toBeNull()
    expect(field('held-person')).toBe('Person 2')
  })

  it('does not say a fact is gone while the list is not there yet, or when it failed to load', async () => {
    vi.mocked(heldApi.getHeldFacts).mockRejectedValueOnce(new Error('down'))
    await mount('/admin/finance?tab=held&fact=2')

    expect(host?.querySelector('[data-testid="held-gone"]')).toBeNull()
    expect(text(host)).toContain('Выберите платёж')
  })

  it('shows the raw fact as text, whatever it holds', async () => {
    held = [fact('1', { fact: { data: { note: '<img src=x onerror=alert(1)>' } } })]
    await mount()

    expect(get('[data-testid="held-raw"]').textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host?.querySelector('[data-testid="held-raw"] img')).toBeNull()
  })

  describe('the reason filter', () => {
    it('asks for one reason, keeps it in the URL and drops the page and the open fact', async () => {
      await mount('/admin/finance?tab=held&fact=2&page=1')

      choose('unknown_key')
      await flush()

      expect(router.currentRoute.value.query).toEqual({ tab: 'held', reason: 'unknown_key' })
      expect(asked().at(-1)).toEqual([
        { reason: 'unknown_key', leftToRefund: false },
        ADMIN_HELD_FACTS_PAGE_SIZE,
        0,
      ])
      expect(rowTexts()).toHaveLength(1)
      expect(get('[data-testid="held-row"]').textContent).toContain('Неизвестный инвойс')
    })

    it('shows the chosen reason in the filter; a kept link opens with it', async () => {
      await mount('/admin/finance?tab=held&reason=key_already_paid')

      expect(reasonSelect().value).toBe('key_already_paid')
      expect(asked()[0]?.[0].reason).toBe('key_already_paid')
    })

    it('reads a reason it does not know as every reason', async () => {
      await mount('/admin/finance?tab=held&reason=refunded')

      expect(asked()[0]?.[0].reason).toBe('')
      expect(reasonSelect().value).toBe('all')
      expect(rows()).toHaveLength(3)
    })

    it('says so when a reason has no facts, and when none has', async () => {
      await mount('/admin/finance?tab=held&reason=bad_profile')
      expect(text(host)).toContain('С этой причиной отложенных платежей нет.')

      held = []
      choose('all')
      await flush()
      expect(text(host)).toContain('Отложенных платежей нет')
      expect(text(host)).toContain('Все факты платёжного сервиса применены.')
      // No fact was open, so none is gone.
      expect(host?.querySelector('[data-testid="held-gone"]')).toBeNull()
    })
  })

  describe('pages', () => {
    beforeEach(() => {
      held = Array.from({ length: ADMIN_HELD_FACTS_PAGE_SIZE + 5 }, (_, n) => fact(String(n + 1)))
    })

    it('asks for the page the URL names, and the next one from the pager', async () => {
      await mount()
      expect(rows()).toHaveLength(ADMIN_HELD_FACTS_PAGE_SIZE)

      button('2').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({ tab: 'held', page: '2' })
      expect(asked().at(-1)).toEqual([
        EVERY,
        ADMIN_HELD_FACTS_PAGE_SIZE,
        ADMIN_HELD_FACTS_PAGE_SIZE,
      ])
      expect(rows()).toHaveLength(5)
    })

    it('goes to the last page when the URL names one past the end', async () => {
      await mount('/admin/finance?tab=held&page=9')

      expect(router.currentRoute.value.query.page).toBe('2')
      expect(rows()).toHaveLength(5)
    })
  })

  describe('a narrow window', () => {
    beforeEach(() => {
      media.max = 800
    })

    it('shows the list alone until a fact is picked, then the fact alone with a way back', async () => {
      await mount()
      expect(rows()).toHaveLength(3)
      expect(detail()).toBeNull()
      // Nothing is open, so no row claims to be.
      expect(host?.querySelector('[aria-current="true"]')).toBeNull()

      rows()[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
      expect(rows()).toHaveLength(0)
      expect(field('held-person')).toBe('Person 2')

      get('[data-testid="held-back"]').click()
      await flush()
      expect(rows()).toHaveLength(3)
      expect(router.currentRoute.value.query.fact).toBeUndefined()
    })

    it('shows the list, not a fact, when the one named is not on the page', async () => {
      await mount('/admin/finance?tab=held&fact=gone')

      expect(rows()).toHaveLength(3)
      expect(detail()).toBeNull()
      expect(host?.querySelector('[data-testid="held-person"]')).toBeNull()
    })
  })

  describe('the mark "refund made"', () => {
    it('offers it on a fact that takes one and says the mark moves no money', async () => {
      await mount()

      expect(text(markBlock())).toContain('Отметка денег не переводит.')
      expect(text(markButton())).toBe('Отметить «возврат сделан»')
    })

    it('has no mark at all on a fact the server says takes none', async () => {
      held = [fact('1', { reason: 'bad_profile', refundable: false })]
      await mount()

      expect(markBlock()).toBeNull()
    })

    it('marks the open fact and shows who and when, on the card and on the row', async () => {
      await mount()

      await pressMark()

      expect(marked()).toEqual([['1', true]])
      expect(field('held-person')).toBe('Person 1')
      expect(text(get('[data-testid="held-mark-done"]'))).toBe(
        'Возврат сделан. Отметка: 9 дек. 2026 г., 10:00, Admin One',
      )
      expect(rowTexts()[0]).toContain('Возврат сделан')
      expect(rowTexts()[1]).not.toContain('Возврат сделан')
      expect(toastSuccess).toHaveBeenCalledWith('Отметка «возврат сделан» поставлена')
      // The list was read again: the server's word, not only the answer.
      expect(asked()).toHaveLength(2)
    })

    it('takes a mark back', async () => {
      held = [fact('1', MARKED)]
      await mount()
      expect(text(markButton())).toBe('Снять отметку')

      await pressMark()

      expect(marked()).toEqual([['1', false]])
      expect(host?.querySelector('[data-testid="held-mark-done"]')).toBeNull()
      expect(host?.querySelector('[data-testid="held-row-mark"]')).toBeNull()
      expect(toastSuccess).toHaveBeenCalledWith('Отметка снята')
    })

    it('shows the answer even when the list cannot be read again', async () => {
      await mount()
      vi.mocked(heldApi.getHeldFacts).mockRejectedValue(new Error('down'))

      await pressMark()

      expect(text(get('[data-testid="held-mark-done"]'))).toContain('Admin One')
      expect(rowTexts()[0]).toContain('Возврат сделан')
    })

    it('sends one mark while the first is on its way', async () => {
      let answer: () => void = () => undefined
      vi.mocked(heldApi.setHeldFactRefunded).mockImplementation(
        (id, refunded) =>
          new Promise((resolve) => {
            answer = () => void markOnServer(id, refunded).then(resolve)
          }),
      )
      await mount()
      const button = get<HTMLButtonElement>('[data-testid="held-mark-button"]')

      // Twice in one tick: the button has not turned disabled yet.
      button.click()
      button.click()
      await flush()
      expect(button.disabled).toBe(true)
      expect(marked()).toHaveLength(1)

      answer()
      await flush()
      expect(button.disabled).toBe(false)
    })

    it.each([
      ['held_fact_not_refundable', 409, 'Для этого платежа отметки нет. Список обновляется.'],
      ['held_fact_not_found', 404, 'Этого платежа больше нет. Список обновляется.'],
    ])(
      'a refusal that means the list is old (%s) says so and reads it again',
      async (code, status, message) => {
        vi.mocked(heldApi.setHeldFactRefunded).mockRejectedValue(
          new ApiResponseError(status, 'refused', code),
        )
        await mount()

        await pressMark()

        expect(toastError).toHaveBeenCalledWith(message)
        expect(asked()).toHaveLength(2)
        expect(toastSuccess).not.toHaveBeenCalled()
      },
    )

    it('any other failure says the mark is not saved and leaves the fact unmarked', async () => {
      vi.mocked(heldApi.setHeldFactRefunded).mockRejectedValue(new Error('down'))
      await mount()

      await pressMark()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить отметку')
      expect(host?.querySelector('[data-testid="held-mark-done"]')).toBeNull()
      expect(asked()).toHaveLength(1)
    })

    async function mountAs(level: 'view' | 'manage'): Promise<void> {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      mockRoleLevels({ finance: level })
      await mount()
      await roleLevelsReceived()
      await flush()
    }

    it.each([
      ['view', null, null],
      ['manage', 'Отметка денег не переводит.', 'Отметить «возврат сделан»'],
    ] as const)(
      'on a fact not marked yet a role with "%s" over Finance gets the hint and button or neither',
      async (level, hint, label) => {
        await mountAs(level)

        expect(markBlock()?.querySelector('p')?.textContent?.trim() ?? null).toBe(hint)
        expect(markButton()?.textContent?.trim() ?? null).toBe(label)
      },
    )

    it('tells a role with "view" that the money goes back, and nothing about the mark', async () => {
      held = [fact('1', { reason: 'amount_mismatch' })]
      await mountAs('view')

      expect(text(host?.querySelector('[data-testid="held-refund"]'))).toBe(
        'Деньги нужно вернуть человеку у платёжного агента.',
      )
    })

    it.each([
      ['view', null],
      ['manage', 'Снять отметку'],
    ] as const)(
      'a role with "%s" over Finance reads a mark that is there',
      async (level, label) => {
        held = [fact('1', MARKED)]
        await mountAs(level)

        expect(text(markBlock())).toContain('Admin One')
        expect(text(markBlock())).not.toContain('Отметка денег не переводит.')
        expect(host?.querySelector('[data-testid="held-refund"]')).toBeNull()
        expect(markButton()?.textContent?.trim() ?? null).toBe(label)
      },
    )

    it('shows the answer and frees the button without waiting for the list to be read again', async () => {
      await mount()
      vi.mocked(heldApi.getHeldFacts).mockImplementation(() => new Promise(() => undefined))

      await pressMark()

      expect(toastSuccess).toHaveBeenCalledWith('Отметка «возврат сделан» поставлена')
      expect(markButton()?.disabled).toBe(false)
      expect(text(markButton())).toBe('Снять отметку')
    })
  })

  describe('the mark lands on the fact that was read', () => {
    it('a refetch that puts a new fact on top keeps the card the screen opened by itself', async () => {
      await mount()
      expect(field('held-person')).toBe('Person 1')

      held = [fact('9'), ...held]
      await comeBack()

      expect(rowTexts()).toHaveLength(4)
      expect(field('held-person')).toBe('Person 1')
      await pressMark()
      expect(marked()).toEqual([['1', true]])
    })

    it('says the fact is gone when that card left the page, instead of opening the next', async () => {
      await mount()

      held = held.slice(1)
      await comeBack()

      expect(detail()).toBeNull()
      expect(markButton()).toBeNull()
      expect(host?.querySelector('[data-testid="held-gone"]')).not.toBeNull()
    })

    it('a new filter opens the first fact of its own list, and holds that one', async () => {
      await mount()

      choose('unknown_key')
      await flush()
      expect(field('held-person')).toBe('Не определён')

      held = [fact('9', { reason: 'unknown_key' }), ...held]
      await comeBack()
      expect(field('held-person')).toBe('Не определён')
    })
  })

  describe('what is left to refund', () => {
    beforeEach(() => {
      held = [
        fact('1'),
        fact('2', MARKED),
        fact('3', { reason: 'bad_field', refundable: false }),
        fact('4'),
      ]
    })

    it('asks the server, keeps the choice in the URL and drops the page and the open fact', async () => {
      await mount('/admin/finance?tab=held&fact=2&page=1')

      await showOnly('Ещё не возвращено')

      expect(router.currentRoute.value.query).toEqual({ tab: 'held', refund: 'left' })
      expect(asked().at(-1)?.[0]).toEqual({ reason: '', leftToRefund: true })

      await showOnly('Все')
      expect(router.currentRoute.value.query).toEqual({ tab: 'held', refund: 'all' })
    })

    it('keeps the card of the fact just marked, though it left the list, and takes it back', async () => {
      await mount('/admin/finance?tab=held&refund=left')

      await pressMark()

      expect(rows()).toHaveLength(1)
      expect(field('held-person')).toBe('Person 1')
      expect(text(get('[data-testid="held-mark-done"]'))).toContain('Admin One')
      expect(host?.querySelector('[data-testid="held-gone"]')).toBeNull()

      await pressMark()

      expect(marked()).toEqual([
        ['1', true],
        ['1', false],
      ])
      expect(rows()).toHaveLength(2)
      expect(text(markButton())).toBe('Отметить «возврат сделан»')
    })

    it('keeps that card when it was the last one left', async () => {
      held = [fact('1')]
      await mount('/admin/finance?tab=held&refund=left&fact=1')

      await pressMark()

      expect(text(host)).toContain('Возвращать нечего')
      expect(field('held-person')).toBe('Person 1')
      expect(markButton()).not.toBeNull()
    })

    it('stays on the same person when the mark empties the page and the list steps back', async () => {
      held = Array.from({ length: ADMIN_HELD_FACTS_PAGE_SIZE + 1 }, (_, n) => fact(String(n + 1)))
      await mount('/admin/finance?tab=held&refund=left&page=2')
      const last = `Person ${ADMIN_HELD_FACTS_PAGE_SIZE + 1}`
      expect(field('held-person')).toBe(last)

      await pressMark()

      expect(router.currentRoute.value.query.page).toBeUndefined()
      expect(rows()).toHaveLength(ADMIN_HELD_FACTS_PAGE_SIZE)
      expect(field('held-person')).toBe(last)
      expect(text(markButton())).toBe('Снять отметку')
    })

    it('leaves the card of a marked fact once another one is picked', async () => {
      await mount('/admin/finance?tab=held&refund=left')
      await pressMark()

      rows()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()

      expect(field('held-person')).toBe('Person 4')
      expect(text(markButton())).toBe('Отметить «возврат сделан»')
    })

    it('does not keep a marked card outside that filter: one that left the page is gone', async () => {
      await mount()
      await pressMark()

      held = held.filter((f) => f.id !== '1')
      await comeBack()

      expect(detail()).toBeNull()
      expect(host?.querySelector('[data-testid="held-gone"]')).not.toBeNull()
    })

    it('says so when nothing is left, under every reason and under one', async () => {
      held = [fact('2', MARKED)]
      await mount('/admin/finance?tab=held&refund=left')
      expect(text(host)).toContain('Платежей, по которым деньги ещё не возвращены, нет.')

      choose('overpaid')
      await flush()
      expect(text(host)).toContain('С этой причиной возвращать нечего.')
    })
  })

  describe('loading and failing', () => {
    it('shows the loader on the first load, and no rows in it', async () => {
      let answer: (page: AdminHeldFactsPage) => void = () => undefined
      vi.mocked(heldApi.getHeldFacts).mockReturnValue(
        new Promise<AdminHeldFactsPage>((resolve) => {
          answer = resolve
        }),
      )
      await mount()
      expect(rows()).toHaveLength(0)
      expect(host?.querySelector('.console-loading')).not.toBeNull()

      answer(pageOf({ reason: '', leftToRefund: false }, 20, 0))
      await flush()
      expect(rows()).toHaveLength(3)
      expect(host?.querySelector('.console-loading')).toBeNull()
    })

    it('a failed first load offers a retry that loads the list', async () => {
      vi.mocked(heldApi.getHeldFacts).mockRejectedValueOnce(new Error('down'))
      await mount()
      expect(rows()).toHaveLength(0)
      expect(text(host)).toContain('Не удалось загрузить отложенные платежи')
      // A failed first load is the error state, not a toast.
      expect(toastError).not.toHaveBeenCalled()

      button('Повторить').click()
      await flush()

      expect(rows()).toHaveLength(3)
    })

    it('a refetch on return keeps the list and the open fact; a failed one is told once', async () => {
      await mount('/admin/finance?tab=held&fact=2')
      vi.mocked(heldApi.getHeldFacts).mockRejectedValue(new Error('down'))

      for (let n = 0; n < 3; n++) {
        document.dispatchEvent(new Event('visibilitychange'))
        await flush()
      }

      expect(asked().length).toBeGreaterThan(1)
      expect(rows()).toHaveLength(3)
      expect(field('held-person')).toBe('Person 2')
      expect(toastError).toHaveBeenCalledTimes(1)
    })

    it('a refetch on return shows what changed, and moves the open fact with it', async () => {
      await mount('/admin/finance?tab=held&fact=2')
      held = [fact('9', { reason: 'bad_field' }), ...held]

      document.dispatchEvent(new Event('visibilitychange'))
      await flush()

      expect(rows()).toHaveLength(4)
      expect(field('held-person')).toBe('Person 2')
    })

    it('a refetch that pushes the open fact to the next page says it is gone, not another fact', async () => {
      held = Array.from({ length: ADMIN_HELD_FACTS_PAGE_SIZE }, (_, n) => fact(String(n + 1)))
      await mount(`/admin/finance?tab=held&fact=${ADMIN_HELD_FACTS_PAGE_SIZE}`)
      expect(field('held-person')).toBe(`Person ${ADMIN_HELD_FACTS_PAGE_SIZE}`)

      // A new fact comes in at the top: the open one is the 21st now.
      held = [fact('99'), ...held]
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()

      expect(rows()).toHaveLength(ADMIN_HELD_FACTS_PAGE_SIZE)
      expect(detail()).toBeNull()
      expect(host?.querySelector('[data-testid="held-gone"]')).not.toBeNull()
      expect(host?.querySelector('[data-testid="held-person"]')).toBeNull()
      expect(router.currentRoute.value.query.fact).toBe(String(ADMIN_HELD_FACTS_PAGE_SIZE))
    })
  })
})
