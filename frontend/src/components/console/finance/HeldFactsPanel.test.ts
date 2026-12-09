// =============================================================================
// VELO Frontend -- HeldFactsPanel tests (FE-392)
// =============================================================================
//
// What the held payments own: they write the data layer's facts as they come
// (the person, the sum and the payment number of the API, nothing worked out
// here), say what each reason means and what to do about it, keep the reason,
// the page and the open fact in the URL, never swap an open fact for another
// one that moved off its page, show a dash for a currency or a time of a third
// party's fact that cannot be written, link a payment number only when it is an
// https address, show a narrow window the list and the fact in turn, and keep
// the list on screen over a failed refetch. The invented facts of the demo are
// api/velpayHeldFacts.test.ts. The seam mocked is @/api/velpayHeldFacts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import HeldFactsPanel from '@/components/console/finance/HeldFactsPanel.vue'
import * as heldApi from '@/api/velpayHeldFacts'
import type { HeldFact, HeldFactReason, HeldFactsPage } from '@/api/velpayHeldFacts'
import { ADMIN_HELD_FACTS_PAGE_SIZE } from '@/composables/queries/admin'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/velpayHeldFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/velpayHeldFacts')>()),
  getHeldFacts: vi.fn(),
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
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

function fact(id: string, over: Partial<HeldFact> = {}): HeldFact {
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
      currency: 'UAH',
      issued_at: '2026-12-07T09:00:00Z',
    },
    person: { id: `person-${id}`, name: `Person ${id}` },
    fact: { id: `fact-${id}`, type: 'invoice.overpaid', data: { payment: `order-${id}` } },
    ...over,
  }
}

let held: HeldFact[]

function pageOf(reason: HeldFactReason | '', limit: number, offset: number): HeldFactsPage {
  const matching = held.filter((f) => reason === '' || f.reason === reason)
  return { items: matching.slice(offset, offset + limit), total: matching.length, limit, offset }
}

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

beforeEach(() => {
  media.max = 1920
  held = [
    fact('1'),
    fact('2', { reason: 'key_already_paid', fact_type: 'invoice.paid', payment: null }),
    fact('3', { reason: 'unknown_key', invoice: null, person: null }),
  ]
  toastError.mockReset()
  vi.mocked(heldApi.getHeldFacts)
    .mockReset()
    .mockImplementation(async (reason, limit, offset) => pageOf(reason, limit, offset))
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('HeldFactsPanel', () => {
  it('lists the facts newest first as the API gave them, each with its reason, time, person and sum', async () => {
    await mount()

    expect(rowTexts()).toEqual([
      'Переплата 08.12, 12:30 Person 1 1 234 ₴',
      'Повторная оплата 08.12, 12:30 Person 2 1 234 ₴',
      'Неизвестный инвойс 08.12, 12:30 Не определён 1 234 ₴',
    ])
    expect(asked()).toEqual([['', ADMIN_HELD_FACTS_PAGE_SIZE, 0]])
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
    expect(text(get('[data-testid="held-amount"] dt'))).toBe('Сумма инвойса')
    expect(field('held-amount')).toBe('1 234 ₴')
    expect(field('held-invoice')).toBe('Оплачен, 1 234 ₴, выписан 07.12.2026')
    // The payment number is an id, not an address: text, not a link.
    expect(field('held-order')).toBe('pay-1')
    expect(host?.querySelector('[data-testid="held-order"] a')).toBeNull()
    // No mark of a made refund exists: the screen says why the fact stays.
    expect(text(detail())).toContain('Отметки «возврат сделан» пока нет')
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
      expect(asked().at(-1)).toEqual(['unknown_key', ADMIN_HELD_FACTS_PAGE_SIZE, 0])
      expect(rowTexts()).toHaveLength(1)
      expect(get('[data-testid="held-row"]').textContent).toContain('Неизвестный инвойс')
    })

    it('shows the chosen reason in the filter; a kept link opens with it', async () => {
      await mount('/admin/finance?tab=held&reason=key_already_paid')

      expect(reasonSelect().value).toBe('key_already_paid')
      expect(asked()[0]?.[0]).toBe('key_already_paid')
    })

    it('reads a reason it does not know as every reason', async () => {
      await mount('/admin/finance?tab=held&reason=refunded')

      expect(asked()[0]?.[0]).toBe('')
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
      expect(asked().at(-1)).toEqual(['', ADMIN_HELD_FACTS_PAGE_SIZE, ADMIN_HELD_FACTS_PAGE_SIZE])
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

  describe('loading and failing', () => {
    it('shows the loader on the first load, and no rows in it', async () => {
      let answer: (page: HeldFactsPage) => void = () => undefined
      vi.mocked(heldApi.getHeldFacts).mockReturnValue(
        new Promise<HeldFactsPage>((resolve) => {
          answer = resolve
        }),
      )
      await mount()
      expect(rows()).toHaveLength(0)
      expect(host?.querySelector('.console-loading')).not.toBeNull()

      answer(pageOf('', 20, 0))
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
