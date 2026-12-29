// =============================================================================
// VELO Frontend -- ConsoleCompanyDetailView, CompanyEmployees, CompanyLimitCard
// and CompanyMoney tests (FE-357)
// =============================================================================
//
// What the card of a school or company owns: which of the two it shows, money
// only to an admin who may see it, the change of type and of requisites, the
// employees with binding and excluding, the session limit, the invoices that
// lead to Finance, and what a missing or failed card looks like. The seams
// mocked are @/api/adminCompanies and @/api/financePrices; the requests behind
// them are api/adminCompanies.test.ts. The requisites are the API's in every
// build (BE-365); until then only a demo build had them, and the tests of a
// normal build said it had none, rightly.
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
import type { CompanyInvoiceDetail, SessionLimitPeriod } from '@/api/types'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { applyInstanceConfig } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { loadMyAdminAccess } from '@/composables/queries/admin'

vi.mock('@/api/adminCompanies')
vi.mock('@/api/financePrices')
// The invite link's own tests are components/console/companies/CompanyInviteCard.test.ts.
const picture = vi.hoisted(() => ({ draw: vi.fn(), save: vi.fn() }))
vi.mock('@/platform/pathPng', () => ({ pathPng: picture.draw }))
vi.mock('@/platform/download', () => ({ downloadFile: picture.save }))

const media = vi.hoisted(() => ({ max: 1440 }))
vi.mock('@/composables/useMediaQuery', async () => {
  const { computed } = await import('vue')
  return {
    // A window `media.max` px wide.
    useMediaQuery: (query: string) =>
      computed(() => media.max <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0)),
  }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

function company(over: Partial<ConsoleSchoolDetail> = {}): ConsoleSchoolDetail {
  return {
    id: 'c1',
    name: 'Company one',
    kind: 'company',
    curator: { user_id: 'u1', display_name: 'Curator One', telegram_username: 'curator_one' },
    masters_count: 4,
    students_count: 21,
    is_active: true,
    created_at: '2026-05-01T00:00:00Z',
    contact_email: 'hr@example.com',
    contract_number: '14/2026',
    contract_date: '2026-06-01',
    ...over,
  }
}

const person = (n: number, over: Partial<CompanyEmployee> = {}): CompanyEmployee => ({
  user_id: `e${n}`,
  display_name: `Employee ${n}`,
  email: `e${n}@example.com`,
  telegram_username: null,
  joined_at: '2026-11-01T10:00:00Z',
  status: 'member',
  excluded_at: null,
  note: null,
  ...over,
})

const invoice = (over: Partial<CompanyInvoiceDetail>): CompanyInvoiceDetail => ({
  company_id: 'c1',
  company_name: 'Company one',
  sessions: 0,
  events: 0,
  price_state: 'empty',
  unit_price_cents: null,
  events_amount_cents: null,
  amount_cents: null,
  status: 'open',
  issued_at: null,
  changed_since_issue: false,
  month: '2026-11',
  half: 1,
  period_start: '2026-11-01',
  period_end: '2026-11-15',
  currency: 'PLN',
  counts: {} as CompanyInvoiceDetail['counts'],
  lines: [],
  event_lines: [],
  ...over,
})

let card: ConsoleSchoolDetail
let people: CompanyEmployee[]
/** The company's limit as the server holds it; null -- none. */
let limit: { count: number; period: SessionLimitPeriod } | null

/** The limit answer of the server, without its employees. */
function limitAnswer() {
  return {
    school_id: 'c1',
    session_limit: limit?.count ?? null,
    period: limit?.period ?? null,
    period_start: limit ? '2026-11-01' : null,
    period_end: limit ? '2026-11-30' : null,
  }
}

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
  media.max = 1440
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
  card = company()
  people = Array.from({ length: 21 }, (_, i) => person(i + 1))
  limit = null
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  vi.mocked(companiesApi.getConsoleSchool)
    .mockReset()
    .mockImplementation(async () => structuredClone(card))
  vi.mocked(companiesApi.updateConsoleSchool)
    .mockReset()
    .mockImplementation(async (_id, patch) => {
      card = { ...card, ...patch }
      return structuredClone(card)
    })
  vi.mocked(companiesApi.getCompanyInvite)
    .mockReset()
    .mockResolvedValue('https://api.test/i/school__first')
  vi.mocked(companiesApi.changeCompanyInvite).mockReset()
  picture.draw.mockReset().mockResolvedValue(new Blob(['png']))
  picture.save.mockReset()
  vi.mocked(companiesApi.getCompanyEmployees)
    .mockReset()
    .mockImplementation(async (_id, { limit: size, offset }) => ({
      items: people.slice(offset, offset + size),
      total: people.length,
      limit: size,
      offset,
    }))
  vi.mocked(companiesApi.bindCompanyEmployee)
    .mockReset()
    .mockImplementation(async () => {
      people = [person(99), ...people]
      return { employee: person(99), outcome: 'joined' }
    })
  vi.mocked(companiesApi.excludeCompanyEmployee)
    .mockReset()
    .mockImplementation(async (_id, userId) => {
      people = people.filter((p) => p.user_id !== userId)
    })
  vi.mocked(companiesApi.getCompanySessionLimit)
    .mockReset()
    .mockImplementation(async () => ({
      ...limitAnswer(),
      employees: { items: [], total: 0, limit: 1, offset: 0 },
    }))
  vi.mocked(companiesApi.getCompanyLimitUsage)
    .mockReset()
    .mockImplementation(async () => ({
      ...limitAnswer(),
      employees: limit
        ? [{ user_id: 'e1', display_name: 'Employee 1', is_student: true, used: 1, remaining: 2 }]
        : [],
    }))
  vi.mocked(companiesApi.setCompanySessionLimit)
    .mockReset()
    .mockImplementation(async (_id, body) => {
      limit =
        body.session_limit === null || body.period === null
          ? null
          : { count: body.session_limit, period: body.period }
      return { school_id: 'c1', ...body }
    })
  vi.mocked(companiesApi.getCompanyInvoiceHistory)
    .mockReset()
    .mockResolvedValue({
      currency: 'PLN',
      items: [
        invoice({
          sessions: 12,
          price_state: 'single',
          unit_price_cents: 1_500_00,
          amount_cents: 18_000_00,
          status: 'due',
        }),
        invoice({
          month: '2026-10',
          half: 2,
          period_start: '2026-10-16',
          period_end: '2026-10-31',
          events: 2,
          price_state: 'events',
          events_amount_cents: 900_00,
          amount_cents: 900_00,
          status: 'issued',
        }),
        invoice({
          month: '2026-10',
          period_start: '2026-10-01',
          period_end: '2026-10-15',
          sessions: 3,
          price_state: 'missing',
        }),
      ],
    })
  vi.mocked(pricesApi.getCompanyPrice)
    .mockReset()
    .mockResolvedValue({ currency: 'PLN', today: '2026-12-14', current: null, history: [] })
  vi.mocked(pricesApi.setPrice)
    .mockReset()
    .mockResolvedValue({ currency: 'PLN', today: '2026-12-14', current: null, history: [] })
})

