// =============================================================================
// VELO Frontend -- ConsoleCompaniesView and CompanyModal tests (FE-357)
// =============================================================================
//
// What the schools and companies table of a demo build owns: it writes the
// rows of the data layer, shows a price only to an admin who may see money,
// keeps the tab, the search and the page in the URL and asks for exactly that,
// keeps its rows when a background refetch fails, opens a card, and writes a new
// company down. The seam mocked is
// @/api/adminCompanies; the demo itself is api/financePrices.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleCompaniesView from '@/views/console/people/ConsoleCompaniesView.vue'
import { ApiResponseError } from '@/api/client'
import * as companiesApi from '@/api/adminCompanies'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import type { ConsoleSchoolDetail, ConsoleSchoolRow } from '@/api/adminCompanies'

vi.mock('@/api/adminCompanies')

// The table runs with every part of a demo build unless a test says it is a
// normal build: there the table is real and a new company has no form yet.
const ALL_PARTS = { demo: true, requisites: true, employees: true, invoices: true }
const caps = vi.hoisted(() => ({ demo: true, requisites: true, employees: true, invoices: true }))
vi.mock('@/utils/console/companyCapabilities', () => ({ companyCapabilities: () => caps }))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function row(id: string, over: Partial<ConsoleSchoolRow> = {}): ConsoleSchoolRow {
  return {
    id,
    name: `School ${id}`,
    kind: 'school',
    curator: { user_id: `u_${id}`, display_name: `Curator ${id}`, title: 'master' },
    masters_count: 3,
    students_count: 40,
    session_price_cents: null,
    is_active: true,
    created_at: '2026-05-01T00:00:00Z',
    ...over,
  }
}

let rows: ConsoleSchoolRow[]
let total: number
let financeVisible: boolean

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let refetch: () => Promise<void>

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  for (let n = 0; n < 4; n++) await nextTick()
}

