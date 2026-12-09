// =============================================================================
// VELO Frontend -- ConsoleCompanyDetailView, CompanyEmployees and CompanyMoney
// tests (FE-357)
// =============================================================================
//
// What the card of a school or company owns: which of the two it shows, money
// only to an admin who may see it, the change of type and of requisites, the
// employees with adding and taking out, the invoices that lead to Finance, and
// what a missing or failed card looks like. The seams mocked are
// @/api/adminCompanies and @/api/financePrices. The card runs with every part
// of a demo build unless a test says it is a normal build: there the type and
// the price are real and the rest is left out (companyCapabilities).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleCompanyDetailView from '@/views/console/people/ConsoleCompanyDetailView.vue'
import { ApiResponseError } from '@/api/client'
import * as companiesApi from '@/api/adminCompanies'
import type { CompanyEmployee, ConsoleSchoolDetail } from '@/api/adminCompanies'
import * as pricesApi from '@/api/financePrices'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { useAuthStore } from '@/stores/auth'
import { loadMyAdminAccess } from '@/composables/queries/admin'

vi.mock('@/api/adminCompanies')
vi.mock('@/api/financePrices')

const ALL_PARTS = { demo: true, requisites: true, employees: true, invoices: true }
const caps = vi.hoisted(() => ({ demo: true, requisites: true, employees: true, invoices: true }))
vi.mock('@/utils/console/companyCapabilities', () => ({ companyCapabilities: () => caps }))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function company(over: Partial<ConsoleSchoolDetail> = {}): ConsoleSchoolDetail {
  return {
    id: 'c1',
    name: 'Company one',
    kind: 'company',
    curator: { user_id: 'u1', display_name: 'Curator One', title: 'HR' },
    masters_count: 4,
    students_count: 21,
    session_price_cents: 1_500_00,
    is_active: true,
    created_at: '2026-05-01T00:00:00Z',
    finance_visible: true,
    contact_email: 'hr@example.com',
    contract_number: '14/2026',
    contract_date: '2026-06-01',
    employees_count: 21,
    active_employees_count: 15,
    ...over,
  }
}

const person = (n: number): CompanyEmployee => ({
  user_id: `e${n}`,
  display_name: `Employee ${n}`,
  email: `e${n}@example.com`,
  added_at: '2026-11-01T10:00:00Z',
})

let card: ConsoleSchoolDetail
let people: CompanyEmployee[]

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let refetch: () => Promise<void>

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  for (let n = 0; n < 6; n++) await nextTick()
}

async function mount(
  url = '/admin/schools/c1',
  beforeMount?: () => Promise<unknown>,
): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/schools', name: 'console-schools', component: { render: () => null } },
      {
        path: '/admin/schools/:id',
        name: 'console-schools-detail',
        component: ConsoleCompanyDetailView,
      },
      { path: '/admin/finance', name: 'console-finance', component: { render: () => null } },
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: { render: () => null },
      },
    ],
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
  app = createApp(RouterView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  if (beforeMount) await app.runWithContext(beforeMount)
  app.mount(host)
  const cache = app.runWithContext(() => useQueryCache())
  // What a window focus does: ask again over what is already shown.
  refetch = async () => {
    // A refetch that fails rejects here too; the screen is what is checked.
    await cache.invalidateQueries().catch(() => {})
    await flush()
  }
  await flush()
}

function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}
const section = (id: string) => host?.querySelector(`[data-testid="${id}"]`) ?? null
function button(scope: ParentNode | null | undefined, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll('button') ?? []).find((b) => text(b) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}
const dialog = () =>
  Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).pop() ?? null
const facts = () =>
  Array.from(section('company-requisites')?.querySelectorAll('.company-card__fact') ?? []).map(
    (el) => [text(el.querySelector('dt')), text(el.querySelector('dd'))],
  )
const tabs = () =>
  Array.from(host?.querySelectorAll('.console-page__tabs [role="tab"]') ?? []).map((t) => text(t))
const badges = () =>
  Array.from(host?.querySelectorAll('.console-page__title-row > :not(h1)') ?? []).map((b) =>
    text(b),
  )
