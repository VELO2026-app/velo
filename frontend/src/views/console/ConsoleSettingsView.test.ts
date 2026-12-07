// =============================================================================
// VELO Frontend -- ConsoleSettingsView screen tests (FE-270)
// =============================================================================
//
// The screen over the real demo layer (a demo build: __FINANCE_DEMO__ true),
// with a real router (memory history: the tab and the filters live in the URL),
// Pinia and Colada. The clock is fixed on 24 Nov 2026, noon: the demo spreads
// its journal over the month from it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleSettingsView from '@/views/console/ConsoleSettingsView.vue'
import * as accessApi from '@/api/adminAccess'
import { __resetAdminDemoForTest } from '@/components/console/settings/adminAccessDemo'
import { CONSOLE_MODULES } from '@/utils/console/modules'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function mount(url = '/admin/settings'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [...CONSOLE_MODULES.map((m) => m.key), 'no-access'].map((key) => ({
      path: `/admin/${key}`,
      name: `console-${key}`,
      component: { render: () => null },
    })),
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleSettingsView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}
function rows(): string[] {
  return Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(text)
}
function headers(): string[] {
  return Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map(text)
}
function select(label: string): HTMLSelectElement | null {
  return host?.querySelector<HTMLSelectElement>(`select[aria-label="${CSS.escape(label)}"]`) ?? null
}
function need(label: string): HTMLSelectElement {
  const found = select(label)
  if (!found) throw new Error(`no select ${label}`)
  return found
}
function choose(label: string, value: string): void {
  const el = need(label)
  el.value = value
  el.dispatchEvent(new Event('change'))
}
function button(label: string, root: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) => text(b) === label)
}
function tab(label: string): HTMLElement {
  const found = Array.from(host?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []).find((el) =>
    text(el).startsWith(label),
  )
  if (!found) throw new Error(`no tab ${label}`)
  return found
}
const cell = (role: string, module: string): string => `Роль «${role}», модуль «${module}»`