async function mount(url = '/admin/schools'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/schools', name: 'console-schools', component: ConsoleCompaniesView },
      {
        path: '/admin/schools/:id',
        name: 'console-schools-detail',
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
  app = createApp(RouterView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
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
/** The text nodes of a cell, one space between them. */
function words(el: Element): string {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    parts.push(node.textContent ?? '')
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
const table = () =>
  Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map((r) =>
    Array.from(r.querySelectorAll('[role="cell"]'))
      .map((cell) => words(cell))
      // The curator's avatar writes initials before the name.
      .map((cell) => cell.replace(/^\S{1,2} (?=Curator)/, '')),
  )
const head = () =>
  Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map((c) => text(c))
const tabs = () => Array.from(host?.querySelectorAll('[role="tab"]') ?? []).map((t) => text(t))
function button(scope: ParentNode | null | undefined, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll('button') ?? []).find((b) => text(b) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}
function searchField(): HTMLInputElement {
  const found = host?.querySelector<HTMLInputElement>('.companies-search input')
  if (!found) throw new Error('no search field')
  return found
}
async function type(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}
const asked = () => vi.mocked(companiesApi.getConsoleSchools).mock.calls.map(([query]) => query)

// -- the form of a new company (teleported to the body) -------------------------
const forms = () => Array.from(document.body.querySelectorAll<HTMLFormElement>('.company-form'))
function form(): HTMLFormElement {
  const found = forms().pop()
  if (!found) throw new Error('no company form')
  return found
}
function formField(label: string): HTMLInputElement {
  const box = Array.from(form().querySelectorAll('.v-input')).find((el) =>
    text(el.querySelector('label')).startsWith(label),
  )
  const input = box?.querySelector('input')
  if (!input) throw new Error(`no field ${label}`)
  return input
}
async function pickCurator(id: string): Promise<void> {
  const select = form().querySelector('select')
  if (!select) throw new Error('no curator select')
  select.value = id
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}
async function submit(): Promise<void> {
  form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}
const formErrors = () =>
  Array.from(form().querySelectorAll('.v-field-error--open')).map((el) => text(el))

beforeEach(() => {
  vi.useFakeTimers()
  rows = [
    row('1', {
      kind: 'company',
      curator: { user_id: 'u_1', display_name: 'Curator 1', title: 'HR' },
      session_price_cents: 1_500_00,
    }),
    row('2', { is_active: false }),
  ]
  total = rows.length
  financeVisible = true
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(companiesApi.getConsoleSchools)
    .mockReset()
    .mockImplementation(async () => ({
      items: rows,
      total,
      currency: 'PLN',
      finance_visible: financeVisible,
      counts: { all: 12, school: 8, company: 4, frozen: 0 },
    }))
  vi.mocked(companiesApi.getCompanyCandidates)
    .mockReset()
    .mockResolvedValue([{ user_id: 'p1', display_name: 'Person One' }])
  vi.mocked(companiesApi.createCompany)
    .mockReset()
    .mockResolvedValue({ id: 'new' } as ConsoleSchoolDetail)
})

afterEach(() => {
  Object.assign(caps, ALL_PARTS)
  vi.restoreAllMocks()
  app?.unmount()
  host?.remove()
  document.body.innerHTML = ''
  app = null
  host = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ConsoleCompaniesView', () => {
  it('writes schools and companies, marked as demo data', async () => {
    await mount()

    expect(text(host?.querySelector('.console-page__title-row'))).toContain('Демо-данные')
    expect(tabs()).toEqual(['Все · 12', 'Школы · 8', 'Компании · 4', 'Замороженные'])
    expect(table()).toEqual([
      ['School 1 компания · B2B', 'Curator 1 HR', '3', '40', '1 500 zł', 'Активна'],
      ['School 2 школа', 'Curator 2 master', '3', '40', '—', 'Заморожена'],
    ])
  })

  it('has no price column for an admin who may not see money', async () => {
    financeVisible = false
    await mount()

    expect(head()).toEqual(['Название', 'Куратор', 'Мастеров', 'Участников', 'Статус'])
  })

  it('has no price column for a role without Finance', async () => {
    // Roles exist in a demo build only (FE-368).
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'none' })

    await mount()
    await roleLevelsReceived()

    expect(head()).toEqual(['Название', 'Куратор', 'Мастеров', 'Участников', 'Статус'])
  })

  it.each([
    ['Школы · 8', 'school', { kind: 'school' }],
    ['Компании · 4', 'company', { kind: 'company' }],
    ['Замороженные', 'frozen', { is_active: false }],
  ])('the tab %s rides the URL and asks for its rows', async (label, tab, filter) => {
    await mount('/admin/schools?page=2')

    button(host, label).click()
    await flush()

    expect(router.currentRoute.value.query).toEqual({ tab })
    expect(asked().at(-1)).toEqual({ ...filter, limit: 20, offset: 0 })
  })

  it('searches once the typing stops, from the first page', async () => {
    total = 60
    await mount('/admin/schools?page=3')
    const before = asked().length

    await type(searchField(), 'Har')
    await vi.advanceTimersByTimeAsync(200)
    await type(searchField(), ' Harbour ')
    await vi.advanceTimersByTimeAsync(299)
    expect(asked()).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(1)
    await flush()

    expect(router.currentRoute.value.query).toEqual({ search: 'Harbour' })
    expect(asked().at(-1)).toEqual({ search: 'Harbour', limit: 20, offset: 0 })
    // The field keeps what is being typed, spaces and all.
    expect(searchField().value).toBe(' Harbour ')
  })

  it('takes the search of the URL into the field, and follows it', async () => {
    await mount('/admin/schools?search=Quiet')
    expect(searchField().value).toBe('Quiet')

    await router.replace({ query: {} })
    await flush()

    expect(searchField().value).toBe('')
  })

  it('keeps the page of a search the URL brought, rather than searching anew', async () => {
    total = 60
    await mount()

    // The back button: a search and its page arrive together.
    await router.replace({ query: { search: 'Quiet', page: '2' } })
    await flush()
    await vi.advanceTimersByTimeAsync(300)
    await flush()

    expect(router.currentRoute.value.query).toEqual({ search: 'Quiet', page: '2' })
  })

  it('opens the card of a row', async () => {
    await mount()

    host?.querySelector<HTMLElement>('[data-testid="console-table-row"]')?.click()
    await flush()

    expect(router.currentRoute.value.fullPath).toBe('/admin/schools/1')
  })

  it('keeps the table when a background refetch fails, and tells it once', async () => {
    await mount()
    vi.mocked(companiesApi.getConsoleSchools).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(asked()).toHaveLength(3)
    expect(table()).toHaveLength(2)
    expect(text(host)).not.toContain('Повторить')
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('a failed load offers a retry', async () => {
    vi.mocked(companiesApi.getConsoleSchools).mockRejectedValueOnce(new Error('down'))
    await mount()

    expect(toastError).toHaveBeenCalledTimes(1)
    button(host, 'Повторить').click()
    await flush()

    expect(table()).toHaveLength(2)
  })
})

describe('CompanyModal: a new company', () => {
  async function openForm(): Promise<void> {
    await mount()
    button(host, 'Добавить компанию').click()
    await flush()
  }

  it('asks for the people only once it is opened', async () => {
    await mount()
    expect(companiesApi.getCompanyCandidates).not.toHaveBeenCalled()

    button(host, 'Добавить компанию').click()
    await flush()

    expect(companiesApi.getCompanyCandidates).toHaveBeenCalledTimes(1)
  })

  it('names what is missing and sends nothing', async () => {
    await openForm()

    await type(formField('Контактная почта'), 'not-an-address')
    await submit()

    expect(formErrors()).toEqual(['Укажите название', 'Выберите куратора', 'Проверьте адрес почты'])
    expect(companiesApi.createCompany).not.toHaveBeenCalled()

    await type(formField('Название'), 'Firm')
    await pickCurator('p1')
    await type(formField('Контактная почта'), '')
    expect(formErrors()).toEqual([])
  })

  it('writes the company down and opens its card', async () => {
    await openForm()
    await type(formField('Название'), '  Firm  ')
    await pickCurator('p1')
    await type(formField('Номер договора'), ' 7/2026 ')

    await submit()

    expect(vi.mocked(companiesApi.createCompany).mock.calls).toEqual([
      [
        {
          name: 'Firm',
          curator_user_id: 'p1',
          contact_email: null,
          contract_number: '7/2026',
          contract_date: null,
        },
      ],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Компания добавлена')
    expect(router.currentRoute.value.fullPath).toBe('/admin/schools/new')
  })

  it('tells a taken name next to the name and keeps the form', async () => {
    vi.mocked(companiesApi.createCompany).mockRejectedValue(
      new ApiResponseError(409, 'taken', 'name_taken'),
    )
    await openForm()
    await type(formField('Название'), 'Firm')
    await pickCurator('p1')

    await submit()

    expect(formErrors()).toEqual(['Такое название уже занято'])
    expect(toastError).not.toHaveBeenCalled()
    expect(formField('Название').value).toBe('Firm')
  })

  it('says that another refusal did not save', async () => {
    vi.mocked(companiesApi.createCompany).mockRejectedValue(new Error('down'))
    await openForm()
    await type(formField('Название'), 'Firm')
    await pickCurator('p1')

    await submit()

    expect(toastError).toHaveBeenCalledWith('Не удалось сохранить')
    expect(forms()).toHaveLength(1)
  })

  it('sends one company for two presses, and stays open while it is in flight', async () => {
    let answer = (): void => {}
    vi.mocked(companiesApi.createCompany).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ id: 'new' } as never))),
    )
    await openForm()
    await type(formField('Название'), 'Firm')
    await pickCurator('p1')

    await submit()
    await submit()
    button(form(), 'Отмена').click()
    await flush()
    // Long enough for a closing window to be gone.
    await vi.advanceTimersByTimeAsync(500)

    expect(forms()).toHaveLength(1)
    expect(text(document.body)).not.toContain('Сбросить изменения?')
    expect(companiesApi.createCompany).toHaveBeenCalledTimes(1)
    answer()
    await flush()
  })

  it('asks before dropping what was typed, and closes a clean form at once', async () => {
    await openForm()
    await type(formField('Название'), 'Firm')

    button(form(), 'Отмена').click()
    await flush()
    expect(text(document.body)).toContain('Сбросить изменения?')
    button(document.body, 'Сбросить').click()
    await flush()
    await vi.advanceTimersByTimeAsync(500)

    button(host, 'Добавить компанию').click()
    await flush()
    expect(formField('Название').value).toBe('')
    button(form(), 'Отмена').click()
    await vi.advanceTimersByTimeAsync(500)
    await flush()
    expect(forms()).toHaveLength(0)
  })
})

// FE-371: a role that only views the schools adds no company.
describe.each(['manage', 'view'] as const)('the schools list at the level "%s"', (level) => {
  const may = level === 'manage'

  it(`offers a new company: ${may}`, async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ schools: level })
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(table().length).toBeGreaterThan(0)
    expect(host?.querySelector('[data-testid="view-only"]') !== null).toBe(!may)
    const add = Array.from(host?.querySelectorAll('.console-page button') ?? []).filter((b) =>
      text(b).startsWith('Добавить'),
    )
    expect(add.length > 0).toBe(may)
  })
})