const rowTexts = (scope: string) =>
  Array.from(
    host?.querySelectorAll(`[data-testid="${scope}"] [data-testid="console-table-row"]`) ?? [],
  ).map((r) => text(r))
async function select(el: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  if (!el) throw new Error('no select')
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}
async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
  card = company()
  people = Array.from({ length: 21 }, (_, i) => person(i + 1))
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(companiesApi.getConsoleSchool)
    .mockReset()
    .mockImplementation(async () => structuredClone(card))
  vi.mocked(companiesApi.updateConsoleSchool)
    .mockReset()
    .mockImplementation(async (_id, patch) => {
      card = { ...card, ...patch }
      return structuredClone(card)
    })
  vi.mocked(companiesApi.getCompanyEmployees)
    .mockReset()
    .mockImplementation(async (_id, limit, offset) => ({
      items: people.slice(offset, offset + limit),
      total: people.length,
    }))
  vi.mocked(companiesApi.getCompanyCandidates)
    .mockReset()
    .mockResolvedValue([{ user_id: 'p1', display_name: 'Person One' }])
  vi.mocked(companiesApi.addCompanyEmployee)
    .mockReset()
    .mockImplementation(async () => {
      people = [person(99), ...people]
      return person(99)
    })
  vi.mocked(companiesApi.removeCompanyEmployee)
    .mockReset()
    .mockImplementation(async (_id, userId) => {
      people = people.filter((p) => p.user_id !== userId)
    })
  vi.mocked(companiesApi.getCompanyInvoiceHistory)
    .mockReset()
    .mockResolvedValue({
      currency: 'PLN',
      items: [
        {
          month: '2026-11',
          half: 1,
          period_start: '2026-11-01',
          period_end: '2026-11-15',
          sessions: 12,
          amount_cents: 18_000_00,
          status: 'due',
        },
        {
          month: '2026-10',
          half: 2,
          period_start: '2026-10-16',
          period_end: '2026-10-31',
          sessions: 3,
          amount_cents: null,
          status: 'issued',
        },
      ],
    })
  vi.mocked(pricesApi.getCompanyPrice)
    .mockReset()
    .mockResolvedValue({ currency: 'PLN', current: null, history: [] })
  vi.mocked(pricesApi.setPrice)
    .mockReset()
    .mockResolvedValue({ currency: 'PLN', current: null, history: [] })
})