describe('ConsoleSettingsView', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    vi.stubGlobal('__FINANCE_DEMO__', true)
    sessionStorage.clear()
    __resetAdminDemoForTest()
    toast.error.mockClear()
    toast.success.mockClear()
  })

  afterEach(() => {
    app?.unmount()
    app = null
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows every module against every role and keeps the owner column fixed', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(CONSOLE_MODULES.length))

    expect(headers()).toEqual([
      'Модуль',
      'Владелец',
      'Администратор',
      'Модератор',
      'Поддержка',
      'Финансист',
    ])
    expect(select(cell('Владелец', 'Рассылки'))).toBeNull()
    expect(need(cell('Администратор', 'Мастера')).value).toBe('manage')
    expect(need(cell('Администратор', 'Финансы')).value).toBe('none')
  })

  it('saves a changed level and writes it into the journal', async () => {
    const real = accessApi.setAdminRoleAccess
    let release = (): void => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(accessApi, 'setAdminRoleAccess').mockImplementation(async (...args) => {
      await held
      return real(...args)
    })
    await mount()
    await vi.waitFor(() => expect(select(cell('Поддержка', 'Рассылки'))).not.toBeNull())

    choose(cell('Поддержка', 'Рассылки'), 'view')
    await vi.waitFor(() => expect(need(cell('Поддержка', 'Рассылки')).disabled).toBe(true))
    // The choice stays on screen while it is saved.
    expect(need(cell('Поддержка', 'Рассылки')).value).toBe('view')
    release()
    await vi.waitFor(() => expect(need(cell('Поддержка', 'Рассылки')).disabled).toBe(false))
    expect(need(cell('Поддержка', 'Рассылки')).value).toBe('view')

    tab('Журнал действий').click()
    await vi.waitFor(() => expect(rows()[0]).toContain('Изменены права роли: Поддержка · Рассылки'))
  })

  it('adds a role as a new column; an empty or a taken name is said at the field', async () => {
    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    const submit = (value: string): void => {
      const input = document.body.querySelector<HTMLInputElement>('form input')
      if (!input) throw new Error('no name field')
      input.value = value
      input.dispatchEvent(new Event('input'))
      void Promise.resolve().then(() => button('Добавить')?.click())
    }

    button('Новая роль')?.click()
    await vi.waitFor(() => expect(button('Добавить')).toBeDefined())
    submit('  ')
    await vi.waitFor(() => expect(text(document.body)).toContain('Введите название'))
    const create = vi.spyOn(accessApi, 'createAdminRole')
    submit('модератор')
    await vi.waitFor(() => expect(text(document.body)).toContain('Роль с таким названием уже есть'))
    expect(create).not.toHaveBeenCalled()

    submit('Аудитор')
    await vi.waitFor(() => expect(headers()).toContain('Аудитор'))
    expect(need(cell('Аудитор', 'Дашборд')).value).toBe('none')
  })

  it('goes where the previewed role may go', async () => {
    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    await vi.waitFor(() => expect(need('Посмотреть как').value).toBe('demo-role-owner'))

    choose('Посмотреть как', 'demo-role-moderator')

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-dashboard'))
    expect((await accessApi.getMyAdminAccess()).role.id).toBe('demo-role-moderator')
  })

  it('gives a team member another role; the owner keeps the owner role', async () => {
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))

    expect(text(tab('Команда'))).toBe('Команда · 5')
    expect(select('Роль участника Alina Vyshnia')).toBeNull()
    await vi.waitFor(() =>
      expect(need('Роль участника Marko Dubenko').value).toBe('demo-role-admin'),
    )

    choose('Роль участника Marko Dubenko', 'demo-role-support')
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Роль изменена'))
    expect(need('Роль участника Marko Dubenko').value).toBe('demo-role-support')
  })

  it('shows a view-only role the screens without the controls', async () => {
    const role = await accessApi.createAdminRole('Аудитор')
    await accessApi.setAdminRoleAccess(role.id, 'settings', 'view')
    await accessApi.previewAdminRole(role.id)

    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    expect(button('Новая роль')).toBeUndefined()
    expect(select(cell('Администратор', 'Мастера'))).toBeNull()

    tab('Команда').click()
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    expect(select('Роль участника Marko Dubenko')).toBeNull()
  })

  it('keeps the journal filters in the URL; each of them goes back to page 1', async () => {
    await mount('/admin/settings?tab=journal&page=2')
    const summary = (): string => text(host?.querySelector('[data-testid="console-pager-summary"]'))
    await vi.waitFor(() => expect(summary()).toContain('21'))
    expect(rows()).toHaveLength(6)

    choose('Модуль', 'finance')
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toEqual({ tab: 'journal', module: 'finance' }),
    )
    await vi.waitFor(() => expect(rows().every((r) => r.includes('Финансы'))).toBe(true))
    expect(rows().length).toBeGreaterThan(0)

    const search = host?.querySelector<HTMLInputElement>('input[type="search"]')
    if (!search) throw new Error('no search')
    search.value = 'W-107'
    search.dispatchEvent(new Event('input'))
    await vi.waitFor(() => expect(router.currentRoute.value.query.q).toBe('W-107'), 2000)
    await vi.waitFor(() => expect(rows().every((r) => r.includes('W-107'))).toBe(true))
    expect(rows().length).toBeGreaterThan(0)

    await router.replace({ query: { tab: 'journal', page: '2' } })
    await vi.waitFor(() => expect(summary()).toContain('21'))
    host?.querySelector<HTMLButtonElement>('[data-testid="stepper-prev"]')?.click()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toEqual({ tab: 'journal', month: '2026-10' }),
    )
    await vi.waitFor(() => expect(rows()).toHaveLength(8))
  })

  it('keeps the matrix over a failed refetch on return and says so once', async () => {
    const roles = vi.spyOn(accessApi, 'getAdminRoles')
    await mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(CONSOLE_MODULES.length))

    roles.mockImplementation(() => Promise.reject(new Error('boom')))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(roles).toHaveBeenCalledTimes(3))

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(CONSOLE_MODULES.length)
  })
  // A held answer: the demo replies at once, so a test that looks at the
  // screen mid-request has to hold the call itself.
  function held(): { promise: Promise<void>; release: () => void; fail: () => void } {
    let release = (): void => {}
    let fail = (): void => {}
    const promise = new Promise<void>((resolve, reject) => {
      release = resolve
      fail = () => reject(new Error('refused'))
    })
    return { promise, release, fail }
  }
  /** Everything already started has run: for asserting that nothing followed. */
  async function settled(): Promise<void> {
    await vi.dynamicImportSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
  const nameField = (): HTMLInputElement | null =>
    document.body.querySelector<HTMLInputElement>('form input')
  function typeName(value: string): void {
    const input = nameField()
    if (!input) throw new Error('no name field')
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  function submitForm(): void {
    document.body.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
  }

  it.each([
    ['/admin/settings', 'getAdminRoles', 'Не удалось загрузить роли', CONSOLE_MODULES.length],
    ['/admin/settings?tab=team', 'getAdminTeam', 'Не удалось загрузить команду', 5],
    ['/admin/settings?tab=journal', 'getAdminAudit', 'Не удалось загрузить журнал', 20],
  ] as const)('says a failed first load on the card, not by a toast: %s', async (...args) => {
    const [url, method, title, count] = args
    const spy = vi.spyOn(accessApi, method).mockRejectedValueOnce(new Error('boom'))

    await mount(url)
    await vi.waitFor(() => expect(text(host)).toContain(title))
    expect(toast.error).not.toHaveBeenCalled()

    button('Повторить', host ?? undefined)?.click()
    await vi.waitFor(() => expect(rows()).toHaveLength(count))
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('holds the whole matrix during a save; a refusal puts the level back', async () => {
    const answer = held()
    vi.spyOn(accessApi, 'setAdminRoleAccess').mockImplementation(async () => {
      await answer.promise
      throw new Error('unreachable')
    })
    await mount()
    await vi.waitFor(() => expect(select(cell('Поддержка', 'Рассылки'))).not.toBeNull())

    choose(cell('Поддержка', 'Рассылки'), 'manage')
    await vi.waitFor(() => expect(need(cell('Модератор', 'Каталог')).disabled).toBe(true))
    answer.fail()

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(need(cell('Модератор', 'Каталог')).disabled).toBe(false))
    expect(need(cell('Поддержка', 'Рассылки')).value).toBe('none')
  })

  it('shows a username only where there is one', async () => {
    const team = await accessApi.getAdminTeam()
    vi.spyOn(accessApi, 'getAdminTeam').mockResolvedValue(
      team.map((member, i) => (i === 0 ? { ...member, username: 'abc' } : member)),
    )

    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))

    expect(rows()[0]).toContain('@abc')
    expect(rows().slice(1).join(' ')).not.toContain('@')
  })

  it('puts a member back on a refused role change', async () => {
    const answer = held()
    vi.spyOn(accessApi, 'setAdminMemberRole').mockImplementation(async () => {
      await answer.promise
      throw new Error('unreachable')
    })
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(select('Роль участника Marko Dubenko')?.value).toBeTruthy())

    choose('Роль участника Marko Dubenko', 'demo-role-support')
    // The choice stays on screen while it is saved.
    await vi.waitFor(() => expect(need('Роль участника Marko Dubenko').disabled).toBe(true))
    expect(need('Роль участника Marko Dubenko').value).toBe('demo-role-support')
    answer.fail()

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(need('Роль участника Marko Dubenko').value).toBe('demo-role-admin'),
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('stays on the screen after a switch to the owner or a refused switch', async () => {
    const role = await accessApi.createAdminRole('Аудитор')
    await accessApi.setAdminRoleAccess(role.id, 'settings', 'view')
    await accessApi.previewAdminRole(role.id)
    await mount()
    await vi.waitFor(() => expect(select('Посмотреть как')?.value).toBe(role.id))

    choose('Посмотреть как', 'demo-role-owner')
    await vi.waitFor(() => expect(button('Новая роль')).toBeDefined())
    expect(router.currentRoute.value.name).toBe('console-settings')

    vi.spyOn(accessApi, 'previewAdminRole').mockRejectedValueOnce(new Error('refused'))
    choose('Посмотреть как', 'demo-role-support')
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await settled()
    expect(router.currentRoute.value.name).toBe('console-settings')
  })

  it('sends a role that may open nothing to "no access"', async () => {
    const role = await accessApi.createAdminRole('Гость')
    await mount()
    await vi.waitFor(() => expect(headers()).toContain('Гость'))

    choose('Посмотреть как', role.id)

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-no-access'))
  })

  it('starts every opening of the role form clean and forgets the error on typing', async () => {
    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    button('Новая роль')?.click()
    await vi.waitFor(() => expect(nameField()).not.toBeNull())

    submitForm()
    await vi.waitFor(() => expect(text(document.body)).toContain('Введите название'))
    typeName('А')
    // The kit keeps the words of a closing error row in the DOM: ask the field.
    await vi.waitFor(() => expect(nameField()?.getAttribute('aria-invalid')).toBeNull())

    typeName('Аудитор')
    submitForm()
    await vi.waitFor(() => expect(headers()).toContain('Аудитор'))
    await vi.waitFor(() => expect(nameField()).toBeNull())

    button('Новая роль')?.click()
    await vi.waitFor(() => expect(nameField()?.value).toBe(''))
  })

  it('sends one request, keeps the form while it runs and after a refusal', async () => {
    const answer = held()
    const create = vi.spyOn(accessApi, 'createAdminRole').mockImplementation(async () => {
      await answer.promise
      throw new Error('unreachable')
    })
    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    button('Новая роль')?.click()
    await vi.waitFor(() => expect(nameField()).not.toBeNull())

    typeName('Аудитор')
    submitForm()
    submitForm()
    button('Отмена')?.click()
    await settled()
    expect(create).toHaveBeenCalledTimes(1)
    expect(nameField()?.value).toBe('Аудитор')

    answer.fail()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(nameField()?.value).toBe('Аудитор')
  })

  it('follows the URL in the search field and keeps the page of a link', async () => {
    // The search debounce runs on this test's own clock.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    await mount('/admin/settings?tab=journal')
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    const search = (): string =>
      host?.querySelector<HTMLInputElement>('input[type="search"]')?.value ?? ''

    await router.replace({ query: { tab: 'journal', q: 'W-1', page: '2' } })
    await vi.waitFor(() => expect(search()).toBe('W-1'))
    // Past the search debounce: the same needle is no new search.
    await vi.advanceTimersByTimeAsync(1000)

    expect(router.currentRoute.value.query.page).toBe('2')
  })

  it('drops the journal filters on another tab', async () => {
    await mount('/admin/settings?tab=journal&module=finance&month=2026-10&q=W')
    await vi.waitFor(() => expect(host?.querySelector('[role="tab"]')).not.toBeNull())

    tab('Команда').click()

    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ tab: 'team' }))
  })
})
