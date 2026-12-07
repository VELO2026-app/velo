// =============================================================================
// VELO Frontend -- the sent announcements of a demo build (FE-271, BE-256)
// =============================================================================
//
// The mail screen with __FINANCE_DEMO__ on: the history card beside the form,
// its states, its pages, and that a send brings it up to date. The data layer
// (@/api/adminAnnouncements), the pickers of the form and the role's levels are
// mocked. The invented answers are api/adminAnnouncements.test.ts; the form is
// consoleMailDemo.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleMailView from '@/views/console/ConsoleMailView.vue'
import * as accessApi from '@/api/adminAccess'
import * as announcementsApi from '@/api/adminAnnouncements'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/mail/AnnouncementDemoForm.vue'
import '@/components/console/mail/SentAnnouncements.vue'

vi.mock('@/api/admin')
vi.mock('@/api/adminAccess')
vi.mock('@/api/adminAnnouncements')
vi.mock('@/api/adminCompanies')
vi.mock('@/api/taxonomy')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

let app: App | null = null
let host: HTMLElement | null = null
let refetch: () => Promise<void>

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 4; n++) await nextTick()
}

async function mount(demo = true): Promise<void> {
  if (demo) vi.stubGlobal('__FINANCE_DEMO__', true)
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleMailView).use(createTestI18n()).use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  const cache = app.runWithContext(() => useQueryCache())
  refetch = async () => {
    await cache.invalidateQueries().catch(() => {})
    await flush()
  }
  await vi.dynamicImportSettled()
  await flush()
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
function history(): HTMLElement {
  const found = host?.querySelector<HTMLElement>('[data-testid="announcement-history"]')
  if (!found) throw new Error('no history card')
  return found
}
/** A cell's text; the two lines of the first column are told apart. */
function cellText(cell: Element): string {
  const lines = cell.querySelectorAll('.sent__stack > span')
  return lines.length > 0 ? Array.from(lines, text).join(' / ') : text(cell)
}
const rows = (): string[][] =>
  Array.from(history().querySelectorAll('[data-testid="console-table-row"]')).map((row) =>
    Array.from(row.querySelectorAll('[role="cell"]'), cellText),
  )

const item = (
  n: number,
  over: Partial<announcementsApi.SentAnnouncement> = {},
): announcementsApi.SentAnnouncement => ({
  id: `a_${n}`,
  title: `Объявление ${n}`,
  audience: 'all',
  audience_name: null,
  channels: ['telegram', 'in_app'],
  recipients: 1362,
  sent_by_name: 'Olena Kovalchuk',
  sent_at: '2026-11-20T10:00:00Z',
  ...over,
})

/** Serve these announcements in the pages asked for. */
function serve(items: announcementsApi.SentAnnouncement[]): void {
  vi.mocked(announcementsApi.getSentAnnouncements).mockImplementation(async (limit, offset) => ({
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  }))
}

beforeEach(() => {
  toastError.mockReset()
  vi.mocked(accessApi.getMyAdminAccess)
    .mockReset()
    .mockResolvedValue({
      role: { id: 'r_1', name: 'Owner', is_owner: true },
      access: { mail: 'manage' } as accessApi.ModuleAccess,
    })
  vi.mocked(announcementsApi.getAnnouncementReach).mockReset().mockResolvedValue({ recipients: 5 })
  vi.mocked(announcementsApi.sendConsoleAnnouncement)
    .mockReset()
    .mockResolvedValue({ id: 'a_new', scheduled_at: null })
  vi.mocked(announcementsApi.getSentAnnouncements).mockReset()
  serve([item(1)])
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  document.body.innerHTML = ''
  app = null
  host = null
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('says the history comes later and asks for none', async () => {
    await mount(false)

    expect(text(history())).toContain('История появится позже')
    expect(text(history())).not.toContain('Демо-данные')
    expect(announcementsApi.getSentAnnouncements).not.toHaveBeenCalled()
  })
})

describe('the history of a demo build', () => {
  it('lists each announcement with its channels, sender, audience, reach and time', async () => {
    serve([
      item(1),
      item(2, { audience: 'masters', channels: ['telegram'], recipients: 38 }),
      item(3, { audience: 'company', audience_name: 'Northwind', channels: ['in_app'] }),
      item(4, { audience: 'direction', audience_name: 'Дыхание' }),
      item(5, { audience: 'direction', audience_name: null }),
    ])
    await mount()

    expect(text(history())).toContain('Демо-данные')
    expect(rows().map(([title, to, reach]) => [title, to, reach])).toEqual([
      ['Объявление 1 / Telegram · В приложении · Olena Kovalchuk', 'Всем участникам', '1 362'],
      ['Объявление 2 / Telegram · Olena Kovalchuk', 'Мастерам', '38'],
      ['Объявление 3 / В приложении · Olena Kovalchuk', 'Компании «Northwind»', '1 362'],
      [
        'Объявление 4 / Telegram · В приложении · Olena Kovalchuk',
        'Направлению «Дыхание»',
        '1 362',
      ],
      ['Объявление 5 / Telegram · В приложении · Olena Kovalchuk', 'Направлению', '1 362'],
    ])
    expect(rows()[0]?.[3]).toMatch(/^20\.11/)
  })

  it('says when nothing was sent yet', async () => {
    serve([])
    await mount()

    expect(text(history())).toContain('Объявлений пока не отправляли')
    expect(history().querySelector('[data-testid="console-pager-summary"]')).toBeNull()
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(announcementsApi.getSentAnnouncements).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(text(history())).toContain('Не удалось загрузить историю')
    expect(toastError).not.toHaveBeenCalled()

    Array.from(history().querySelectorAll('button'))
      .find((button) => text(button) === 'Повторить')
      ?.click()
    await flush()
    expect(rows()).toHaveLength(1)
  })

  it('keeps the rows when a refetch fails, and says so once', async () => {
    await mount()
    vi.mocked(announcementsApi.getSentAnnouncements).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(rows()).toHaveLength(1)
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('pages the history', async () => {
    serve(Array.from({ length: 12 }, (_, i) => item(i + 1)))
    await mount()
    expect(rows()).toHaveLength(10)

    history().querySelector<HTMLButtonElement>('button[aria-label="Страница 2"]')?.click()
    await flush()

    expect(announcementsApi.getSentAnnouncements).toHaveBeenLastCalledWith(10, 10)
    expect(rows()).toHaveLength(2)
  })

  it('goes back to the last page of a history that shrank', async () => {
    const many = Array.from({ length: 12 }, (_, i) => item(i + 1))
    serve(many)
    await mount()
    history().querySelector<HTMLButtonElement>('button[aria-label="Страница 2"]')?.click()
    await flush()

    serve(many.slice(0, 4))
    await refetch()
    await flush()

    expect(rows()).toHaveLength(4)
  })

  it('reads the history again after a send from the form', async () => {
    await mount()
    serve([item(2, { title: 'Свежее' }), item(1)])
    const form = host?.querySelector<HTMLFormElement>('[data-testid="announcement-form"] form')
    for (const [selector, value] of [
      ['input', 'Свежее'],
      ['textarea', 'Текст'],
    ] as const) {
      const field = form?.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
      if (!field) throw new Error(`no ${selector}`)
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await flush()
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay button'))
      .find((button) => text(button) === 'Отправить')
      ?.click()
    await flush()

    expect(announcementsApi.sendConsoleAnnouncement).toHaveBeenCalledTimes(1)
    expect(rows().map(([title]) => title?.split(' / ')[0])).toEqual(['Свежее', 'Объявление 1'])
  })
})
