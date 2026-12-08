// =============================================================================
// VELO Frontend -- the announcement form of a demo build (FE-367)
// =============================================================================
//
// The mail screen with __FINANCE_DEMO__ on: the audiences with the count of
// recipients, the channels, the button, the schedule and the test send, the
// guards against a second send and the view-only role. The seams mocked are the
// data layer of the form (@/api/adminAnnouncements), the companies and the
// method catalog it picks from, and the role's levels. The invented answers
// are api/adminAnnouncements.test.ts; the plain form of a normal build is
// ConsoleMailView.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleMailView from '@/views/console/ConsoleMailView.vue'
import * as adminApi from '@/api/admin'
import * as accessApi from '@/api/adminAccess'
import * as announcementsApi from '@/api/adminAnnouncements'
import * as companiesApi from '@/api/adminCompanies'
import * as taxonomyApi from '@/api/taxonomy'
import { ApiResponseError } from '@/api/client'

vi.mock('@/api/admin')
vi.mock('@/api/adminAccess')
vi.mock('@/api/adminAnnouncements')
vi.mock('@/api/adminCompanies')
vi.mock('@/api/taxonomy')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

let app: App | null = null
let host: HTMLElement | null = null
let refetch: () => Promise<void>

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  for (let n = 0; n < 4; n++) await nextTick()
}

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleMailView).use(createTestI18n()).use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  const cache = app.runWithContext(() => useQueryCache())
  // What a window focus does: ask again over what is already shown.
  refetch = async () => {
    await cache.invalidateQueries().catch(() => {})
    await flush()
  }
  await vi.dynamicImportSettled()
  await flush()
}

async function mountDemo(): Promise<void> {
  vi.stubGlobal('__FINANCE_DEMO__', true)
  await mount()
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

function card(): HTMLElement {
  const found = host?.querySelector<HTMLElement>('[data-testid="announcement-form"]')
  if (!found) throw new Error('no announcement card')
  return found
}
const tabs = () => Array.from(card().querySelectorAll('[role="tab"]')).map((el) => text(el))
const reachLine = () => text(card().querySelector('[data-testid="announcement-reach"]'))
const errors = () =>
  Array.from(card().querySelectorAll('.v-field-error--open')).map((el) => text(el))

function button(scope: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((b) => text(b) === label)
  if (!found) throw new Error(`no button ${label}`)
  return found
}
async function press(label: string, scope: ParentNode = card()): Promise<void> {
  button(scope, label).click()
  await flush()
}
/** The "send" button and Enter in a field submit the form. */
async function submit(): Promise<void> {
  card()
    .querySelector('form')
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}
function field(scope: ParentNode, label: string): HTMLInputElement | HTMLTextAreaElement {
  const box = Array.from(scope.querySelectorAll('.v-input, .v-textarea')).find((el) =>
    text(el.querySelector('label')).startsWith(label),
  )
  const found = box?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
  if (!found) throw new Error(`no field ${label}`)
  return found
}
async function type(label: string, value: string, scope: ParentNode = card()): Promise<void> {
  const el = field(scope, label)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}
async function fill(): Promise<void> {
  await type('Заголовок', 'Новые правила')
  await type('Текст', 'С первого числа расписание меняется.')
}
async function select(value: string): Promise<void> {
  const el = card().querySelector('select')
  if (!el) throw new Error('no select')
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}
const selectOptions = () =>
  Array.from(card().querySelectorAll('option:not([disabled])')).map((el) => text(el))
async function toggleChannel(label: string): Promise<void> {
  card().querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)?.click()
  await flush()
}

/** The confirmation while it is open (not while it is leaving). */
function dialog(): Element | null {
  return (
    document.body
      .querySelector('.v-modal__overlay:not(.v-modal-leave-active) .v-confirm__text')
      ?.closest('.v-modal__overlay') ?? null
  )
}
const dialogText = (): string | null =>
  dialog() ? text(dialog()?.querySelector('.v-confirm__text')) : null
async function confirm(): Promise<void> {
  const open = dialog()
  if (!open) throw new Error('no confirmation')
  await press('Отправить', open)
}

function scheduleForm(): HTMLFormElement | null {
  return document.body.querySelector<HTMLFormElement>(
    '.v-modal__overlay:not(.v-modal-leave-active) form.schedule',
  )
}
async function scheduleAt(value: string): Promise<void> {
  const form = scheduleForm()
  if (!form) throw new Error('no schedule window')
  if (value !== '') await type('Дата и время', value, form)
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}
const scheduleErrors = () =>
  Array.from(scheduleForm()?.querySelectorAll('.v-field-error--open') ?? []).map((el) => text(el))

