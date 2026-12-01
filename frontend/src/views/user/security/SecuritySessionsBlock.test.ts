// =============================================================================
// VELO Frontend -- SecuritySessionsBlock (FE-286): where the person is logged in
// =============================================================================
//
// The block over a real Colada cache and the real auth store; `@/api/sessions`
// is the stand-in server. What is pinned here is what the person sees and can
// press: the rows, the current one marked and without a "Log out", the states
// (loading, failed, empty, a refresh over a held list), one mutation at a
// time with the buttons locked and released, and the refusals worded. The
// cache rules (the answer of a mutation outranks the older read, the session
// that ended meanwhile) are queries/sessions.test.ts's.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import SecuritySessionsBlock from './SecuritySessionsBlock.vue'
import { accountUser } from './security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { coladaOptions } from '@/composables/queries/setup'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import * as sessionsApi from '@/api/sessions'
import type { SessionItem } from '@/api/types'

vi.mock('@/api/sessions')

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const TELEGRAM_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS'

/** This device: a browser on a Mac, logged in by email and password. */
const HERE: SessionItem = {
  id: 'here',
  method: 'password',
  client: CHROME_MAC,
  created_at: '2026-11-30T09:00:00Z',
  last_seen_at: '2026-11-30T12:30:00Z',
  current: true,
}
/** The phone: the Mini App. */
const PHONE: SessionItem = {
  id: 'phone',
  method: 'telegram_mini_app',
  client: TELEGRAM_IOS,
  created_at: '2026-11-29T10:00:00Z',
  last_seen_at: '2026-11-30T08:15:00Z',
  current: false,
}
/** A session opened before BE-275: it says nothing about itself. */
const OLD: SessionItem = {
  id: 'old',
  method: null,
  client: null,
  created_at: '2026-11-20T10:00:00Z',
  last_seen_at: '2026-11-20T10:00:00Z',
  current: false,
}

