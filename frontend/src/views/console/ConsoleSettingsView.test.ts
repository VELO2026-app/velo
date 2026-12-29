// =============================================================================
// VELO Frontend -- ConsoleSettingsView screen tests (FE-270, FE-368)
// =============================================================================
//
// The screen over the real demo layer (a demo build: __FINANCE_DEMO__ true),
// with a real router (memory history: the tab and the filters live in the URL),
// Pinia and Colada. The clock is fixed on 24 Nov 2026, noon: the demo spreads
// its journal over the month from it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { SKIN_BRAND } from 'virtual:skin-brand'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleSettingsView from '@/views/console/ConsoleSettingsView.vue'
import * as accessApi from '@/api/adminAccess'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { __resetAdminDemoForTest } from '@/components/console/settings/adminAccessDemo'
import { applyInstanceConfig, OPTION_NAMES } from '@/platform/instance'
import brandKeysFile from '@/locales/brand-keys.json'
import { CONSOLE_MODULES } from '@/utils/console/modules'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
// The values of the instance tab (InstanceValues.test.ts) and its stream
// services (StreamServicesCard.test.ts) never answer here.
vi.mock('@/api/adminSettings', () => ({
  getAdminSettings: () => new Promise(() => {}),
  changeAdminSettings: () => new Promise(() => {}),
  getAdminStreamServices: () => new Promise(() => {}),
}))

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
    applyInstanceConfig(null)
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
    expect(select(cell('Владелец', 'Аналитика'))).toBeNull()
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
    await vi.waitFor(() => expect(select(cell('Поддержка', 'Аналитика'))).not.toBeNull())

    choose(cell('Поддержка', 'Аналитика'), 'view')
    await vi.waitFor(() => expect(need(cell('Поддержка', 'Аналитика')).disabled).toBe(true))
    // The choice stays on screen while it is saved.
    expect(need(cell('Поддержка', 'Аналитика')).value).toBe('view')
    release()
    await vi.waitFor(() => expect(need(cell('Поддержка', 'Аналитика')).disabled).toBe(false))
    expect(need(cell('Поддержка', 'Аналитика')).value).toBe('view')

    tab('Журнал действий').click()
    await vi.waitFor(() =>
      expect(rows()[0]).toContain('Изменены права роли: Поддержка · Аналитика'),
    )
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
    expect(host?.querySelector('button[aria-label$="изменить роль"]')).toBeNull()
    // Nothing inside the matrix takes focus, so the scrolling box does.
    expect(host?.querySelector('.roles__scroll')?.getAttribute('tabindex')).toBe('0')

    tab('Команда').click()
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    expect(select('Роль участника Marko Dubenko')).toBeNull()
    expect(button('Добавить участника')).toBeUndefined()
    expect(button('Убрать', host ?? undefined)).toBeUndefined()
  })

  it('draws no controls while the levels of the role are not known', async () => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockImplementation(() =>
      Promise.reject(new Error('down')),
    )

    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))

    expect(select('Роль участника Marko Dubenko')).toBeNull()
    expect(button('Добавить участника')).toBeUndefined()
    expect(button('Убрать', host ?? undefined)).toBeUndefined()
  })

  it.each<[string, unknown]>([
    ['empty', ''],
    ['missing', undefined],
    ['unknown to this build', 'owner'],
  ])('draws no controls when the settings level is %s', async (_level, settings) => {
    mockRoleLevels({ settings })

    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    await roleLevelsReceived()
    await nextTick()

    expect(select('Роль участника Marko Dubenko')).toBeNull()
    expect(button('Добавить участника')).toBeUndefined()
    expect(button('Убрать', host ?? undefined)).toBeUndefined()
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
    expect(search.getAttribute('enterkeyhint')).toBe('search') // FE-550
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
    await vi.waitFor(() => expect(select(cell('Поддержка', 'Аналитика'))).not.toBeNull())

    choose(cell('Поддержка', 'Аналитика'), 'manage')
    await vi.waitFor(() => expect(need(cell('Модератор', 'Каталог')).disabled).toBe(true))
    answer.fail()

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(need(cell('Модератор', 'Каталог')).disabled).toBe(false))
    expect(need(cell('Поддержка', 'Аналитика')).value).toBe('none')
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

  // -- The instance tab (FE-368) ----------------------------------------------

  const facts = (): Record<string, string> =>
    Object.fromEntries(
      Array.from(host?.querySelectorAll('[data-testid="instance-general"] dl > div') ?? []).map(
        (row) => [text(row.querySelector('dt')), text(row.querySelector('dd'))],
      ),
    )
  const optionRows = (): string[] =>
    Array.from(host?.querySelectorAll('[data-testid="instance-options"] li') ?? []).map(text)

  it('shows what the instance was rolled out with, to read only and not as demo data', async () => {
    applyInstanceConfig({
      telegramBotUrl: 'https://t.me/some_bot',
      defaultLocale: 'uk',
      locales: 'uk,en',
      currency: 'uah',
      options: { payments: 'true', schools: 'false' },
    })

    await mount()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
    expect(host?.querySelector('[data-testid="settings-demo-badge"]')).not.toBeNull()
    tab('Инстанс').click()
    await vi.waitFor(() => expect(facts()['Бот Telegram']).toBe('@some_bot'))

    expect(facts()).toMatchObject({
      // The neutral core build: its own word, and no support address.
      Название: SKIN_BRAND,
      'Почта поддержки': '—',
      'Язык по умолчанию': 'Українська',
      Языки: 'Українська, English',
      'Часовой пояс': '—',
      // BE-295: the currency is the passport's now; it was a dash while the
      // app had no source for it.
      Валюта: 'UAH',
    })
    expect(optionRows()).toHaveLength(OPTION_NAMES.length)
    expect(optionRows()[0]).toMatch(/^Платежи.*Включена$/)
    expect(optionRows()[1]).toMatch(/^Школы.*Выключена$/)
    expect(host?.querySelector('[data-testid="settings-demo-badge"]')).toBeNull()
    const panel = host?.querySelector('[data-testid="instance-options"]')?.parentElement
    expect(panel?.querySelector('button, input, select')).toBeNull()
  })

  // BE-372: an option whose labels a brand writes (owner, 22.12: what
  // differs between instances lives in the brands) declares both its keys in
  // locales/brand-keys.json and has none in velo's catalogs; the list comes
  // from that file, not from a constant of this test.
  const OPTION_KEY = 'console.settings.instance.option'
  const brandKeys: string[] = brandKeysFile.keys
  const brandLabelled = (name: string): boolean =>
    brandKeys.includes(`${OPTION_KEY}.${name}.title`) ||
    brandKeys.includes(`${OPTION_KEY}.${name}.hint`)

  it('FE-393: every option row reads in words, and the login option reads as always on', async () => {
    // Until BE-372 every row read in words from velo's catalog. The labels
    // of an option written by the brands are not there any more: without a
    // brand package -- this test's build -- such a row shows its keys' paths
    // (plan decision 26), and every other row still reads in words.
    applyInstanceConfig({ options: { login: 'true' } })

    await mount('/admin/settings?tab=instance')
    await vi.waitFor(() => expect(optionRows()).toHaveLength(OPTION_NAMES.length))

    // A raw key in a row is a label the catalog lacks (the createTestI18n
    // composer renders a missing key as the key itself).
    OPTION_NAMES.forEach((name, index) => {
      const row = optionRows()[index]
      if (brandLabelled(name)) expect(row).toContain(`${OPTION_KEY}.${name}.title`)
      else expect(row).not.toContain(OPTION_KEY)
    })
    const login = optionRows()[OPTION_NAMES.indexOf('login')]
    expect(login).toMatch(/^Вход в браузере.*всегда включён.*Включена$/)
  })

  it('FE-393: en, ru and uk each label every instance option with a title and a hint', () => {
    // Until BE-372 the catalogs labelled every option. An option written by
    // the brands (brand-keys.json) is labelled there instead and nowhere in
    // velo's catalogs; each such option declares both its keys.
    const catalogs = import.meta.glob<{
      console: {
        settings: { instance: { option: Record<string, { title?: string; hint?: string }> } }
      }
    }>('../../locales/*/admin.json', { eager: true, import: 'default' })
    const locales = Object.keys(catalogs).map((path) => path.split('/').at(-2))
    expect(locales.sort()).toEqual(['en', 'ru', 'uk'])
    const branded = OPTION_NAMES.filter(brandLabelled)
    expect(branded).toContain('stream')
    for (const name of branded) {
      expect(brandKeys).toContain(`${OPTION_KEY}.${name}.title`)
      expect(brandKeys).toContain(`${OPTION_KEY}.${name}.hint`)
    }
    for (const [path, catalog] of Object.entries(catalogs)) {
      const labels = catalog.console.settings.instance.option
      for (const name of OPTION_NAMES) {
        if (branded.includes(name)) {
          expect(labels[name], `${path}: ${name} is the brands'`).toBeUndefined()
          continue
        }
        expect(labels[name]?.title?.trim(), `${path}: ${name}.title`).toBeTruthy()
        expect(labels[name]?.hint?.trim(), `${path}: ${name}.hint`).toBeTruthy()
      }
    }
  })

  it('writes a bot address that is no plain Telegram link as it is', async () => {
    applyInstanceConfig({ telegramBotUrl: 'https://t.me/some_bot/app' })

    await mount('/admin/settings?tab=instance')

    await vi.waitFor(() => expect(facts()['Бот Telegram']).toBe('https://t.me/some_bot/app'))
  })

  // -- Rename and delete a role (FE-368) --------------------------------------

  const editButton = (role: string): HTMLButtonElement | null =>
    host?.querySelector<HTMLButtonElement>(`button[aria-label="${role}: изменить роль"]`) ?? null
  /** The dialog that carries these words (the modals live on the body). */
  const dialog = (words: string): HTMLElement | undefined =>
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find((el) =>
      text(el).includes(words),
    )
  /** Type, then submit once the typing has been taken in, as a person does. */
  async function enter(value: string): Promise<void> {
    typeName(value)
    await nextTick()
    submitForm()
  }
  async function openRole(role: string): Promise<void> {
    await vi.waitFor(() => expect(editButton(role)).not.toBeNull())
    editButton(role)?.click()
    await vi.waitFor(() => expect(nameField()?.value).toBe(role))
  }

  it('renames a role from its column head; an empty or a taken name is said at the field', async () => {
    const rename = vi.spyOn(accessApi, 'renameAdminRole')
    await mount()
    await vi.waitFor(() => expect(headers()).toContain('Модератор'))
    expect(editButton('Владелец')).toBeNull()
    await openRole('Модератор')

    await enter(' ')
    await vi.waitFor(() => expect(text(document.body)).toContain('Введите название'))
    typeName('Ц')
    // The kit keeps the words of a closing error row in the DOM: ask the field.
    await vi.waitFor(() => expect(nameField()?.getAttribute('aria-invalid')).toBeNull())
    await enter('поддержка')
    await vi.waitFor(() => expect(text(document.body)).toContain('Роль с таким названием уже есть'))
    expect(rename).not.toHaveBeenCalled()

    await enter('Цензор')
    await vi.waitFor(() => expect(headers()).toContain('Цензор'))
    expect(headers()).not.toContain('Модератор')
    expect(toast.success).toHaveBeenCalledWith('Роль переименована')
    await vi.waitFor(() => expect(nameField()).toBeNull())
  })

  it('closes an unchanged role without a request; a changed one asks before it goes', async () => {
    const rename = vi.spyOn(accessApi, 'renameAdminRole')
    await mount()
    await openRole('Модератор')

    submitForm()
    await vi.waitFor(() => expect(nameField()).toBeNull())
    expect(rename).not.toHaveBeenCalled()

    await openRole('Модератор')
    typeName('Цензор')
    button('Отмена')?.click()
    await vi.waitFor(() => expect(button('Сбросить')).toBeDefined())
    expect(nameField()).not.toBeNull()
    button('Сбросить')?.click()
    await vi.waitFor(() => expect(nameField()).toBeNull())
    expect(headers()).toContain('Модератор')
  })

  it('deletes a role nobody holds after asking; a held one waits for its members', async () => {
    const role = await accessApi.createAdminRole('Аудитор')
    await mount()
    await openRole('Модератор')
    await vi.waitFor(() => expect(text(document.body)).toContain('Участников с этой ролью: 1'))
    expect(button('Удалить роль')?.disabled).toBe(true)
    button('Отмена')?.click()
    await vi.waitFor(() => expect(nameField()).toBeNull())

    await openRole(role.name)
    await vi.waitFor(() => expect(button('Удалить роль')?.disabled).toBe(false))
    expect(text(document.body)).not.toContain('Участников с этой ролью')
    button('Удалить роль')?.click()
    await vi.waitFor(() => expect(dialog('Удалить роль «Аудитор»?')).toBeDefined())
    expect(headers()).toContain('Аудитор')
    button('Удалить роль', dialog('Удалить роль «Аудитор»?'))?.click()

    await vi.waitFor(() => expect(headers()).not.toContain('Аудитор'))
    expect(toast.success).toHaveBeenCalledWith('Роль удалена')
    await vi.waitFor(() => expect(nameField()).toBeNull())

    // The next form opens without the question of the last one.
    await openRole('Модератор')
    await settled()
    expect(dialog('Удалить роль «')).toBeUndefined()
  })

  it('holds the delete back while it is not known who has the role', async () => {
    await accessApi.createAdminRole('Аудитор')
    vi.spyOn(accessApi, 'getAdminTeam').mockImplementation(() => Promise.reject(new Error('boom')))
    await mount()

    await openRole('Аудитор')
    await settled()

    expect(button('Удалить роль')?.disabled).toBe(true)
  })

  it('keeps the role form while a rename runs, and after a refusal', async () => {
    // A role nobody holds, so its delete is held back by the request alone.
    await accessApi.createAdminRole('Аудитор')
    const answer = held()
    const rename = vi.spyOn(accessApi, 'renameAdminRole').mockImplementation(async () => {
      await answer.promise
      throw new Error('unreachable')
    })
    await mount()
    await openRole('Аудитор')
    await vi.waitFor(() => expect(button('Удалить роль')?.disabled).toBe(false))

    typeName('Цензор')
    submitForm()
    submitForm()
    button('Отмена')?.click()
    await settled()
    expect(rename).toHaveBeenCalledTimes(1)
    expect(nameField()?.value).toBe('Цензор')
    expect(button('Удалить роль')?.disabled).toBe(true)

    answer.fail()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(nameField()?.value).toBe('Цензор')
  })

  it('sends one delete, keeps the form while it runs and says a refusal', async () => {
    await accessApi.createAdminRole('Аудитор')
    const answer = held()
    const drop = vi.spyOn(accessApi, 'deleteAdminRole').mockImplementation(async () => {
      await answer.promise
    })
    await mount()
    await openRole('Аудитор')
    await vi.waitFor(() => expect(button('Удалить роль')?.disabled).toBe(false))
    button('Удалить роль')?.click()
    await vi.waitFor(() => expect(dialog('Удалить роль «Аудитор»?')).toBeDefined())
    const confirm = button('Удалить роль', dialog('Удалить роль «Аудитор»?'))

    confirm?.click()
    confirm?.click()
    button('Отмена')?.click()
    await settled()
    expect(drop).toHaveBeenCalledTimes(1)
    expect(nameField()).not.toBeNull()

    answer.fail()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(dialog('Удалить роль «Аудитор»?')).toBeUndefined())
    expect(nameField()).not.toBeNull()
  })

  // -- Add and remove a member (FE-368) ---------------------------------------

  const pickers = (): HTMLSelectElement[] =>
    Array.from(document.body.querySelectorAll<HTMLSelectElement>('form select'))
  function pick(index: number, value: string): void {
    const el = pickers()[index]
    if (!el) throw new Error(`no select ${index}`)
    el.value = value
    el.dispatchEvent(new Event('change'))
  }
  const searchField = (): HTMLInputElement => {
    const field = document.body.querySelector<HTMLInputElement>('form input[type="search"]')
    if (!field) throw new Error('no search field')
    return field
  }
  function search(value: string): void {
    searchField().value = value
    searchField().dispatchEvent(new Event('input'))
  }
  const offered = (): string[] =>
    Array.from(pickers()[0]?.options ?? [])
      .filter((option) => option.value !== '')
      .map(text)
  async function openEmptyAdd(): Promise<void> {
    await vi.waitFor(() => expect(button('Добавить участника')).toBeDefined())
    button('Добавить участника')?.click()
    await vi.waitFor(() => expect(pickers()).toHaveLength(2))
  }
  /** Open the form and search for everybody outside the team. */
  async function openAdd(): Promise<void> {
    await openEmptyAdd()
    search('@example.com')
    await vi.waitFor(() => expect(pickers()[0]?.textContent).toContain('Bohdan Melnyk'))
  }

  it('searches for a person on a search keyboard (FE-550)', async () => {
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    await openEmptyAdd()

    expect(searchField().getAttribute('enterkeyhint')).toBe('search')
  })

  it('adds a person to the team in a role; both are asked for', async () => {
    const add = vi.spyOn(accessApi, 'addAdminMember')
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    await openAdd()
    expect(pickers()[0]?.textContent).not.toContain('Marko Dubenko')
    expect(pickers()[1]?.textContent).not.toContain('Владелец')

    const invalid = (): boolean[] =>
      pickers().map((el) => el.getAttribute('aria-invalid') === 'true')
    submitForm()
    await vi.waitFor(() => expect(invalid()).toEqual([true, true]))
    expect(add).not.toHaveBeenCalled()
    button('Отмена')?.click()
    await vi.waitFor(() => expect(pickers()).toHaveLength(0))
    await openAdd()
    expect(invalid()).toEqual([false, false])

    submitForm()
    await vi.waitFor(() => expect(invalid()).toEqual([true, true]))
    pick(0, 'demo-admin-new-1')
    await vi.waitFor(() => expect(invalid()).toEqual([false, true]))
    submitForm()
    await settled()
    expect(add).not.toHaveBeenCalled()
    pick(1, 'demo-role-support')
    await vi.waitFor(() => expect(invalid()).toEqual([false, false]))
    submitForm()

    await vi.waitFor(() => expect(rows()).toHaveLength(6))
    expect(rows()[5]).toContain('Bohdan Melnyk')
    expect(need('Роль участника Bohdan Melnyk').value).toBe('demo-role-support')
    expect(text(tab('Команда'))).toBe('Команда · 6')
    expect(toast.success).toHaveBeenCalledWith('Участник добавлен')
    await vi.waitFor(() => expect(pickers()).toHaveLength(0))

    // The next opening starts clean and offers the person no more.
    await openEmptyAdd()
    search('@example.com')
    await vi.waitFor(() => expect(pickers()[0]?.textContent).toContain('Iryna Savchuk'))
    await vi.waitFor(() => expect(pickers()[0]?.textContent).not.toContain('Bohdan Melnyk'))
    expect(pickers().map((el) => el.value)).toEqual(['', ''])
  })

  it('offers nobody until two characters are typed, and asks for them trimmed', async () => {
    const asked = vi.spyOn(accessApi, 'getAdminCandidates')
    const hint = 'Введите хотя бы два символа'
    await mount('/admin/settings?tab=team')
    await openEmptyAdd()
    expect(offered()).toEqual([])
    expect(text(document.body)).toContain(hint)

    // One letter among spaces, with the pause after it run out.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    search('  s ')
    await vi.advanceTimersByTimeAsync(1000)
    vi.useRealTimers()
    expect(asked).not.toHaveBeenCalled()

    search('  sa ')
    await vi.waitFor(() => expect(offered()).toEqual([expect.stringContaining('Iryna Savchuk')]))
    expect(asked).toHaveBeenCalledWith('sa')

    // Cut back to a letter not typed before, so the query still holds the longer
    // search's answer: it must not be offered.
    search('i')
    await vi.waitFor(() => expect(text(document.body)).toContain(hint))
    expect(offered()).toEqual([])
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('forgets a pick the search hides, and keeps one it still shows', async () => {
    const add = vi.spyOn(accessApi, 'addAdminMember')
    await mount('/admin/settings?tab=team')
    await openAdd()
    search('700000009')
    await vi.waitFor(() => expect(offered()).toEqual([expect.stringContaining('Solomiia')]))

    pick(0, 'demo-admin-new-4')
    pick(1, 'demo-role-support')
    // A pick the next answer still has stays, also while that answer is on its way.
    search('70000000')
    await vi.waitFor(() => expect(offered()).toHaveLength(4))
    expect(pickers()[0]?.value).toBe('demo-admin-new-4')

    search('nobody at all')
    await vi.waitFor(() => expect(text(document.body)).toContain('Никого не нашли.'))
    submitForm()
    await settled()
    expect(add).not.toHaveBeenCalled()
    expect(pickers()[0]?.value).toBe('')

    // Enter in the search must not submit. happy-dom submits no form on Enter,
    // so the prevented default is what there is to see.
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
    searchField().dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)

    // The next opening starts with an empty search.
    button('Отмена')?.click()
    await vi.waitFor(() => expect(button('Сбросить')).toBeDefined())
    button('Сбросить')?.click()
    await vi.waitFor(() => expect(pickers()).toHaveLength(0))
    await openEmptyAdd()
    expect(searchField().value).toBe('')
    expect(offered()).toEqual([])
  })

  it('offers adding to the owner alone, whatever else may manage the settings', async () => {
    const role = await accessApi.createAdminRole('Кадровик')
    await accessApi.setAdminRoleAccess(role.id, 'settings', 'manage')
    await accessApi.previewAdminRole(role.id)

    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(select('Роль участника Marko Dubenko')).not.toBeNull())

    expect(button('Убрать', host ?? undefined)).toBeDefined()
    expect(button('Добавить участника')).toBeUndefined()
  })

  it('asks before a filled member form goes, and keeps it over a refusal', async () => {
    const answer = held()
    const add = vi.spyOn(accessApi, 'addAdminMember').mockImplementation(async () => {
      await answer.promise
      throw new Error('unreachable')
    })
    await mount('/admin/settings?tab=team')
    await openAdd()
    pick(0, 'demo-admin-new-1')
    button('Отмена')?.click()
    await vi.waitFor(() => expect(button('Сбросить')).toBeDefined())
    button('Сбросить')?.click()
    await vi.waitFor(() => expect(pickers()).toHaveLength(0))

    await openAdd()
    pick(0, 'demo-admin-new-1')
    pick(1, 'demo-role-support')
    submitForm()
    submitForm()
    button('Отмена')?.click()
    await settled()
    expect(add).toHaveBeenCalledTimes(1)
    expect(pickers()[0]?.value).toBe('demo-admin-new-1')

    answer.fail()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(pickers()[0]?.value).toBe('demo-admin-new-1')
  })

  it('says when the people to add did not load, not that nobody was found', async () => {
    const candidates = vi
      .spyOn(accessApi, 'getAdminCandidates')
      .mockRejectedValueOnce(new Error('boom'))
    await mount('/admin/settings?tab=team')
    await openEmptyAdd()
    search('mel')

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(candidates).toHaveBeenCalledTimes(1)
    expect(text(document.body)).not.toContain('Никого не нашли.')
  })

  it('removes a member after asking; the owner has no such button', async () => {
    const remove = vi.spyOn(accessApi, 'removeAdminMember')
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    const removeButton = (name: string): HTMLButtonElement | null =>
      host?.querySelector<HTMLButtonElement>(`button[aria-label="Убрать: ${name}"]`) ?? null
    await vi.waitFor(() => expect(removeButton('Marko Dubenko')).not.toBeNull())
    expect(removeButton('Alina Vyshnia')).toBeNull()

    removeButton('Marko Dubenko')?.click()
    await vi.waitFor(() => expect(dialog('Убрать Marko Dubenko из команды?')).toBeDefined())
    expect(remove).not.toHaveBeenCalled()
    button('Убрать', dialog('Убрать Marko Dubenko из команды?'))?.click()

    await vi.waitFor(() => expect(rows()).toHaveLength(4))
    expect(text(host)).not.toContain('Marko Dubenko')
    expect(toast.success).toHaveBeenCalledWith('Участник убран')
    await vi.waitFor(() => expect(dialog('из команды?')).toBeUndefined())
  })

  it('sends one removal and keeps the question after a refusal', async () => {
    const answer = held()
    const remove = vi.spyOn(accessApi, 'removeAdminMember').mockImplementation(async () => {
      await answer.promise
    })
    await mount('/admin/settings?tab=team')
    await vi.waitFor(() => expect(button('Убрать', host ?? undefined)).toBeDefined())
    button('Убрать', host ?? undefined)?.click()
    await vi.waitFor(() => expect(dialog('из команды?')).toBeDefined())
    const confirm = button('Убрать', dialog('из команды?'))

    confirm?.click()
    confirm?.click()
    await settled()
    expect(remove).toHaveBeenCalledTimes(1)

    answer.fail()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(dialog('из команды?')).toBeDefined()
    expect(toast.success).not.toHaveBeenCalled()
  })
})