/** The announcement a plain "to everyone" send makes of the filled form. */
const FILLED = {
  audience: 'all',
  channels: ['telegram', 'in_app'],
  title: 'Новые правила',
  body: 'С первого числа расписание меняется.',
  button: null,
}

let counts: Record<string, number>

/** The signed-in admin's role has this level in the mail module. */
function mailLevel(level: accessApi.AccessLevel): void {
  vi.mocked(accessApi.getMyAdminAccess).mockResolvedValue({
    role: { id: 'r_1', name: 'Support', is_owner: false },
    access: { mail: level } as accessApi.ModuleAccess,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0))
  toastError.mockReset()
  toastSuccess.mockReset()
  counts = { all: 1362, masters: 38, company: 12, direction: 1 }
  vi.mocked(adminApi.sendAnnouncement).mockReset()
  vi.mocked(accessApi.getMyAdminAccess).mockReset()
  mailLevel('manage')
  vi.mocked(announcementsApi.getAnnouncementReach)
    .mockReset()
    .mockImplementation(async (target) => ({ recipients: counts[target.audience] ?? 0 }))
  vi.mocked(announcementsApi.sendConsoleAnnouncement)
    .mockReset()
    .mockImplementation(async (_announcement, at) => ({ id: 'a_1', scheduled_at: at }))
  vi.mocked(announcementsApi.sendTestAnnouncement).mockReset().mockResolvedValue()
  // The history beside the form has a file of its own (consoleMailHistoryDemo.test.ts).
  vi.mocked(announcementsApi.getSentAnnouncements)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 10, offset: 0 })
  vi.mocked(companiesApi.getConsoleSchools)
    .mockReset()
    .mockResolvedValue({
      items: [{ id: 'c_1', name: 'Northwind' }],
    } as Awaited<ReturnType<typeof companiesApi.getConsoleSchools>>)
  vi.mocked(taxonomyApi.getFullTaxonomy)
    .mockReset()
    .mockResolvedValue({
      directions: [
        { id: 'd_1', value: 'custom_1', label: 'Дыхание плюс', is_active: true },
        { id: 'd_2', value: 'custom_2', label: 'Скрытое', is_active: false },
      ],
    } as Awaited<ReturnType<typeof taxonomyApi.getFullTaxonomy>>)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  document.body.innerHTML = ''
  app = null
  host = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the announcement form of a demo build', () => {
  it('is not in a normal build: two audiences, no channels, nothing asks for a count', async () => {
    await mount()

    expect(tabs()).toEqual(['Всем участникам', 'Мастерам'])
    expect(card().querySelector('[role="switch"]')).toBeNull()
    expect(text(card())).not.toContain('Демо-данные')
    expect(announcementsApi.getAnnouncementReach).not.toHaveBeenCalled()
  })

  it('shows a role that only views the module what it is instead of the form', async () => {
    await mountDemo()
    expect(card().querySelector('form')).not.toBeNull()

    mailLevel('view')
    await refetch()

    expect(card().querySelector('form')).toBeNull()
    expect(card().querySelectorAll('button')).toHaveLength(0)
    expect(text(card().querySelector('[data-testid="announcement-view-only"]'))).toBe(
      'Ваша роль только просматривает этот раздел: писать и отправлять объявления нельзя.',
    )
  })

  it('keeps the form while the levels are unknown: a failed request is not a verdict', async () => {
    vi.mocked(accessApi.getMyAdminAccess).mockImplementation(() =>
      Promise.reject(new Error('network')),
    )

    await mountDemo()

    expect(card().querySelector('form')).not.toBeNull()
  })

  it('is marked as demo data and counts the recipients of the audience picked', async () => {
    await mountDemo()

    expect(text(card())).toContain('Демо-данные')
    expect(text(card())).toContain('никому не уходит')
    expect(tabs()).toEqual(['Всем участникам', 'Мастерам', 'Компании', 'Направлению'])
    expect(reachLine()).toBe('Получат 1362 участника')

    await press('Мастерам')

    expect(reachLine()).toBe('Получат 38 мастеров')
    expect(announcementsApi.getAnnouncementReach).toHaveBeenLastCalledWith({
      audience: 'masters',
      channels: ['telegram', 'in_app'],
    })
  })

  it('sends to a company only once one is picked, through its own data layer', async () => {
    await mountDemo()
    await fill()
    await press('Компании')

    expect(companiesApi.getConsoleSchools).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'company', is_active: true }),
    )
    expect(reachLine()).toBe('Выберите компанию, чтобы увидеть число получателей')
    await submit()
    expect(errors()).toEqual(['Выберите компанию'])
    expect(dialog()).toBeNull()

    await select('c_1')
    expect(errors()).toEqual([])
    expect(reachLine()).toBe('Получат 12 сотрудников')
    await submit()
    expect(dialogText()).toBe(
      'Кому: компании «Northwind». Получат 12 сотрудников. Отозвать объявление после отправки нельзя.',
    )

    await confirm()
    expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledExactlyOnceWith(
      { ...FILLED, audience: 'company', company_id: 'c_1' },
      null,
    )
    expect(adminApi.sendAnnouncement).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('Объявление отправлено')
    expect(field(card(), 'Заголовок').value).toBe('')
    expect(field(card(), 'Текст').value).toBe('')
  })

  it('takes the reason away with the pick itself, not with the count that follows', async () => {
    await mountDemo()
    await fill()
    await press('Компании')
    await submit()
    expect(errors()).toEqual(['Выберите компанию'])

    await press('Направлению')
    expect(errors()).toEqual([])

    await press('Компании')
    await submit()
    vi.mocked(announcementsApi.getAnnouncementReach).mockImplementation(() => new Promise(() => {}))
    await select('c_1')

    expect(reachLine()).toBe('Считаем получателей…')
    expect(errors()).toEqual([])
  })

  it('offers the active directions of the catalog and counts the one picked', async () => {
    await mountDemo()
    await press('Направлению')

    expect(selectOptions()).toEqual(['Дыхание плюс'])
    await select('d_1')

    expect(reachLine()).toBe('Получит 1 участник')
    expect(announcementsApi.getAnnouncementReach).toHaveBeenLastCalledWith({
      audience: 'direction',
      direction_id: 'd_1',
      channels: ['telegram', 'in_app'],
    })
  })

  it('needs a channel, and counts by the channels left on', async () => {
    await mountDemo()
    await fill()

    await toggleChannel('В приложении')
    expect(announcementsApi.getAnnouncementReach).toHaveBeenLastCalledWith({
      audience: 'all',
      channels: ['telegram'],
    })

    await toggleChannel('Telegram')
    expect(reachLine()).toBe('Включите канал, чтобы увидеть число получателей')
    // There is nothing to count without a channel.
    expect(announcementsApi.getAnnouncementReach).not.toHaveBeenCalledWith(
      expect.objectContaining({ channels: [] }),
    )
    await submit()
    expect(errors()).toEqual(['Выберите хотя бы один канал'])
    expect(dialog()).toBeNull()

    await toggleChannel('Telegram')
    expect(errors()).toEqual([])
    await submit()
    expect(dialog()).not.toBeNull()
  })

  it('does not send to an audience of nobody', async () => {
    counts.all = 0
    await mountDemo()
    await fill()

    await submit()

    expect(reachLine()).toBe('Некому отправлять: получателей нет')
    expect(errors()).toEqual(['Некому отправлять: получателей нет'])
    expect(dialog()).toBeNull()

    counts.all = 5
    await refetch()
    expect(errors()).toEqual([])
    await submit()
    expect(dialogText()).toContain('Получат 5 участников')
  })

  it('neither sends nor schedules while the number of recipients is unknown', async () => {
    let answer: () => void = () => {}
    vi.mocked(announcementsApi.getAnnouncementReach).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ recipients: 7 }))),
    )
    await mountDemo()
    await fill()

    await submit()
    await press('Запланировать')

    expect(errors()).toEqual(['Число получателей ещё неизвестно'])
    expect(dialog()).toBeNull()
    expect(scheduleForm()).toBeNull()

    answer()
    await flush()
    expect(errors()).toEqual([])
    await submit()
    expect(dialogText()).toContain('Получат 7 участников')
  })

  it('takes a button only with both a label and a link the app can follow', async () => {
    await mountDemo()
    await fill()

    await type('Подпись кнопки', 'Открыть')
    await submit()
    expect(errors()).toEqual(['Укажите ссылку кнопки'])

    await type('Ссылка', 'javascript:alert(1)')
    await submit()
    expect(errors()).toEqual(['Ссылка начинается с «/» или с «https://»'])

    await type('Подпись кнопки', '')
    await type('Ссылка', '/master/finance')
    await submit()
    expect(errors()).toEqual(['Подпишите кнопку'])
    expect(dialog()).toBeNull()

    await type('Подпись кнопки', ' Открыть ')
    await submit()
    await confirm()
    expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledWith(
      { ...FILLED, button: { label: 'Открыть', url: '/master/finance' } },
      null,
    )
    expect(field(card(), 'Ссылка').value).toBe('')
  })

  describe('scheduling', () => {
    it('asks for a time that has not passed and sends the announcement for it', async () => {
      await mountDemo()
      await fill()
      await press('Запланировать')

      await scheduleAt('')
      expect(scheduleErrors()).toEqual(['Укажите дату и время'])
      await scheduleAt('2026-12-08T11:59')
      expect(scheduleErrors()).toEqual(['Это время уже прошло'])
      expect(announcementsApi.sendConsoleAnnouncement).not.toHaveBeenCalled()

      await scheduleAt('2026-12-10T10:30')

      expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledExactlyOnceWith(
        FILLED,
        new Date(2026, 11, 10, 10, 30).toISOString(),
      )
      expect(toastSuccess).toHaveBeenCalledWith(
        expect.stringContaining('Объявление запланировано: 10 декабря'),
      )
      expect(scheduleForm()).toBeNull()
      expect(field(card(), 'Заголовок').value).toBe('')
    })

    it('keeps the window when the server says the time has passed', async () => {
      vi.mocked(announcementsApi.sendConsoleAnnouncement).mockImplementation(() =>
        Promise.reject(new ApiResponseError(409, 'late', 'schedule_in_past')),
      )
      await mountDemo()
      await fill()
      await press('Запланировать')

      await scheduleAt('2026-12-10T10:30')

      expect(scheduleErrors()).toEqual(['Это время уже прошло'])
      expect(toastError).not.toHaveBeenCalled()
      expect(field(card(), 'Заголовок').value).toBe('Новые правила')
    })

    it('closes the window on an unknown outcome and warns against a second try', async () => {
      vi.mocked(announcementsApi.sendConsoleAnnouncement).mockImplementation(() =>
        Promise.reject(new Error('network')),
      )
      await mountDemo()
      await fill()
      await press('Запланировать')

      await scheduleAt('2026-12-10T10:30')

      expect(scheduleForm()).toBeNull()
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('могло встать в расписание'),
      )
      expect(field(card(), 'Заголовок').value).toBe('Новые правила')
    })

    it('holds the window and sends once while the request is in flight', async () => {
      let done: () => void = () => {}
      vi.mocked(announcementsApi.sendConsoleAnnouncement).mockImplementation(
        (_announcement, at) =>
          new Promise((resolve) => (done = () => resolve({ id: 'a_1', scheduled_at: at }))),
      )
      await mountDemo()
      await fill()
      await press('Запланировать')

      await scheduleAt('2026-12-10T10:30')
      await scheduleAt('')
      await press('Отмена', scheduleForm() ?? document.body)
      await press('Мастерам')

      expect(scheduleForm()).not.toBeNull()
      expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledTimes(1)
      expect(reachLine()).toBe('Получат 1362 участника')
      done()
      await flush()
      expect(scheduleForm()).toBeNull()
    })

    it('does not open over a form that cannot be sent', async () => {
      await mountDemo()

      await press('Запланировать')

      expect(errors()).toEqual(['Введите заголовок', 'Введите текст'])
      expect(scheduleForm()).toBeNull()

      await fill()
      await press('Запланировать')
      expect(scheduleForm()).not.toBeNull()
    })
  })

  describe('the test to myself', () => {
    it('needs no audience, asks nothing and keeps the form', async () => {
      await mountDemo()
      await fill()
      await press('Компании')

      await press('Тест себе')

      expect(announcementsApi.sendTestAnnouncement).toHaveBeenCalledExactlyOnceWith({
        channels: ['telegram', 'in_app'],
        title: 'Новые правила',
        body: 'С первого числа расписание меняется.',
        button: null,
      })
      expect(announcementsApi.sendConsoleAnnouncement).not.toHaveBeenCalled()
      expect(errors()).toEqual([])
      expect(dialog()).toBeNull()
      expect(toastSuccess).toHaveBeenCalledWith('Тестовое объявление отправлено вам')
      expect(field(card(), 'Заголовок').value).toBe('Новые правила')
    })

    it('does not go with nothing written', async () => {
      await mountDemo()

      await press('Тест себе')

      expect(errors()).toEqual(['Введите заголовок', 'Введите текст'])
      expect(announcementsApi.sendTestAnnouncement).not.toHaveBeenCalled()

      await fill()
      await press('Тест себе')
      expect(announcementsApi.sendTestAnnouncement).toHaveBeenCalledTimes(1)
    })

    it('does not go while the confirmation of a send is up', async () => {
      await mountDemo()
      await fill()
      await submit()

      await press('Тест себе')

      expect(announcementsApi.sendTestAnnouncement).not.toHaveBeenCalled()
      expect(dialog()).not.toBeNull()

      await press('Не отправлять', dialog() ?? document.body)
      await press('Тест себе')
      expect(announcementsApi.sendTestAnnouncement).toHaveBeenCalledTimes(1)
    })

    it('holds every other press while it is in flight', async () => {
      let done: () => void = () => {}
      vi.mocked(announcementsApi.sendTestAnnouncement).mockImplementation(
        () => new Promise((resolve) => (done = resolve)),
      )
      await mountDemo()
      await fill()
      await press('Тест себе')

      await submit()
      await press('Запланировать')
      card().querySelector<HTMLButtonElement>('[data-testid="announcement-test"]')?.click()
      await flush()

      expect(dialog()).toBeNull()
      expect(scheduleForm()).toBeNull()
      expect(announcementsApi.sendTestAnnouncement).toHaveBeenCalledTimes(1)
      done()
      await flush()
      await submit()
      expect(dialog()).not.toBeNull()
    })

    it('tells a failure', async () => {
      vi.mocked(announcementsApi.sendTestAnnouncement).mockImplementation(() =>
        Promise.reject(new Error('network')),
      )
      await mountDemo()
      await fill()

      await press('Тест себе')

      expect(toastError).toHaveBeenCalledExactlyOnceWith('Не удалось отправить тест')
    })
  })

  it('sends one announcement for two presses on the confirmation, and keeps the form on a failure', async () => {
    let fail: (error: Error) => void = () => {}
    vi.mocked(announcementsApi.sendConsoleAnnouncement).mockImplementation(
      () => new Promise((_resolve, reject) => (fail = reject)),
    )
    await mountDemo()
    await fill()
    await submit()

    const send = button(dialog() ?? document.body, 'Отправить')
    send.click()
    send.click()
    await flush()
    await submit()
    expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledTimes(1)

    fail(new ApiResponseError(502, 'Bad gateway', 'bad_gateway'))
    await flush()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('объявление могло уйти'),
    )
    expect(dialog()).toBeNull()
    expect(field(card(), 'Заголовок').value).toBe('Новые правила')
  })

  it('keeps the count through a failed refresh and tells it once', async () => {
    await mountDemo()
    vi.mocked(announcementsApi.getAnnouncementReach).mockImplementation(() =>
      Promise.reject(new Error('down')),
    )

    await refetch()
    await refetch()

    expect(reachLine()).toBe('Получат 1362 участника')
    expect(toastError).toHaveBeenCalledExactlyOnceWith('Не удалось посчитать получателей')
  })

  it('tells the failed refresh of an audience whatever another one did', async () => {
    await mountDemo()
    vi.mocked(announcementsApi.getAnnouncementReach).mockImplementation(() =>
      Promise.reject(new Error('down')),
    )
    // Never read for the masters: the line says so, nothing stale is shown.
    await press('Мастерам')
    expect(toastError).not.toHaveBeenCalled()

    await press('Всем участникам')
    await refetch()

    expect(reachLine()).toBe('Получат 1362 участника')
    expect(toastError).toHaveBeenCalledExactlyOnceWith('Не удалось посчитать получателей')
  })

  it('says so when the count could not be read at all, and asks again', async () => {
    vi.mocked(announcementsApi.getAnnouncementReach).mockRejectedValueOnce(new Error('down'))
    await mountDemo()
    expect(reachLine()).toBe('Не удалось посчитать получателей Повторить')
    expect(toastError).not.toHaveBeenCalled()
    await fill()
    await submit()
    expect(errors()).toEqual(['Число получателей ещё неизвестно'])
    expect(dialog()).toBeNull()

    await press('Повторить')

    expect(reachLine()).toBe('Получат 1362 участника')
  })

  it('says so when the list to pick from could not be read, and asks again', async () => {
    vi.mocked(companiesApi.getConsoleSchools).mockRejectedValueOnce(new Error('down'))
    await mountDemo()
    await press('Компании')
    expect(text(card())).toContain('Не удалось загрузить список')

    await press('Повторить')

    expect(text(card())).not.toContain('Не удалось загрузить список')
    expect(selectOptions()).toEqual(['Northwind'])
  })
})