let pinia: Pinia
let wrapper: VueWrapper | null = null

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = accountUser({ timezone: 'Europe/Berlin' })
  vi.mocked(sessionsApi.listSessions).mockReset().mockResolvedValue([HERE, PHONE])
  vi.mocked(sessionsApi.closeSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(sessionsApi.closeOtherSessions).mockReset().mockResolvedValue({ closed: 1 })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

async function mountBlock(): Promise<VueWrapper> {
  wrapper = mount(SecuritySessionsBlock, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
  await flushPromises()
  return wrapper
}

const rows = (w: VueWrapper) => w.findAll('[data-testid="session-row"]')
const closeButtons = (w: VueWrapper) => w.findAll('[data-testid="session-close"]')
/** The nth row / close button, or a failure that says there is none. */
function nth<T>(found: T[], index: number): T {
  const one = found[index]
  if (one === undefined) throw new Error(`no element #${index} among ${found.length}`)
  return one
}
const rowAt = (w: VueWrapper, index: number) => nth(rows(w), index)
const closeButtonAt = (w: VueWrapper, index: number) => nth(closeButtons(w), index)
const closeOthersButton = (w: VueWrapper) => w.find('[data-testid="sessions-close-others"]')
const alertLine = (w: VueWrapper) => w.find('.security-sessions__text[role="alert"]')
const statusLine = (w: VueWrapper) =>
  w.findAll('.security-sessions__text[role="status"]').find((p) => p.text() !== '')

/** The buttons of the open confirm dialog (it is teleported to the body). */
function dialogButtons(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('.v-confirm__actions button'))
}
function pressDialog(text: string): void {
  const found = dialogButtons().find((b) => b.textContent?.trim() === text)
  if (!found) throw new Error(`no dialog button "${text}"`)
  found.click()
}

/** A request that stays open until the test lets it go. */
function held<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (e: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('SecuritySessionsBlock -- the list', () => {
  it('names the block and says what it is for', async () => {
    const w = await mountBlock()
    expect(w.get('.security-block__title').text()).toBe('Где вы вошли')
    expect(w.text()).toContain('Устройства и способы входа в этот аккаунт')
  })

  it('shows a loader and no rows while the first answer is on its way', async () => {
    vi.mocked(sessionsApi.listSessions).mockReturnValue(new Promise(() => {}))
    const w = await mountBlock()
    expect(w.find('.v-loader').exists()).toBe(true)
    expect(rows(w)).toHaveLength(0)
    expect(w.find('[data-testid="sessions-retry"]').exists()).toBe(false)
  })

  it('shows each session: the device, how it was opened, the last activity and the login, in the person’s time zone', async () => {
    const w = await mountBlock()
    expect(rows(w)).toHaveLength(2)

    const here = rowAt(w, 0)
    expect(here.text()).toContain('Chrome · macOS')
    expect(here.text()).toContain('Вход по почте и паролю')
    // 12:30 and 09:00 UTC are 13:30 and 10:00 in Berlin in November. The
    // joint between the day and the time is the ICU's (a comma or a word), not ours.
    expect(here.text()).toMatch(/Последняя активность: 30 ноября\D+13:30/)
    expect(here.text()).toMatch(/Вход: 30 ноября\D+10:00/)

    const phone = rowAt(w, 1)
    expect(phone.text()).toContain('Telegram · iOS')
    expect(phone.text()).toContain('Вход через Telegram в приложении')
  })

  it('marks the current session and gives it no "Выйти"; the others have one, named by their device', async () => {
    const w = await mountBlock()
    expect(rowAt(w, 0).find('[data-testid="session-current"]').text()).toBe('Это устройство')
    expect(rowAt(w, 0).find('[data-testid="session-close"]').exists()).toBe(false)

    expect(rowAt(w, 1).find('[data-testid="session-current"]').exists()).toBe(false)
    expect(closeButtons(w)).toHaveLength(1)
    // The last activity (09:15 Berlin) and the login (11:00 the day before) are in the
    // name, so that two rows of one device differ.
    expect(closeButtonAt(w, 0).attributes('aria-label')).toMatch(
      /^Выйти на устройстве: Telegram · iOS, последняя активность 30 ноября\D+09:15, вход 29 ноября\D+11:00$/,
    )
  })

  it('tells the close buttons of two sessions of one device apart by name', async () => {
    const other: SessionItem = { ...PHONE, id: 'phone-2', last_seen_at: '2026-11-28T18:40:00Z' }
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, PHONE, other])
    const w = await mountBlock()

    const names = closeButtons(w).map((b) => b.attributes('aria-label'))
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('tells them apart by the login when the last activity falls in the same minute', async () => {
    const other: SessionItem = { ...PHONE, id: 'phone-2', created_at: '2026-11-28T08:00:00Z' }
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, PHONE, other])
    const w = await mountBlock()

    const names = closeButtons(w).map((b) => b.attributes('aria-label'))
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('a session that says nothing about itself is shown as an unrecognized device, with no method line', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, OLD])
    const w = await mountBlock()
    const old = rowAt(w, 1)
    expect(old.text()).toContain('Устройство не определено')
    // The two dates only: no line for the method it does not name.
    expect(old.findAll('.security-sessions__meta')).toHaveLength(2)
  })

  it('says so for an empty list, and offers no way out of anything', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([])
    const w = await mountBlock()
    expect(w.get('[data-testid="sessions-empty"]').text()).toBe('Активных входов нет.')
    expect(rows(w)).toHaveLength(0)
    expect(closeOthersButton(w).exists()).toBe(false)
  })

  it('offers "everywhere else" only while there is another session', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE])
    const w = await mountBlock()
    expect(rows(w)).toHaveLength(1)
    expect(closeOthersButton(w).exists()).toBe(false)
  })
})

describe('SecuritySessionsBlock -- the list does not load, or goes out of date', () => {
  it('says the first load failed and retries on the button', async () => {
    vi.mocked(sessionsApi.listSessions).mockRejectedValueOnce(new ApiNetworkError())
    const w = await mountBlock()
    expect(alertLine(w).text()).toBe('Не удалось загрузить список.')
    expect(rows(w)).toHaveLength(0)

    await w.get('[data-testid="sessions-retry"]').trigger('click')
    await flushPromises()

    expect(alertLine(w).exists()).toBe(false)
    expect(rows(w)).toHaveLength(2)
  })

  it('a return to the app asks again; the rows stay while it runs, and the new answer replaces them', async () => {
    const w = await mountBlock()
    const next = held<SessionItem[]>()
    vi.mocked(sessionsApi.listSessions).mockReturnValue(next.promise)

    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(rows(w)).toHaveLength(2)
    expect(w.find('.v-loader').exists()).toBe(false)

    next.resolve([HERE])
    await flushPromises()
    expect(rows(w)).toHaveLength(1)
    expect(closeOthersButton(w).exists()).toBe(false)
  })

  it('a refresh that fails keeps the rows and says the list may be out of date; the next good answer takes it back', async () => {
    const w = await mountBlock()
    vi.mocked(sessionsApi.listSessions).mockRejectedValueOnce(new ApiNetworkError())

    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(rows(w)).toHaveLength(2)
    expect(w.get('[data-testid="sessions-stale"]').text()).toContain(
      'Не удалось обновить список. Возможно, он устарел.',
    )
    // The list itself failed to load: not the first-load error.
    expect(alertLine(w).exists()).toBe(false)

    await w.get('[data-testid="sessions-stale"] button').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="sessions-stale"]').exists()).toBe(false)
  })
})