afterEach(() => {
  applyInstanceConfig(null)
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
  it('writes a company: its marks, facts, tabs, limit and money', async () => {
    await mount()

    expect(text(host?.querySelector('h1'))).toBe('Company one')
    expect(badges()).toEqual(['компания · B2B', 'Активна'])
    expect(tabs()).toEqual(['Обзор', 'Сотрудники · 21'])
    expect(facts()).toEqual([
      ['Тип', 'компания · B2B'],
      ['Куратор', 'Curator One'],
      ['Telegram', '@curator_one'],
      ['Контактная почта', 'hr@example.com'],
      ['Договор', '14/2026 · 01.06.2026'],
      ['Сотрудники', '21'],
      ['Мастеров', '4'],
    ])
    expect(section('company-limit')).not.toBeNull()
    expect(section('company-money')).not.toBeNull()
  })

  // A curator always has a master's name (BE-127); an empty one, which this
  // test used to build, had a dash.
  it('writes dashes for what is not written down', async () => {
    card = company({
      curator: { user_id: 'u1', display_name: 'Iryna Bondar', telegram_username: null },
      contact_email: null,
      contract_number: null,
      contract_date: null,
    })
    await mount()

    expect(facts().slice(1, 5)).toEqual([
      ['Куратор', 'Iryna Bondar'],
      ['Telegram', '—'],
      ['Контактная почта', '—'],
      ['Договор', '—'],
    ])
  })

  it('writes a school without tabs, requisites to edit, limit or money', async () => {
    card = company({ kind: 'school', is_active: false })
    await mount('/admin/schools/c1?tab=employees')

    expect(badges()).toEqual(['школа', 'Заморожена'])
    expect(tabs()).toEqual([])
    expect(facts().map(([label]) => label)).toEqual([
      'Тип',
      'Куратор',
      'Telegram',
      'Мастеров',
      'Участников',
    ])
    expect(section('company-employees')).toBeNull()
    expect(section('company-limit')).toBeNull()
    expect(section('company-invite')).toBeNull()
    expect(companiesApi.getCompanyInvite).not.toHaveBeenCalled()
    expect(section('company-money')).toBeNull()
    expect(text(section('company-requisites'))).not.toContain('Изменить')
    expect(companiesApi.getCompanyEmployees).not.toHaveBeenCalled()
    expect(companiesApi.getCompanySessionLimit).not.toHaveBeenCalled()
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
    expect(vi.mocked(companiesApi.getCompanyInvoiceHistory).mock.calls.length > 0).toBe(seen)
    // The session limit is a school's setting, not its money.
    expect(section('company-limit')).not.toBeNull()
  })

  it.each([
    [404, 'school_not_found'],
    [422, 'validation_error'],
  ])(
    'a card the API refuses with %i is a dead end, not a failure to retry',
    async (status, code) => {
      vi.mocked(companiesApi.getConsoleSchool).mockRejectedValue(
        new ApiResponseError(status, 'gone', code),
      )
      await mount()

      expect(text(host)).toContain('Не найдено')
      expect(text(host)).not.toContain('Повторить')
    },
  )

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
    expect(facts()).toHaveLength(7)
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
    expect(text(dialog())).toContain(
      'Сделать «Company one» школой? Лимит сессий за счёт компании, если задан, будет снят.',
    )
    button(dialog(), 'Сделать школой').click()
    await flush()

    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls).toEqual([
      ['c1', { kind: 'school' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Тип изменён')
    expect(badges()).toContain('школа')
    expect(section('company-money')).toBeNull()
    expect(section('company-limit')).toBeNull()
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

    const [email] = inputs
    if (!email) throw new Error('no email field')
    await type(email, '')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls).toEqual([
      ['c1', { contact_email: null, contract_number: '14/2026', contract_date: '2026-06-01' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Реквизиты сохранены')
    expect(facts()[3]).toEqual(['Контактная почта', '—'])
  })

  // -- The requisites form and the server's bounds (BE-365) --
  async function openRequisites(): Promise<{
    form: HTMLFormElement
    email: HTMLInputElement
    number: HTMLInputElement
  }> {
    button(section('company-requisites'), 'Изменить').click()
    await flush()
    const form = document.body.querySelector<HTMLFormElement>('.company-form')
    const [email, number] = Array.from(form?.querySelectorAll('input') ?? [])
    if (!form || !email || !number) throw new Error('no requisites form')
    return { form, email, number }
  }

  async function submitRequisites(form: HTMLFormElement): Promise<void> {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()
  }

  it('takes no more of a requisite than the API keeps', async () => {
    await mount()

    const { email, number } = await openRequisites()

    expect([email.maxLength, number.maxLength]).toEqual([254, 100])
  })

  it('writes a refused address at its field and keeps what was typed', async () => {
    vi.mocked(companiesApi.updateConsoleSchool).mockRejectedValue(
      new ApiResponseError(422, 'This is not an email address.', 'address_invalid'),
    )
    await mount()

    const { form, email } = await openRequisites()
    // The server refuses what the field's own check lets through.
    await type(email, 'ab@example.com')
    await submitRequisites(form)

    expect(text(form.querySelector('.v-input--error'))).toContain('Проверьте адрес почты')
    expect(email.value).toBe('ab@example.com')
    expect(toastError).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  // FE-550: the address is checked as every address of the product is.
  it('says an address that does not read as one once the field is left, not while it is typed', async () => {
    await mount()
    const { form, email } = await openRequisites()
    const error = (): string => text(form.querySelector('.v-field-error--open'))
    expect(email.getAttribute('enterkeyhint')).toBe('next')

    email.dispatchEvent(new FocusEvent('focus'))
    await type(email, 'not-an-address')
    expect(error()).toBe('')

    email.dispatchEvent(new FocusEvent('blur'))
    await flush()
    expect(error()).toBe('Это не похоже на адрес почты.')

    await type(email, 'hr@example.org')
    expect(error()).toBe('')
  })

  it('sends nothing while the typed address does not read as one', async () => {
    await mount()
    const { form, email } = await openRequisites()

    await type(email, 'a,b@example.com')
    await submitRequisites(form)

    expect(companiesApi.updateConsoleSchool).not.toHaveBeenCalled()
    expect(text(form.querySelector('.v-field-error--open'))).toBe('Это не похоже на адрес почты.')
    expect(document.activeElement).toBe(email)
  })

  it('saves the contract over a stored address of another shape, and sends it as stored', async () => {
    card = company({ contact_email: 'hr@localhost' })
    await mount()
    const { form, email, number } = await openRequisites()

    email.dispatchEvent(new FocusEvent('blur'))
    await type(number, '15/2026')
    await submitRequisites(form)

    expect(text(form.querySelector('.v-field-error--open'))).toBe('')
    expect(vi.mocked(companiesApi.updateConsoleSchool).mock.calls[0]?.[1]).toMatchObject({
      contact_email: 'hr@localhost',
      contract_number: '15/2026',
    })
  })

  /** What a real browser says of a date with a part missing. */
  function cutShort(form: HTMLFormElement): HTMLInputElement {
    const date = form.querySelector<HTMLInputElement>('input[type="date"]')
    if (!date) throw new Error('no date field')
    Object.defineProperty(date, 'validity', { value: { badInput: true }, configurable: true })
    return date
  }

  it('does not erase the stored day over a date typed in part', async () => {
    await mount()
    const { form } = await openRequisites()
    const date = cutShort(form)
    await type(date, '')

    await submitRequisites(form)

    expect(companiesApi.updateConsoleSchool).not.toHaveBeenCalled()
    expect(text(form.querySelector('.v-field-error--open'))).toBe('Укажите дату')

    Object.defineProperty(date, 'validity', { value: { badInput: false }, configurable: true })
    await type(date, '2026-07-01')
    expect(text(form.querySelector('.v-field-error--open'))).toBe('')
  })

  it('opens again with nothing said', async () => {
    // A stored address of another shape: only the reset can silence it.
    card = company({ contact_email: 'hr@localhost' })
    await mount()
    const first = await openRequisites()
    await type(first.email, 'not-an-address')
    await submitRequisites(first.form)
    cutShort(first.form)
    await submitRequisites(first.form)
    button(first.form, 'Отмена').click()
    await flush()
    button(dialog(), 'Сбросить').click()
    await flush()

    const { form } = await openRequisites()

    expect(text(form.querySelector('.v-field-error--open'))).toBe('')
  })

  it('shows the saved requisites even when the card cannot be read again', async () => {
    await mount()
    const { form, number } = await openRequisites()
    await type(number, '15/2026')
    vi.mocked(companiesApi.getConsoleSchool).mockRejectedValue(new Error('down'))

    await submitRequisites(form)

    expect(toastSuccess).toHaveBeenCalledWith('Реквизиты сохранены')
    expect(facts()[4]).toEqual(['Договор', '15/2026 · 01.06.2026'])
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

const EMPLOYEES = '/admin/schools/c1?tab=employees'
/** The words of the note are the brand package's; without one a text reads as its key. */
const NOTE = 'console.companies.employees.note'
const employees = () => section('company-employees')
const emailField = (): HTMLInputElement => {
  const found = employees()?.querySelector<HTMLInputElement>('.company-employees__email input')
  if (!found) throw new Error('no email field')
  return found
}
const bindButton = () => button(employees(), 'Привязать по почте')
const askedPeople = () =>
  vi.mocked(companiesApi.getCompanyEmployees).mock.calls.map(([, query]) => query)
const fieldError = () => text(employees()?.querySelector('.v-field-error--open'))
const columns = () =>
  Array.from(employees()?.querySelectorAll('[role="columnheader"]') ?? []).map((c) => text(c))
const cells = (n: number) => {
  const row = employees()?.querySelectorAll('[data-testid="console-table-row"]').item(n)
  return Array.from(row?.querySelectorAll('[role="cell"]') ?? []).map((c) => text(c))
}

describe('CompanyEmployees', () => {
  it('lists one page, and the page rides the URL', async () => {
    await mount(EMPLOYEES)
    expect(rowTexts('company-employees')).toHaveLength(20)

    await router.replace({ query: { tab: 'employees', page: '2' } })
    await flush()

    expect(rowTexts('company-employees')).toHaveLength(1)
    expect(rowTexts('company-employees')[0]).toContain('Employee 21')
    expect(askedPeople().at(-1)).toEqual({ limit: 20, offset: 20 })
  })

  it('writes a member and an excluded one, who can only be bound again', async () => {
    people = [
      person(1, { telegram_username: 'emp_one' }),
      person(2, { status: 'excluded', excluded_at: '2026-11-10T10:00:00Z' }),
    ]
    await mount(EMPLOYEES)

    expect(columns()).toEqual(['Сотрудник', `${NOTE}.label`, 'В компании с', 'Статус', ''])
    expect(cells(0)[0]).toContain('e1@example.com@emp_one')
    expect(cells(0).slice(2)).toEqual(['01.11.2026', 'в компании', 'Исключить'])
    expect(cells(1).slice(2)).toEqual(['01.11.2026', 'исключён10.11.2026', ''])
    expect(text(employees()?.querySelector('[data-testid="company-employees-limit"]'))).toContain(
      'Без лимита',
    )
  })

  it('writes the sessions left under a limit', async () => {
    limit = { count: 3, period: 'month' }
    people = [person(1), person(2, { status: 'excluded', excluded_at: '2026-11-10T10:00:00Z' })]
    await mount(EMPLOYEES)

    expect(columns()).toEqual([
      'Сотрудник',
      `${NOTE}.label`,
      'В компании с',
      'Статус',
      'Осталось сессий',
      '',
    ])
    expect(cells(0)[4]).toBe('2использовано 1')
    expect(cells(1)[4]).toBe('—')
    expect(text(employees()?.querySelector('[data-testid="company-employees-limit"]'))).toBe(
      '3 сессии на сотрудника в месяц · 1–30 ноября',
    )
  })

  it('marks a member with no sessions left (FE-387)', async () => {
    limit = { count: 3, period: 'month' }
    people = [person(1)]
    vi.mocked(companiesApi.getCompanyLimitUsage).mockImplementation(async () => ({
      ...limitAnswer(),
      employees: [
        { user_id: 'e1', display_name: 'Employee 1', is_student: true, used: 3, remaining: 0 },
      ],
    }))
    await mount(EMPLOYEES)

    expect(cells(0)[4]?.replace(/\s/g, '')).toBe('0использовано3')
    expect(employees()?.querySelector('.console-badge--warning')?.textContent?.trim()).toBe('0')
  })

  it('asks the server for a status and a search, from the first page', async () => {
    await mount(`${EMPLOYEES}&page=2`)

    button(employees(), 'Исключённые').click()
    await flush()
    expect(router.currentRoute.value.query).toEqual({ tab: 'employees', status: 'excluded' })
    expect(askedPeople().at(-1)).toEqual({ status: 'excluded', limit: 20, offset: 0 })

    const search = employees()?.querySelector<HTMLInputElement>('.company-employees__search input')
    if (!search) throw new Error('no search field')
    await type(search, ' anna ')
    await vi.advanceTimersByTimeAsync(300)
    await flush()

    expect(router.currentRoute.value.query).toEqual({
      tab: 'employees',
      status: 'excluded',
      search: 'anna',
    })
    expect(askedPeople().at(-1)).toEqual({
      search: 'anna',
      status: 'excluded',
      limit: 20,
      offset: 0,
    })
  })

  it.each([
    ['joined', toastSuccess, 'Сотрудник привязан'],
    ['already_member', toastInfo, 'Этот человек уже в компании'],
    ['restored', toastSuccess, 'Сотрудник возвращён в компанию'],
  ] as const)('binds by email and words the answer "%s"', async (outcome, told, words) => {
    vi.mocked(companiesApi.bindCompanyEmployee).mockResolvedValue({ employee: person(9), outcome })
    await mount(EMPLOYEES)
    expect(bindButton().disabled).toBe(true)

    await type(emailField(), ' a@b.test ')
    bindButton().form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(vi.mocked(companiesApi.bindCompanyEmployee).mock.calls).toEqual([['c1', 'a@b.test']])
    expect(told).toHaveBeenCalledWith(words)
    expect(emailField().value).toBe('')
  })

  // FE-550: checked before it is sent, and said once the field is left.
  it('sends no address that does not read as one, and says so at the field', async () => {
    await mount(EMPLOYEES)
    await type(emailField(), 'a@b')
    expect(fieldError()).toBe('')

    bindButton().form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(companiesApi.bindCompanyEmployee).not.toHaveBeenCalled()
    expect(fieldError()).toBe('Это не похоже на адрес почты.')
    expect(document.activeElement).toBe(emailField())
    expect(emailField().maxLength).toBe(254)
    expect(emailField().getAttribute('enterkeyhint')).toBe('next')
  })

  it('says the same once the field is left', async () => {
    await mount(EMPLOYEES)
    await type(emailField(), 'a@b')

    emailField().dispatchEvent(new FocusEvent('blur'))
    await flush()

    expect(fieldError()).toBe('Это не похоже на адрес почты.')
  })

  it.each([
    [422, 'address_invalid', 'Проверьте адрес почты'],
    [
      404,
      'email_not_registered',
      'С этой подтверждённой почтой никого нет: сначала человек должен зарегистрироваться',
    ],
    [409, 'own_school', 'Это куратор компании'],
    [409, 'already_master', 'Этот человек уже мастер компании'],
    [
      409,
      'blocked_as_master',
      'Этот человек заблокирован в компании как мастер: снять блокировку может только куратор',
    ],
  ])('says next to the address why it was refused: %i %s', async (status, code, words) => {
    vi.mocked(companiesApi.bindCompanyEmployee).mockRejectedValue(
      new ApiResponseError(status, 'no', code),
    )
    await mount(EMPLOYEES)

    await type(emailField(), 'a@b.test')
    bindButton().form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(fieldError()).toBe(words)
    expect(toastError).not.toHaveBeenCalled()
    expect(emailField().value).toBe('a@b.test')

    await type(emailField(), 'c@d.test')
    expect(fieldError()).toBe('')
  })

  it.each([
    [new ApiResponseError(409, 'open', 'school_not_closed'), 'Это больше не компания'],
    [new Error('down'), 'Не удалось привязать'],
  ])('tells another refusal of a binding aside: %s', async (error, words) => {
    vi.mocked(companiesApi.bindCompanyEmployee).mockRejectedValue(error)
    await mount(EMPLOYEES)

    await type(emailField(), 'a@b.test')
    bindButton().form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()

    expect(toastError).toHaveBeenCalledWith(words)
    expect(emailField().value).toBe('a@b.test')
  })

  it('sends one binding for two presses', async () => {
    await mount(EMPLOYEES)
    await type(emailField(), 'a@b.test')
    const form = bindButton().form

    for (let n = 0; n < 2; n++) {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    }
    await flush()

    expect(companiesApi.bindCompanyEmployee).toHaveBeenCalledTimes(1)
  })

  it('excludes after a confirmation that says what it undoes, and steps back', async () => {
    await mount(`${EMPLOYEES}&page=2`)

    button(employees(), 'Исключить').click()
    await flush()
    button(dialog(), 'Отмена').click()
    await vi.advanceTimersByTimeAsync(500)
    await flush()
    expect(dialog()).toBeNull()
    expect(companiesApi.excludeCompanyEmployee).not.toHaveBeenCalled()

    button(employees(), 'Исключить').click()
    await flush()
    expect(text(dialog())).toContain('Исключить «Employee 21» из компании?')
    expect(text(dialog())).toContain('Все будущие записи в компании, включая мероприятия')
    expect(text(dialog())).toContain('оплаченное самим человеком вернётся')
    button(dialog(), 'Исключить').click()
    await flush()

    expect(vi.mocked(companiesApi.excludeCompanyEmployee).mock.calls).toEqual([['c1', 'e21']])
    expect(toastSuccess).toHaveBeenCalledWith('Сотрудник исключён')
    expect(router.currentRoute.value.query).toEqual({ tab: 'employees' })
    expect(rowTexts('company-employees')).toHaveLength(20)
  })

  it('promises no refund on an instance without payments', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    await mount(EMPLOYEES)

    button(employees(), 'Исключить').click()
    await flush()

    expect(text(dialog())).toContain(
      'Все будущие записи в компании, включая мероприятия, отменятся. Вернуть',
    )
    expect(text(dialog())).not.toContain('вернётся')
  })

  it.each(['binding', 'exclusion'])(
    'reads the card again when a %s finds the school open',
    async (write) => {
      const refuse = async (): Promise<never> => {
        card = company({ kind: 'school' })
        throw new ApiResponseError(409, 'open', 'school_not_closed')
      }
      vi.mocked(companiesApi.bindCompanyEmployee).mockImplementation(refuse)
      vi.mocked(companiesApi.excludeCompanyEmployee).mockImplementation(refuse)
      await mount(EMPLOYEES)

      if (write === 'binding') {
        await type(emailField(), 'a@b.test')
        bindButton().form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      } else {
        button(employees(), 'Исключить').click()
        await flush()
        button(dialog(), 'Исключить').click()
      }
      await flush()
      await vi.advanceTimersByTimeAsync(500)
      await flush()

      expect(toastError).toHaveBeenCalledWith('Это больше не компания')
      expect(employees()).toBeNull()
      expect(badges()).toContain('школа')
      expect(dialog()).toBeNull()
    },
  )

  it('shows the people without the sessions left when the limit cannot be read', async () => {
    limit = { count: 3, period: 'month' }
    vi.mocked(companiesApi.getCompanyLimitUsage).mockRejectedValue(new Error('down'))
    await mount(EMPLOYEES)

    expect(rowTexts('company-employees')).toHaveLength(20)
    expect(columns()).not.toContain('Осталось сессий')
    expect(employees()?.querySelector('[data-testid="company-employees-limit"]')).toBeNull()
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Ошибка загрузки')
  })

  it('keeps the sessions left when their background refetch fails, and tells it', async () => {
    limit = { count: 3, period: 'month' }
    await mount(EMPLOYEES)
    vi.mocked(companiesApi.getCompanyLimitUsage).mockRejectedValue(new Error('down'))

    await refetch()

    expect(columns()).toContain('Осталось сессий')
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it.each([
    [404, 'employee_not_found', 'Такого сотрудника в компании нет'],
    [409, 'cannot_block_curator', 'Куратора компании нельзя исключить'],
  ])('reads the list again after %i %s', async (status, code, words) => {
    vi.mocked(companiesApi.excludeCompanyEmployee).mockRejectedValue(
      new ApiResponseError(status, 'no', code),
    )
    await mount(EMPLOYEES)
    const before = askedPeople().length

    button(employees(), 'Исключить').click()
    await flush()
    button(dialog(), 'Исключить').click()
    await flush()
    await vi.advanceTimersByTimeAsync(500)
    await flush()

    expect(toastError).toHaveBeenCalledWith(words)
    expect(askedPeople().length).toBe(before + 1)
    expect(dialog()).toBeNull()
  })

  it('sends one exclusion for two presses, and tells a failed one', async () => {
    let fail = (): void => {}
    vi.mocked(companiesApi.excludeCompanyEmployee).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down')))),
    )
    await mount(EMPLOYEES)
    button(employees(), 'Исключить').click()
    await flush()

    const confirm = button(dialog(), 'Исключить')
    confirm.click()
    confirm.click()
    await flush()
    fail()
    await flush()

    expect(companiesApi.excludeCompanyEmployee).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Не удалось исключить')
  })

  it('keeps the people when a background refetch fails, and tells it once', async () => {
    await mount(EMPLOYEES)
    vi.mocked(companiesApi.getCompanyEmployees).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(companiesApi.getCompanyEmployees).toHaveBeenCalledTimes(3)
    expect(rowTexts('company-employees')).toHaveLength(20)
    expect(text(employees())).not.toContain('Повторить')
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('a failed list offers a retry', async () => {
    vi.mocked(companiesApi.getCompanyEmployees).mockRejectedValueOnce(new Error('down'))
    await mount(EMPLOYEES)

    button(employees(), 'Повторить').click()
    await flush()

    expect(rowTexts('company-employees')).toHaveLength(20)
  })
})

describe("the admins' note about an employee", () => {
  const RELATIVE = 'Близкий — Иван Петров'
  const noteField = (): HTMLTextAreaElement => {
    const found = dialog()?.querySelector('textarea')
    if (!found) throw new Error('no note field')
    return found
  }
  const save = () => button(dialog(), 'Сохранить')
  /** The dialog's leaving animation is over. */
  async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(500)
    await flush()
  }
  async function write(value: string): Promise<void> {
    noteField().value = value
    noteField().dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }
  async function openFirst(): Promise<void> {
    button(employees(), `${NOTE}.edit`).click()
    await flush()
  }

  beforeEach(() => {
    people = [person(1), person(2, { note: RELATIVE })]
    vi.mocked(companiesApi.setCompanyEmployeeNote)
      .mockReset()
      .mockImplementation(async (_id, userId, note) => {
        people = people.map((p) => (p.user_id === userId ? { ...p, note } : p))
        return structuredClone(people.find((p) => p.user_id === userId) as CompanyEmployee)
      })
  })

  it('is in the list, a dash without one, and opens whole', async () => {
    await mount(EMPLOYEES)

    expect(cells(0)[1]).toBe(`—${NOTE}.edit`)
    expect(cells(1)[1]).toBe(`${RELATIVE}${NOTE}.edit`)

    button(employees(), RELATIVE).click()
    await flush()
    expect(text(dialog())).toContain('Employee 2')
    expect(noteField().value).toBe(RELATIVE)
    expect(noteField().maxLength).toBe(companiesApi.EMPLOYEE_NOTE_MAX_LENGTH)
  })

  it('is written, trimmed, and shown even when the list cannot be read again', async () => {
    await mount(EMPLOYEES)
    await openFirst()
    expect(save().disabled).toBe(true)
    await write(`  ${RELATIVE} `)
    vi.mocked(companiesApi.getCompanyEmployees).mockRejectedValue(new Error('down'))

    save().click()
    await flush()
    await settle()

    expect(vi.mocked(companiesApi.setCompanyEmployeeNote).mock.calls).toEqual([
      ['c1', 'e1', RELATIVE],
    ])
    expect(cells(0)[1]).toBe(`${RELATIVE}${NOTE}.edit`)
    expect(toastSuccess).toHaveBeenCalledWith(`${NOTE}.saved`)
    expect(dialog()).toBeNull()
  })

  it('is written about an excluded person too', async () => {
    people = [person(1, { status: 'excluded', excluded_at: '2026-11-10T10:00:00Z' })]
    await mount(EMPLOYEES)
    await openFirst()
    await write(RELATIVE)
    save().click()
    await flush()

    expect(cells(0)[1]).toBe(`${RELATIVE}${NOTE}.edit`)
  })

  it('is erased after a confirmation; there is nothing to erase without one', async () => {
    await mount(EMPLOYEES)
    await openFirst()
    expect(text(dialog())).not.toContain(`${NOTE}.erase`)
    button(dialog(), 'Отмена').click()
    await settle()

    button(employees(), RELATIVE).click()
    await flush()
    button(dialog(), `${NOTE}.erase`).click()
    await flush()
    expect(text(dialog())).toContain(`${NOTE}.eraseConfirm`)
    expect(companiesApi.setCompanyEmployeeNote).not.toHaveBeenCalled()
    button(dialog(), `${NOTE}.erase`).click()
    await flush()
    await settle()

    expect(vi.mocked(companiesApi.setCompanyEmployeeNote).mock.calls).toEqual([['c1', 'e2', null]])
    expect(cells(1)[1]).toBe(`—${NOTE}.edit`)
    expect(toastSuccess).toHaveBeenCalledWith(`${NOTE}.erased`)
    expect(dialog()).toBeNull()
  })

  it('is erased by an emptied field as well', async () => {
    await mount(EMPLOYEES)
    button(employees(), RELATIVE).click()
    await flush()
    await write('  ')
    save().click()
    await flush()

    expect(vi.mocked(companiesApi.setCompanyEmployeeNote).mock.calls).toEqual([['c1', 'e2', null]])
  })

  it('keeps what is typed over a background refetch, and asks before leaving it', async () => {
    await mount(EMPLOYEES)
    await openFirst()
    await write('Draft')

    await refetch()
    expect(noteField().value).toBe('Draft')

    button(dialog(), 'Отмена').click()
    await flush()
    expect(text(dialog())).toContain('Сбросить изменения?')
    expect(companiesApi.setCompanyEmployeeNote).not.toHaveBeenCalled()
  })

  it('sends one note for two presses, and a failed one keeps the words', async () => {
    let fail = (): void => {}
    vi.mocked(companiesApi.setCompanyEmployeeNote).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down')))),
    )
    await mount(EMPLOYEES)
    await openFirst()
    await write(RELATIVE)

    const form = noteField().form
    for (let n = 0; n < 2; n++) {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flush()
    }
    button(dialog(), 'Отмена').click()
    await settle()
    expect(noteField().value).toBe(RELATIVE)
    fail()
    await flush()

    expect(companiesApi.setCompanyEmployeeNote).toHaveBeenCalledTimes(1)
    expect(toastError.mock.calls).toEqual([[`${NOTE}.failed`]])
    expect(noteField().value).toBe(RELATIVE)
  })

  it('reads the list again when the person is no employee any more', async () => {
    vi.mocked(companiesApi.setCompanyEmployeeNote).mockRejectedValue(
      new ApiResponseError(404, 'no', 'employee_not_found'),
    )
    await mount(EMPLOYEES)
    const before = askedPeople().length
    await openFirst()
    await write(RELATIVE)
    save().click()
    await flush()
    await settle()

    expect(toastError).toHaveBeenCalledWith('Такого сотрудника в компании нет')
    expect(askedPeople().length).toBe(before + 1)
    expect(dialog()).toBeNull()
  })

  it('reads the card again when the school is open', async () => {
    vi.mocked(companiesApi.setCompanyEmployeeNote).mockImplementation(async () => {
      card = company({ kind: 'school' })
      throw new ApiResponseError(409, 'open', 'school_not_closed')
    })
    await mount(EMPLOYEES)
    await openFirst()
    await write(RELATIVE)
    save().click()
    await flush()
    await settle()

    expect(toastError).toHaveBeenCalledWith('Это больше не компания')
    expect(employees()).toBeNull()
  })
})

const limitCard = () => section('company-limit')
const limitNow = () => text(limitCard()?.querySelector('[data-testid="company-limit-current"]'))
const limitField = (): HTMLInputElement => {
  const found = limitCard()?.querySelector('input')
  if (!found) throw new Error('no limit field')
  return found
}
const saveLimit = () => {
  const found = limitCard()?.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (!found) throw new Error('no save button')
  return found
}
async function submitLimit(): Promise<void> {
  limitCard()
    ?.querySelector('form')
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}

describe('CompanyLimitCard', () => {
  it('sets a limit and writes it at once', async () => {
    await mount()
    expect(limitNow()).toBe('Без лимита: компания оплачивает все сессии сотрудников')
    expect(saveLimit().disabled).toBe(true)

    await type(limitField(), '3')
    await select(limitCard()?.querySelector('select'), 'year')
    await submitLimit()

    expect(vi.mocked(companiesApi.setCompanySessionLimit).mock.calls).toEqual([
      ['c1', { session_limit: 3, period: 'year' }],
    ])
    expect(toastSuccess).toHaveBeenCalledWith('Лимит сохранён')
    expect(limitNow()).toBe('3 сессии на сотрудника в год · 1–30 ноября')
    expect(saveLimit().disabled).toBe(true)
  })

  it('takes the limit off with an empty number', async () => {
    limit = { count: 5, period: 'half_year' }
    await mount()
    expect(limitNow()).toContain('5 сессий на сотрудника в полгода')
    expect(limitField().value).toBe('5')

    await type(limitField(), '')
    expect(text(saveLimit())).toBe('Убрать лимит')
    await submitLimit()

    expect(vi.mocked(companiesApi.setCompanySessionLimit).mock.calls).toEqual([
      ['c1', { session_limit: null, period: null }],
    ])
    expect(limitNow()).toContain('Без лимита')
  })

  it('says that zero leaves the events alone', async () => {
    limit = { count: 0, period: 'month' }
    await mount()

    expect(limitNow()).toContain('компания оплачивает только мероприятия')
  })

  it('takes the largest number the API takes', async () => {
    await mount()

    await type(limitField(), '1000')
    await submitLimit()

    expect(vi.mocked(companiesApi.setCompanySessionLimit).mock.calls).toEqual([
      ['c1', { session_limit: 1000, period: 'month' }],
    ])
  })

  it('reads the card again when a save finds the school open', async () => {
    vi.mocked(companiesApi.setCompanySessionLimit).mockImplementation(async () => {
      card = company({ kind: 'school' })
      throw new ApiResponseError(409, 'open', 'school_not_closed')
    })
    await mount()

    await type(limitField(), '3')
    await submitLimit()

    expect(toastError).toHaveBeenCalledWith('Это больше не компания')
    expect(limitCard()).toBeNull()
    expect(badges()).toContain('школа')
  })

  it('sends nothing for a number over the bound and says so at the field', async () => {
    await mount()

    await type(limitField(), '1001')
    await submitLimit()

    expect(companiesApi.setCompanySessionLimit).not.toHaveBeenCalled()
    expect(text(limitCard()?.querySelector('.v-field-error--open'))).toBe(
      'Целое число от 0 до 1000',
    )
  })

  // FE-550: only digits get into the field.
  it.each(['-1', '2.5', '1e3', 'ten'])('keeps %s out of the number', async (typed) => {
    await mount()

    await type(limitField(), typed)
    await submitLimit()

    expect(limitField().value).toBe('')
    expect(companiesApi.setCompanySessionLimit).not.toHaveBeenCalled()
  })

  it('goes on following the server after a refused key (FE-550)', async () => {
    limit = { count: 2, period: 'month' }
    await mount()

    await type(limitField(), '2-')
    limit = { count: 5, period: 'month' }
    await refetch()

    expect(limitField().value).toBe('5')
  })

  it('keeps what is typed over a background refetch', async () => {
    await mount()
    await type(limitField(), '7')

    limit = { count: 2, period: 'month' }
    await refetch()

    expect(limitNow()).toContain('2 сессии')
    expect(limitField().value).toBe('7')
  })

  it('sends one limit for two presses, and tells a failed one', async () => {
    let fail = (): void => {}
    vi.mocked(companiesApi.setCompanySessionLimit).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = () => reject(new Error('down')))),
    )
    await mount()
    await type(limitField(), '3')

    await submitLimit()
    await submitLimit()
    fail()
    await flush()

    expect(companiesApi.setCompanySessionLimit).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Не удалось сохранить лимит')
    expect(limitField().value).toBe('3')
  })

  it('fails and is retried on its own', async () => {
    vi.mocked(companiesApi.getCompanySessionLimit).mockRejectedValueOnce(new Error('down'))
    await mount()

    button(limitCard(), 'Повторить').click()
    await flush()

    expect(limitNow()).toContain('Без лимита')
  })
})

describe('the invite link on the card', () => {
  const inviteCard = () => section('company-invite')

  it('is the link of this company, under its name, and says when it lets nobody in', async () => {
    card = company({ is_active: false })
    await mount()

    expect(vi.mocked(companiesApi.getCompanyInvite).mock.calls).toEqual([['c1']])
    expect(section('company-invite-frozen')).not.toBeNull()

    button(inviteCard(), 'console.companies.invite.download').click()
    await flush()
    expect(picture.save).toHaveBeenCalledWith(expect.any(Blob), 'QR Company one.png')
  })

  it('reads the card again when a change finds the school open', async () => {
    vi.mocked(companiesApi.changeCompanyInvite).mockImplementation(async () => {
      card = company({ kind: 'school' })
      throw new ApiResponseError(409, 'open', 'school_not_closed')
    })
    await mount()

    button(inviteCard(), 'console.companies.invite.change').click()
    await flush()
    button(dialog(), 'console.companies.invite.change').click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Это больше не компания')
    expect(inviteCard()).toBeNull()
    expect(badges()).toContain('школа')
  })
})

describe('CompanyMoney', () => {
  it.each([
    [1440, true, '1–15 ноября12 сессий × 1 500 zł18 000 złК выставлению'],
    [1280, false, '1–15 ноябряК выставлению12 сессий × 1 500 zł18 000 zł'],
  ])('a %i px window puts the invoice status in its place', async (width, column, row) => {
    media.max = width
    await mount()

    expect(text(section('company-invoices')).includes('Статус')).toBe(column)
    expect(rowTexts('company-invoices')[0]).toBe(row)
  })

  it('lists what each invoice is made of, and leads to Finance', async () => {
    await mount()

    expect(rowTexts('company-invoices')).toEqual([
      '1–15 ноября12 сессий × 1 500 zł18 000 złК выставлению',
      '16–31 октября2 мероприятия на 900 zł900 złВыставлен',
      '1–15 октябряНе у всех сессий и мероприятий задана ценане заданаПериод идёт',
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
        // The answer's `today`, not the day of the faked clock (FE-438).
        { amount_cents: 160000, effective_from: '2026-12-14' },
      ],
    ])
  })

  it('shows the saved price when reading it back fails', async () => {
    vi.mocked(pricesApi.setPrice).mockResolvedValue({
      currency: 'PLN',
      today: '2026-12-14',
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
    expect(rowTexts('company-invoices')).toHaveLength(3)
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

  it(`offers the changes of the requisites, the limit and the price: ${may}`, async () => {
    await open()

    expect(badges().includes('Только просмотр')).toBe(!may)
    expect(text(section('company-requisites')).includes('Изменить')).toBe(may)
    expect(section('company-retype') !== null).toBe(may)
    expect(section('company-limit')).not.toBeNull()
    expect(section('company-limit')?.querySelector('form') !== null).toBe(may)
    // Reading the link may make one, so a role that only views is not given it.
    expect(section('company-invite') !== null).toBe(may)
    expect(vi.mocked(companiesApi.getCompanyInvite).mock.calls.length > 0).toBe(may)
    expect(section('company-price')).not.toBeNull()
    expect(section('company-price')?.querySelector('form') !== null).toBe(may)
  })

  it(`offers the changes of the people: ${may}`, async () => {
    await open(EMPLOYEES)

    expect(rowTexts('company-employees')).toHaveLength(20)
    expect(section('company-employees')?.querySelector('form') !== null).toBe(may)
    expect(text(section('company-employees')).includes('Исключить')).toBe(may)
  })

  it(`opens a note, with a field to change it: ${may}`, async () => {
    people = [person(1, { note: 'Close one' })]
    await open(EMPLOYEES)
    expect(text(section('company-employees')).includes(`${NOTE}.edit`)).toBe(may)

    button(employees(), 'Close one').click()
    await flush()

    expect(dialog()?.querySelector('textarea') !== null).toBe(may)
    expect(text(dialog()).includes('Close one')).toBe(!may)
    expect(text(dialog()).includes('Сохранить')).toBe(may)
  })
})

describe('a company card in a normal build', () => {
  // Until BE-365 a normal build had no requisites: no facts, no edit button,
  // and this test said so, rightly. The API keeps them now, in every build.
  it('has everything the API has, the requisites and their edit button too', async () => {
    card = company({ contact_email: null, contract_number: null, contract_date: null })
    await mount()

    expect(badges()).toEqual(['компания · B2B', 'Активна'])
    expect(tabs()).toEqual(['Обзор', 'Сотрудники · 21'])
    expect(facts()).toEqual([
      ['Тип', 'компания · B2B'],
      ['Куратор', 'Curator One'],
      ['Telegram', '@curator_one'],
      ['Контактная почта', '—'],
      ['Договор', '—'],
      ['Сотрудники', '21'],
      ['Мастеров', '4'],
    ])
    expect(section('company-limit')).not.toBeNull()
    expect(section('company-price')).not.toBeNull()
    expect(section('company-invoices')).not.toBeNull()
    expect(text(section('company-requisites'))).toContain('Изменить')
  })

  it('leads to the card of the curator, where the verification is', async () => {
    await mount()

    const link = section('company-requisites')?.querySelector('a')
    expect(text(link)).toBe('Карточка куратора')
    expect(link?.getAttribute('href')).toBe('/admin/masters/u1')
  })

  it('tells how many bookings stay outside a school made a company', async () => {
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