describe('the schools list in a normal build', () => {
  beforeEach(() => {
    Object.assign(caps, { demo: false, requisites: false, employees: false, invoices: false })
  })

  it('writes the real table: no demo mark, no form of a new company, its own note', async () => {
    await mount()

    expect(text(host?.querySelector('.console-page__title-row'))).not.toContain('Демо-данные')
    expect(text(host)).not.toContain('Добавить компанию')
    expect(text(host?.querySelector('.companies-note'))).toBe(
      'Компания — закрытая школа: её участники видят и записываются только на практики своей школы.',
    )
    expect(tabs()).toEqual(['Все · 12', 'Школы · 8', 'Компании · 4', 'Замороженные'])
    expect(table()).toEqual([
      ['School 1 компания · B2B', 'Curator 1 HR', '3', '40', '1 500 zł', 'Активна'],
      ['School 2 школа', 'Curator 2 master', '3', '40', '—', 'Заморожена'],
    ])
    expect(companiesApi.getCompanyCandidates).not.toHaveBeenCalled()
  })

  it('opens the card of a row, a school or a company', async () => {
    await mount()

    const [, second] = Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? [])
    ;(second as HTMLElement).click()
    await flush()

    expect(router.currentRoute.value.fullPath).toBe('/admin/schools/2')
  })
})