describe('SecuritySessionsBlock -- log out on one session', () => {
  it('closes the session that was pressed, drops its row and says so', async () => {
    vi.mocked(sessionsApi.listSessions)
      .mockReset()
      .mockResolvedValueOnce([HERE, PHONE])
      .mockResolvedValue([HERE])
    const w = await mountBlock()

    await closeButtonAt(w, 0).trigger('click')
    await flushPromises()

    expect(sessionsApi.closeSession).toHaveBeenCalledWith('phone')
    expect(sessionsApi.closeSession).toHaveBeenCalledTimes(1)
    expect(rows(w)).toHaveLength(1)
    expect(statusLine(w)?.text()).toBe('Вы вышли из аккаунта на выбранном устройстве.')
    // Nothing else asks for a confirmation or closes anything.
    expect(sessionsApi.closeOtherSessions).not.toHaveBeenCalled()
  })

  it('locks every close button while it runs, the pressed one spins, and releases them when it ends', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, PHONE, OLD])
    const w = await mountBlock()
    const answer = held<void>()
    vi.mocked(sessionsApi.closeSession).mockReturnValue(answer.promise)

    await closeButtonAt(w, 0).trigger('click')
    await flushPromises()

    expect(closeButtons(w).every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    expect(closeOthersButton(w).attributes('disabled')).toBeDefined()
    expect(closeButtonAt(w, 0).classes()).toContain('v-btn--loading')
    expect(closeButtonAt(w, 1).classes()).not.toContain('v-btn--loading')

    answer.resolve()
    await flushPromises()

    expect(closeButtons(w).every((b) => b.attributes('disabled') === undefined)).toBe(true)
    expect(closeOthersButton(w).attributes('disabled')).toBeUndefined()
  })

  it('two presses before the screen redraws close once: the second is dropped, even on another row', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, PHONE, OLD])
    const w = await mountBlock()
    const answer = held<void>()
    vi.mocked(sessionsApi.closeSession).mockReturnValue(answer.promise)

    // Synchronous clicks: no render between them, so no button is disabled yet.
    const first = closeButtonAt(w, 0).element as HTMLButtonElement
    const second = closeButtonAt(w, 1).element as HTMLButtonElement
    first.click()
    first.click()
    second.click()
    answer.resolve()
    await flushPromises()

    expect(sessionsApi.closeSession).toHaveBeenCalledTimes(1)
    expect(sessionsApi.closeSession).toHaveBeenCalledWith('phone')
  })

  it('a refusal is worded, the row stays, and the buttons are released', async () => {
    const w = await mountBlock()
    vi.mocked(sessionsApi.closeSession).mockRejectedValue(
      new ApiResponseError(503, 'down', 'service_unavailable'),
    )

    await closeButtonAt(w, 0).trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Сервис временно недоступен. Попробуйте через минуту.')
    expect(statusLine(w)).toBeUndefined()
    expect(rows(w)).toHaveLength(2)
    expect(closeButtonAt(w, 0).attributes('disabled')).toBeUndefined()
    expect(closeButtonAt(w, 0).classes()).not.toContain('v-btn--loading')
  })

  it('a session that is already gone: says so, and the list is read again', async () => {
    vi.mocked(sessionsApi.listSessions)
      .mockReset()
      .mockResolvedValueOnce([HERE, PHONE])
      .mockResolvedValue([HERE])
    const w = await mountBlock()
    vi.mocked(sessionsApi.closeSession).mockRejectedValue(
      new ApiResponseError(404, 'gone', 'session_not_found'),
    )

    await closeButtonAt(w, 0).trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Этого входа уже нет: возможно, вы уже вышли на нём.')
    expect(rows(w)).toHaveLength(1)
  })

  it('clears the previous result when the next close starts', async () => {
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, PHONE, OLD])
    const w = await mountBlock()
    vi.mocked(sessionsApi.closeSession).mockRejectedValueOnce(new ApiNetworkError())
    await closeButtonAt(w, 0).trigger('click')
    await flushPromises()
    expect(alertLine(w).exists()).toBe(true)

    await closeButtonAt(w, 1).trigger('click')
    await flushPromises()

    expect(alertLine(w).exists()).toBe(false)
    expect(statusLine(w)?.text()).toBe('Вы вышли из аккаунта на выбранном устройстве.')
  })
})