afterEach(() => {
  Object.assign(caps, ALL_PARTS)
  app?.unmount()
  host?.remove()
  document.body.innerHTML = ''
  window.history.replaceState(null, '')
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ConsoleCompanyDetailView', () => {
  it('writes a company: its marks, requisites, tabs and money', async () => {
    await mount()

    expect(text(host?.querySelector('h1'))).toBe('Company one')
    expect(badges()).toEqual(['Демо-данные', 'компания · B2B', 'Активна'])
    expect(tabs()).toEqual(['Обзор', 'Сотрудники · 21'])
    expect(facts()).toEqual([
      ['Тип', 'компания · B2B'],
      ['Куратор', 'Curator One · HR'],
      ['Контактная почта', 'hr@example.com'],
      ['Договор', '14/2026 · 01.06.2026'],
      ['Сотрудники', '21 · активных 15'],
      ['Мастеров', '4'],
    ])
    expect(section('company-money')).not.toBeNull()
  })

  it('writes dashes for requisites that are not written down', async () => {
    card = company({ contact_email: null, contract_number: null, contract_date: null })
    await mount()

    expect(facts().slice(2, 4)).toEqual([
      ['Контактная почта', '—'],
      ['Договор', '—'],
    ])
  })

  it('writes a school without tabs, requisites to edit, or money', async () => {
    card = company({ kind: 'school', is_active: false })
    await mount('/admin/schools/c1?tab=employees')

    expect(badges()).toEqual(['Демо-данные', 'школа', 'Заморожена'])
    expect(tabs()).toEqual([])
    expect(facts().map(([label]) => label)).toEqual(['Тип', 'Куратор', 'Мастеров', 'Участников'])
    expect(section('company-employees')).toBeNull()
    expect(section('company-money')).toBeNull()
    expect(text(section('company-requisites'))).not.toContain('Изменить')
    expect(companiesApi.getCompanyEmployees).not.toHaveBeenCalled()
  })

  it('shows no money to an admin who may not see it, and asks for none', async () => {
    // The card says no although the role has Finance.
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
    card = company({ finance_visible: false })
    await mount()
    await roleLevelsReceived()

    expect(section('company-money')).toBeNull()
    expect(pricesApi.getCompanyPrice).not.toHaveBeenCalled()
    expect(companiesApi.getCompanyInvoiceHistory).not.toHaveBeenCalled()
  })

  it.each<[string, boolean, unknown]>([
    ['"view"', true, 'view'],
    ['"manage"', true, 'manage'],
    ['"none"', false, 'none'],
    ['empty', false, ''],
    ['missing', false, undefined],
    ['unknown to this build', false, 'owner'],
  ])('a role whose Finance level is %s sees the money: %s', async (_level, seen, finance) => {
    // Roles exist in a demo build only (FE-368).
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance })

    await mount()
    await roleLevelsReceived()

    expect(section('company-money') !== null).toBe(seen)
    expect(vi.mocked(pricesApi.getCompanyPrice).mock.calls.length > 0).toBe(seen)
  })

  it('a missing card is a dead end, not a failure to retry', async () => {
    vi.mocked(companiesApi.getConsoleSchool).mockRejectedValue(
      new ApiResponseError(404, 'gone', 'not_found'),
    )
    await mount()

    expect(text(host)).toContain('Не найдено')
    expect(text(host)).not.toContain('Повторить')
  })

  it('a failed load offers a retry, and a failed refresh keeps the card', async () => {
    vi.mocked(companiesApi.getConsoleSchool).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(toastError).not.toHaveBeenCalled()

    button(host, 'Повторить').click()
    await flush()
    expect(text(host?.querySelector('h1'))).toBe('Company one')

    vi.mocked(companiesApi.getConsoleSchool).mockRejectedValue(new Error('down'))
    await refetch()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(facts()).toHaveLength(6)
  })

  it('changes the type after a confirmation, and nothing after a cancel', async () => {
    await mount()

    button(host, 'Сделать школой').click()
    await flush()
    button(dialog(), 'Отмена').click()
    await vi.advanceTimersByTimeAsync(500)
    await flush()
    expect(dialog()).toBeNull()
    expect(companiesApi.updateConsoleSchool).not.toHaveBeenCalled()

    button(host, 'Сделать школой').click()
    await flush()
    expect(text(dialog())).toContain('Сделать «Company one» школой?')
    button(dialog(), 'Сделать школой').click()
    await flush()

    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls).toEqual([
      ['c1', { kind: 'school' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Тип изменён')
    expect(badges()).toContain('школа')
    expect(section('company-money')).toBeNull()
  })

  it('shows the new type under the toast even when the card cannot be read again', async () => {
    await mount()
    vi.mocked(companiesApi.getConsoleSchool).mockRejectedValue(new Error('down'))

    button(host, 'Сделать школой').click()
    await flush()
    button(dialog(), 'Сделать школой').click()
    await flush()

    expect(toastSuccess).toHaveBeenCalledWith('Тип изменён')
    expect(badges()).toContain('школа')
    expect(badges()).not.toContain('компания · B2B')
  })

  it('sends one change for two presses, and tells a failed one', async () => {
    let fail = (): void => {}
    vi.mocked(companiesApi.updateConsoleSchool).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down')))),
    )
    await mount()
    button(host, 'Сделать школой').click()
    await flush()

    const confirm = button(dialog(), 'Сделать школой')
    confirm.click()
    confirm.click()
    await flush()
    fail()
    await flush()

    expect(companiesApi.updateConsoleSchool).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Не удалось изменить тип')
  })

  it('edits the requisites of a company', async () => {
    await mount()

    button(section('company-requisites'), 'Изменить').click()
    await flush()
    const form = document.body.querySelector<HTMLFormElement>('.company-form')
    const inputs = Array.from(form?.querySelectorAll('input') ?? [])
    expect(inputs.map((i) => i.value)).toEqual(['hr@example.com', '14/2026', '2026-06-01'])
    expect(companiesApi.getCompanyCandidates).not.toHaveBeenCalled()

    const [email] = inputs
    if (!email) throw new Error('no email field')
    await type(email, '')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls).toEqual([
      ['c1', { contact_email: null, contract_number: '14/2026', contract_date: '2026-06-01' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Реквизиты сохранены')
    expect(facts()[2]).toEqual(['Контактная почта', '—'])
  })

  it('goes back where it was opened from, or to the table for a direct link', async () => {
    await mount()
    button(host, 'Назад').click()
    await flush()
    expect(router.currentRoute.value.name).toBe('console-schools')

    await router.push('/admin/schools/c1')
    await flush()
    window.history.replaceState({ back: '/admin/schools?tab=company' }, '')
    const back = vi.spyOn(router, 'back').mockImplementation(() => {})
    button(host, 'Назад').click()
    await flush()

    expect(back).toHaveBeenCalledTimes(1)
  })
})

describe('CompanyEmployees', () => {
  const addButton = () => button(section('company-employees'), 'Добавить')
  const picker = () => section('company-employees')?.querySelector('select')

  async function open(url = '/admin/schools/c1?tab=employees'): Promise<void> {
    await mount(url)
  }

  it('lists one page, and the page rides the URL', async () => {
    await open()
    expect(rowTexts('company-employees')).toHaveLength(20)

    await router.replace({ query: { tab: 'employees', page: '2' } })
    await flush()

    expect(rowTexts('company-employees')).toHaveLength(1)
    expect(rowTexts('company-employees')[0]).toContain('Employee 21')
  })

  it('adds the picked person', async () => {
    await open()
    expect(addButton().disabled).toBe(true)

    await select(picker(), 'p1')
    addButton().click()
    await flush()

    expect(vi.mocked(companiesApi.addCompanyEmployee).mock.calls).toEqual([['c1', 'p1']])
    expect(toastSuccess).toHaveBeenCalledWith('Сотрудник добавлен')
    expect(rowTexts('company-employees')[0]).toContain('Employee 99')
    expect(picker()?.value).toBe('')
  })

  it('sends one addition for two presses', async () => {
    await open()
    await select(picker(), 'p1')
    const form = section('company-employees')?.querySelector('form')

    for (let n = 0; n < 2; n++) {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    }
    await flush()

    expect(companiesApi.addCompanyEmployee).toHaveBeenCalledTimes(1)
  })

  it.each([
    [new ApiResponseError(409, 'there', 'already_member'), 'Этот человек уже в компании'],
    [new Error('down'), 'Не удалось добавить'],
  ])('words a refused addition: %s', async (error, words) => {
    vi.mocked(companiesApi.addCompanyEmployee).mockRejectedValue(error)
    await open()

    await select(picker(), 'p1')
    addButton().click()
    await flush()

    expect(toastError).toHaveBeenCalledWith(words)
    expect(picker()?.value).toBe('p1')
  })

  it('takes a person out after a confirmation, and steps back from an emptied page', async () => {
    await open('/admin/schools/c1?tab=employees&page=2')

    button(section('company-employees'), 'Убрать').click()
    await flush()
    button(dialog(), 'Отмена').click()
    await vi.advanceTimersByTimeAsync(500)
    await flush()
    expect(dialog()).toBeNull()
    expect(companiesApi.removeCompanyEmployee).not.toHaveBeenCalled()

    button(section('company-employees'), 'Убрать').click()
    await flush()
    expect(text(dialog())).toContain('Убрать «Employee 21» из компании?')
    button(dialog(), 'Убрать').click()
    await flush()

    expect(vi.mocked(companiesApi.removeCompanyEmployee).mock.calls).toEqual([['c1', 'e21']])
    expect(toastSuccess).toHaveBeenCalledWith('Сотрудник убран')
    expect(router.currentRoute.value.query).toEqual({ tab: 'employees' })
    expect(rowTexts('company-employees')).toHaveLength(20)
  })

  it('sends one removal for two presses, and tells a failed one', async () => {
    let fail = (): void => {}
    vi.mocked(companiesApi.removeCompanyEmployee).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down')))),
    )
    await open()
    button(section('company-employees'), 'Убрать').click()
    await flush()

    const confirm = button(dialog(), 'Убрать')
    confirm.click()
    confirm.click()
    await flush()
    fail()
    await flush()

    expect(companiesApi.removeCompanyEmployee).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Не удалось убрать')
  })

  it('keeps the people when a background refetch fails, and tells it once', async () => {
    await open()
    vi.mocked(companiesApi.getCompanyEmployees).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(companiesApi.getCompanyEmployees).toHaveBeenCalledTimes(3)
    expect(rowTexts('company-employees')).toHaveLength(20)
    expect(text(section('company-employees'))).not.toContain('Повторить')
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('a failed list offers a retry', async () => {
    vi.mocked(companiesApi.getCompanyEmployees).mockRejectedValueOnce(new Error('down'))
    await open()

    button(section('company-employees'), 'Повторить').click()
    await flush()

    expect(rowTexts('company-employees')).toHaveLength(20)
  })
})

describe('CompanyMoney', () => {
  it('lists the invoices in the currency of the data, and leads to Finance', async () => {
    await mount()

    expect(rowTexts('company-invoices')).toEqual([
      '1–15 ноября1218 000 złК выставлению',
      '16–31 октября3не заданаВыставлен',
    ])
    expect(section('company-invoices')?.querySelector('a')?.getAttribute('href')).toBe(
      '/admin/finance?tab=invoices&company=c1',
    )
    section('company-invoices')
      ?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]')[1]
      ?.click()
    await flush()

    expect(router.currentRoute.value.query).toEqual({
      tab: 'invoices',
      month: '2026-10',
      half: '2',
      company: 'c1',
    })
  })

  it('sends a price for this company', async () => {
    await mount()
    const form = section('company-price')?.querySelector('form')
    const amount = form?.querySelector('input')
    if (!amount) throw new Error('no amount field')

    await type(amount, '1600')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(vi.mocked(pricesApi.setPrice).mock.calls).toEqual([
      [
        { kind: 'company', id: 'c1' },
        { amount_cents: 160000, effective_from: '2026-11-20' },
      ],
    ])
  })

  it('shows the saved price when reading it back fails', async () => {
    vi.mocked(pricesApi.setPrice).mockResolvedValue({
      currency: 'PLN',
      current: {
        amount_cents: 1_600_00,
        effective_from: '2026-11-20',
        effective_to: null,
        changed_by_name: 'Admin A',
      },
      history: [],
    })
    await mount()
    vi.mocked(pricesApi.getCompanyPrice).mockRejectedValue(new Error('down'))
    const form = section('company-price')?.querySelector('form')
    const amount = form?.querySelector('input')
    if (!amount) throw new Error('no amount field')

    await type(amount, '1600')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(text(section('company-price')?.querySelector('[data-testid="price-current"]'))).toBe(
      'Сейчас 1 600 zł, действует с 20.11.2026',
    )
  })

  it('each card fails and is retried on its own', async () => {
    vi.mocked(pricesApi.getCompanyPrice).mockRejectedValueOnce(new Error('down'))
    vi.mocked(companiesApi.getCompanyInvoiceHistory).mockRejectedValueOnce(new Error('down'))
    await mount()

    button(section('company-price'), 'Повторить').click()
    button(section('company-invoices'), 'Повторить').click()
    await flush()

    expect(section('company-price')?.querySelector('form')).toBeTruthy()
    expect(rowTexts('company-invoices')).toHaveLength(2)
  })
})

// FE-371: a role that only views the schools reads the card and changes nothing.
describe.each(['manage', 'view'] as const)('a company card at the schools level "%s"', (level) => {
  const may = level === 'manage'

  /** The card as the router shows it: the role is read before the screen. */
  async function open(url?: string): Promise<void> {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ schools: level })
    await mount(url, () => loadMyAdminAccess())
  }

  it(`offers the changes of the requisites and the price: ${may}`, async () => {
    await open()

    expect(badges().includes('Только просмотр')).toBe(!may)
    expect(text(section('company-requisites')).includes('Изменить')).toBe(may)
    expect(section('company-retype') !== null).toBe(may)
    expect(section('company-price')).not.toBeNull()
    expect(section('company-price')?.querySelector('form') !== null).toBe(may)
  })

  it(`offers the changes of the people: ${may}`, async () => {
    await open('/admin/schools/c1?tab=employees')

    expect(rowTexts('company-employees')).toHaveLength(20)
    expect(section('company-employees')?.querySelector('form') !== null).toBe(may)
    expect(text(section('company-employees')).includes('Убрать')).toBe(may)
    expect(vi.mocked(companiesApi.getCompanyCandidates).mock.calls.length > 0).toBe(may)
  })
})

describe('a company card in a normal build', () => {
  const realOnly = (): void => {
    Object.assign(caps, { demo: false, requisites: false, employees: false, invoices: false })
  }

  it('keeps the real facts and the price, and leaves out what has no endpoint', async () => {
    realOnly()
    card = company({
      contact_email: null,
      contract_number: null,
      contract_date: null,
      employees_count: null,
      active_employees_count: null,
    })
    await mount()

    expect(badges()).toEqual(['компания · B2B', 'Активна'])
    expect(tabs()).toEqual([])
    expect(facts()).toEqual([
      ['Тип', 'компания · B2B'],
      ['Куратор', 'Curator One · HR'],
      ['Мастеров', '4'],
      ['Участников', '21'],
    ])
    expect(section('company-price')).not.toBeNull()
    expect(section('company-invoices')).toBeNull()
    expect(text(section('company-requisites'))).not.toContain('Изменить')
    expect(companiesApi.getCompanyInvoiceHistory).not.toHaveBeenCalled()
    expect(companiesApi.getCompanyEmployees).not.toHaveBeenCalled()
  })

  it('shows the overview even when the address asks for the employees', async () => {
    realOnly()
    await mount('/admin/schools/c1?tab=employees')

    expect(section('company-employees')).toBeNull()
    expect(section('company-requisites')).not.toBeNull()
    expect(companiesApi.getCompanyEmployees).not.toHaveBeenCalled()
  })

  it('leads to the card of the curator, where the verification is', async () => {
    realOnly()
    await mount()

    const link = section('company-requisites')?.querySelector('a')
    expect(text(link)).toBe('Карточка куратора')
    expect(link?.getAttribute('href')).toBe('/admin/masters/u1')
  })

  it('has no such link in a demo build, whose curators are invented', async () => {
    await mount()

    expect(section('company-requisites')?.querySelector('a')).toBeNull()
  })

  it('tells how many bookings stay outside a school made a company', async () => {
    realOnly()
    card = company({ kind: 'school' })
    vi.mocked(companiesApi.updateConsoleSchool).mockImplementation(async () => {
      card = { ...card, kind: 'company' }
      return { ...structuredClone(card), bookings_outside: 3 }
    })
    await mount()

    button(host, 'Сделать компанией').click()
    await flush()
    button(dialog(), 'Сделать компанией').click()
    await flush()

    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls).toEqual([
      ['c1', { kind: 'company' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith(
      'Тип изменён. Будущих записей участников вне компании: 3. Они сохраняются, новые записать нельзя.',
    )
  })

  it('says nothing of bookings when none stay', async () => {
    realOnly()
    card = company({ kind: 'school' })
    vi.mocked(companiesApi.updateConsoleSchool).mockImplementation(async () => ({
      ...structuredClone(card),
      kind: 'company',
      bookings_outside: 0,
    }))
    await mount()

    button(host, 'Сделать компанией').click()
    await flush()
    button(dialog(), 'Сделать компанией').click()
    await flush()

    expect(toastSuccess).toHaveBeenCalledWith('Тип изменён')
  })
})