describe('SecuritySessionsBlock -- log out everywhere else', () => {
  it('asks first, and closes nothing when the person cancels', async () => {
    const w = await mountBlock()

    await closeOthersButton(w).trigger('click')
    expect(document.body.textContent).toContain('Выйти на других устройствах?')
    expect(sessionsApi.closeOtherSessions).not.toHaveBeenCalled()

    pressDialog('Отмена')
    await flushPromises()

    expect(sessionsApi.closeOtherSessions).not.toHaveBeenCalled()
    expect(document.body.querySelector('.v-confirm__actions')).toBeNull()
  })

  it('on confirm closes the others, leaves the current one, closes the dialog and says so', async () => {
    vi.mocked(sessionsApi.listSessions)
      .mockReset()
      .mockResolvedValueOnce([HERE, PHONE, OLD])
      .mockResolvedValue([HERE])
    const w = await mountBlock()

    await closeOthersButton(w).trigger('click')
    pressDialog('Выйти')
    await flushPromises()

    expect(sessionsApi.closeOtherSessions).toHaveBeenCalledTimes(1)
    expect(sessionsApi.closeSession).not.toHaveBeenCalled()
    expect(rows(w)).toHaveLength(1)
    expect(rowAt(w, 0).find('[data-testid="session-current"]').exists()).toBe(true)
    expect(closeOthersButton(w).exists()).toBe(false)
    expect(statusLine(w)?.text()).toBe('Вы вышли из аккаунта на других устройствах.')
    expect(document.body.querySelector('.v-confirm__actions')).toBeNull()
  })

  it('says there was nothing to close when another device had already gone', async () => {
    vi.mocked(sessionsApi.closeOtherSessions).mockResolvedValue({ closed: 0 })
    const w = await mountBlock()

    await closeOthersButton(w).trigger('click')
    pressDialog('Выйти')
    await flushPromises()

    expect(statusLine(w)?.text()).toBe('Других устройств уже нет.')
  })

  it('locks the buttons and the dialog while it runs, and releases them when it ends', async () => {
    const w = await mountBlock()
    const answer = held<{ closed: number }>()
    vi.mocked(sessionsApi.closeOtherSessions).mockReturnValue(answer.promise)

    await closeOthersButton(w).trigger('click')
    pressDialog('Выйти')
    await flushPromises()

    expect(closeOthersButton(w).attributes('disabled')).toBeDefined()
    expect(closeButtons(w).every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    expect(dialogButtons().every((b) => b.disabled)).toBe(true)

    answer.resolve({ closed: 1 })
    await flushPromises()

    expect(document.body.querySelector('.v-confirm__actions')).toBeNull()
    expect(closeButtons(w).every((b) => b.attributes('disabled') === undefined)).toBe(true)
  })

  it('two presses of "Выйти" before the dialog redraws close once', async () => {
    const w = await mountBlock()
    const answer = held<{ closed: number }>()
    vi.mocked(sessionsApi.closeOtherSessions).mockReturnValue(answer.promise)

    await closeOthersButton(w).trigger('click')
    const confirm = dialogButtons().find((b) => b.textContent?.trim() === 'Выйти')
    if (!confirm) throw new Error('no dialog button "Выйти"')
    confirm.click()
    confirm.click()
    answer.resolve({ closed: 1 })
    await flushPromises()

    expect(sessionsApi.closeOtherSessions).toHaveBeenCalledTimes(1)
  })

  it('a refusal is worded, the dialog closes, the rows stay and the buttons are released', async () => {
    const w = await mountBlock()
    vi.mocked(sessionsApi.closeOtherSessions).mockRejectedValue(
      new ApiResponseError(429, 'slow', 'too_many_requests'),
    )

    await closeOthersButton(w).trigger('click')
    pressDialog('Выйти')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте позже.')
    expect(statusLine(w)).toBeUndefined()
    expect(rows(w)).toHaveLength(2)
    expect(document.body.querySelector('.v-confirm__actions')).toBeNull()
    expect(closeOthersButton(w).attributes('disabled')).toBeUndefined()
  })
})
