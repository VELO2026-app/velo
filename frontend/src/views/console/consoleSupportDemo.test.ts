// =============================================================================
// VELO Frontend -- what a demo build adds to support (FE-271)
// =============================================================================
//
// Tab counts, the "mine" filter of the server, the person's panel, the answer
// times and the days of a month; a normal build shows none of them. Real Pinia
// + Pinia Colada and a real memory router; @/api/support and @/api/admin are
// the mocked boundary, the demo layer behind them is real.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsoleSupportView from '@/views/console/ConsoleSupportView.vue'
import * as supportApi from '@/api/support'
import * as extrasApi from '@/api/supportExtras'
import * as accessApi from '@/api/adminAccess'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { forgetDemoLookups } from '@/components/console/demo/lookups'
import type { AdminSupportTicket, SupportStats } from '@/api/support'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/demo/SupportMonthExtras.vue'
import '@/components/console/demo/TicketUserContext.vue'
import '@/components/console/requests/supportDemo'

vi.mock('@/api/support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/support')>()),
  listAdminTickets: vi.fn(),
  getAdminTicket: vi.fn(),
  getAdminSupportMessages: vi.fn(),
  getSupportStats: vi.fn(),
}))
// The real functions, spied on: a case can make one of them fail.
vi.mock('@/api/supportExtras', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/supportExtras')>()
  return {
    getSupportUserContext: vi.fn(real.getSupportUserContext),
    getSupportResponseFigures: vi.fn(real.getSupportResponseFigures),
  }
})
const getUsersList = vi.fn()
vi.mock('@/api/admin', () => ({
  getUsersList: (...args: unknown[]) => getUsersList(...args),
}))
const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/utils/console/options', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/console/options')>()),
  consoleHasPayments: () => options.payments,
}))
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref } = await import('vue')
  return { useMediaQuery: () => ref(false) }
})
const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { id: 'admin_me', timezone: 'Europe/Berlin' } }),
}))

const ticket = (over: Partial<AdminSupportTicket>): AdminSupportTicket => ({
  id: 't1',
  topic: 'technical',
  category: 'tech',
  status: 'open',
  created_at: '2026-12-01T10:00:00Z',
  status_changed_at: '2026-12-01T10:00:00Z',
  opener: { user_id: 'u1', name: 'Dana', avatar_url: null },
  claimed_by: null,
  history_thread_id: null,
  resolved_by: null,
  rating: null,
  ...over,
})

const FREE = ticket({})
const MINE = ticket({
  id: 't2',
  topic: 'payment',
  opener: { user_id: 'u2', name: 'Pavel', avatar_url: null },
  claimed_by: { user_id: 'admin_me', name: 'Me', avatar_url: null },
})

const stats = (over: Partial<SupportStats> = {}): SupportStats => ({
  period: { created_from: '', created_to: '' },
  categories: [],
  total: 4,
  spam: 0,
  resolvers: [],
  by_day: [
    { date: '2026-12-01', tickets: 1 },
    { date: '2026-12-02', tickets: 3 },
    { date: '2026-12-03', tickets: 0 },
  ],
  ...over,
})

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

async function mount(url = '/admin/support'): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/support', component: ConsoleSupportView }],
  })
  await router.push(url)
  pinia = createPinia()
  setActivePinia(pinia)
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(RouterView).use(createTestI18n()).use(pinia).use(PiniaColada, coladaOptions)
  app.use(router)
  app.mount(host)
}

const testid = (id: string): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null

const text = (id: string): string => testid(id)?.textContent?.trim() ?? ''

/** The lists asked of the server, without the page size. */
const asked = () =>
  vi.mocked(supportApi.listAdminTickets).mock.calls.map(([query]) => {
    const { limit: _limit, ...rest } = query ?? {}
    return rest
  })

beforeEach(() => {
  forgetDemoLookups()
  options.payments = true
  toastError.mockReset()
  vi.mocked(supportApi.listAdminTickets)
    .mockReset()
    .mockImplementation(async (query = {}) => {
      const open = query.claimedByMe ? [MINE] : [FREE, MINE]
      return { tickets: query.status && query.status !== 'open' ? [] : open, next_cursor: null }
    })
  vi.mocked(supportApi.getAdminTicket).mockReset().mockResolvedValue(FREE)
  vi.mocked(supportApi.getAdminSupportMessages)
    .mockReset()
    .mockResolvedValue({ messages: [], next_cursor: null })
  vi.mocked(supportApi.getSupportStats).mockReset().mockResolvedValue(stats())
  vi.mocked(extrasApi.getSupportUserContext).mockClear()
  vi.mocked(extrasApi.getSupportResponseFigures).mockClear()
  getUsersList.mockReset().mockResolvedValue({
    items: [{ id: 'u1', role: 'master' }],
    total: 1,
    limit: 100,
    offset: 0,
  })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no counts on the tabs and picks "mine" from the open pages', async () => {
    await mount('/admin/support?tab=mine')
    await vi.waitFor(() =>
      expect(host?.querySelectorAll('[data-testid="ticket-row"]')).toHaveLength(1),
    )
    expect(host?.textContent).not.toContain('Мои · ')
    expect(asked()).toEqual([{ status: 'open' }])
  })

  it('says "mine" is empty among the loaded tickets only', async () => {
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({ tickets: [FREE], next_cursor: null })
    await mount('/admin/support?tab=mine')
    await vi.waitFor(() => expect(host?.textContent).toContain('Среди загруженных'))
  })

  it('shows nothing about the person beyond the ticket', async () => {
    await mount()
    await vi.waitFor(() => expect(testid('ticket-aside')?.textContent).toContain('Dana'))
    expect(testid('ticket-user-context')).toBeNull()
    expect(getUsersList).not.toHaveBeenCalled()
  })

  it('shows neither answer times nor days in the statistics', async () => {
    await mount('/admin/support?tab=stats')
    await vi.waitFor(() => expect(testid('stats-tile-total')).not.toBeNull())
    expect(testid('stats-extras')).toBeNull()
    expect(testid('stats-by-day')).toBeNull()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('counts the tickets of every tab, the closed ones over all their statuses', async () => {
    const listed: Record<string, AdminSupportTicket[]> = {
      open: [FREE, MINE],
      resolved: [ticket({ id: 'c1' }), ticket({ id: 'c2' })],
      spam: [ticket({ id: 'c3' })],
    }
    vi.mocked(supportApi.listAdminTickets).mockImplementation(async (query = {}) => ({
      tickets: query.claimedByMe ? [MINE] : (listed[query.status ?? ''] ?? []),
      next_cursor: null,
    }))
    await mount()
    await vi.waitFor(() => {
      expect(host?.textContent).toContain('Открытые · 2')
      expect(host?.textContent).toContain('Мои · 1')
      expect(host?.textContent).toContain('Закрытые · 3')
    })
  })

  it('counts under the filters of the list', async () => {
    vi.mocked(supportApi.listAdminTickets).mockImplementation(async (query = {}) => ({
      tickets: query.categories ? [FREE] : [FREE, MINE],
      next_cursor: null,
    }))
    await mount('/admin/support?cat=tech')
    await vi.waitFor(() => {
      expect(host?.textContent).toContain('Открытые · 1')
      expect(host?.textContent).toContain('Мои · 1')
      // One ticket in each of the four closed statuses.
      expect(host?.textContent).toContain('Закрытые · 4')
    })
    // The lists and the counts name a status; the person's panel reads every appeal.
    const lists = asked().filter((query) => query.status)
    expect(lists.map((query) => query.categories?.join())).toEqual(lists.map(() => 'tech'))
  })

  it('counts again after a ticket changes hands or closes', async () => {
    await mount()
    await vi.waitFor(() => expect(host?.textContent).toContain('Открытые · 2'))
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({ tickets: [], next_cursor: null })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.supportTicketsAll() })
    await vi.waitFor(() => {
      expect(host?.textContent).toContain('Открытые · 0')
      expect(host?.textContent).toContain('Мои · 0')
    })
  })

  it('says there are more than one page of tickets', async () => {
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({ tickets: [FREE], next_cursor: 'c' })
    await mount()
    await vi.waitFor(() => expect(host?.textContent).toContain('Открытые · 1+'))
  })

  it('asks the server for the tickets held by this admin', async () => {
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({ tickets: [], next_cursor: null })
    await mount('/admin/support?tab=mine')
    await vi.waitFor(() => expect(host?.textContent).toContain('Ваших обращений нет'))
    expect(asked()).toContainEqual({ status: 'open', claimedByMe: true })
    // Only the count of the open tab asks the open ones without the filter; the list does not.
    expect(asked().filter((q) => q.status === 'open' && !q.claimedByMe)).toHaveLength(1)
  })

  it('tells about the person who wrote, marked as demo data', async () => {
    await mount()
    await vi.waitFor(() => expect(text('context-role')).toBe('Мастер'))
    expect(text('context-practices')).toMatch(/^\d+$/)
    expect(text('context-tickets')).toBe('1')
    expect(testid('context-paid')).not.toBeNull()
    expect(testid('context-demo-badge')).not.toBeNull()
  })

  it('reads the appeals and the role again on a return', async () => {
    await mount()
    await vi.waitFor(() => expect(text('context-tickets')).toBe('1'))
    const users = getUsersList.mock.calls.length
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({
      tickets: [FREE, ticket({ id: 't9' })],
      next_cursor: null,
    })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.supportUserContext('u1') })
    await vi.waitFor(() => expect(text('context-tickets')).toBe('2'))
    expect(getUsersList.mock.calls.length).toBeGreaterThan(users)
  })

  it('leaves payments out where the instance has none', async () => {
    options.payments = false
    await mount()
    await vi.waitFor(() => expect(testid('context-tickets')).not.toBeNull())
    expect(testid('context-paid')).toBeNull()
  })

  it('offers to read the person again after a failure', async () => {
    vi.mocked(extrasApi.getSupportUserContext).mockRejectedValueOnce(new Error('down'))
    await mount()
    await vi.waitFor(() => expect(testid('context-failed')).not.toBeNull())
    testid('context-failed')?.querySelector('button')?.click()
    await vi.waitFor(() => expect(text('context-role')).toBe('Мастер'))
  })

  it('keeps the person on screen when a refetch fails, and says so once', async () => {
    await mount()
    await vi.waitFor(() => expect(text('context-role')).toBe('Мастер'))
    vi.mocked(extrasApi.getSupportUserContext).mockRejectedValueOnce(new Error('down'))
    await useQueryCache(pinia)
      .invalidateQueries({ key: adminKeys.supportUserContext('u1') })
      // The refetch fails: that is the case.
      .catch(() => {})
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(text('context-role')).toBe('Мастер')
  })

  it('shows the answer times and the appeals of each day', async () => {
    await mount('/admin/support?tab=stats')
    await vi.waitFor(() => expect(text('stats-tile-within-day')).toMatch(/\d+%/))
    expect(text('stats-tile-first-response')).toMatch(/\d+ (мин|ч)/)
    expect(text('stats-tile-first-response')).toContain('Демо-данные')
    const days = Array.from(host?.querySelectorAll<HTMLElement>('[data-testid="stats-day"]') ?? [])
    expect(days.map((d) => d.title)).toEqual(['01.12: 1', '02.12: 3', '03.12: 0'])
    expect(days.map((d) => d.querySelector<HTMLElement>('i')?.style.height)).toEqual([
      `${(1 / 3) * 100}%`,
      '100%',
      '0%',
    ])
    expect(text('stats-day-max')).toBe('Больше всего за день: 3')
  })

  it('says a dash for a month without appeals and draws no days it was not given', async () => {
    vi.mocked(supportApi.getSupportStats).mockResolvedValue(stats({ total: 0, by_day: [] }))
    await mount('/admin/support?tab=stats')
    await vi.waitFor(() => expect(text('stats-tile-within-day')).toContain('—'))
    expect(text('stats-tile-first-response')).toContain('—')
    expect(testid('stats-by-day')).toBeNull()
  })

  it('offers to read the answer times again after a failure', async () => {
    vi.mocked(extrasApi.getSupportResponseFigures).mockRejectedValueOnce(new Error('down'))
    await mount('/admin/support?tab=stats')
    const retry = await vi.waitFor(() => {
      const button = testid('stats-tile-within-day')?.querySelector('button')
      expect(button).toBeTruthy()
      return button as HTMLButtonElement
    })
    retry.click()
    await vi.waitFor(() => expect(text('stats-tile-within-day')).toMatch(/\d+%/))
  })

  it('says a dash and no booking for a person who is not found and has none', async () => {
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({
      tickets: [ticket({ opener: { user_id: 'u3', name: 'Gone', avatar_url: null } })],
      next_cursor: null,
    })
    await mount()
    await vi.waitFor(() => expect(text('context-role')).toBe('—'))
    expect(text('context-next')).toBe('Нет записей')
  })

  it.each([
    ['admin', 'Админ'],
    ['user', 'Пользователь'],
  ])('names the role %s', async (role, label) => {
    getUsersList.mockResolvedValue({ items: [{ id: 'u1', role }], total: 1, limit: 100, offset: 0 })
    await mount()
    await vi.waitFor(() => expect(text('context-role')).toContain(label))
  })

  it('has no panel for a ticket without a person', async () => {
    vi.mocked(supportApi.listAdminTickets).mockResolvedValue({
      tickets: [ticket({ opener: null })],
      next_cursor: null,
    })
    await mount()
    await vi.waitFor(() => expect(testid('ticket-aside')?.textContent).toContain('Исполнитель'))
    expect(testid('ticket-user-context')).toBeNull()
  })

  it('draws a month of silent days flat', async () => {
    vi.mocked(supportApi.getSupportStats).mockResolvedValue(
      stats({ total: 0, by_day: [{ date: '2026-12-01', tickets: 0 }] }),
    )
    await mount('/admin/support?tab=stats')
    await vi.waitFor(() => expect(testid('stats-day')).not.toBeNull())
    expect(testid('stats-day')?.querySelector<HTMLElement>('i')?.style.height).toBe('0%')
    expect(text('stats-day-max')).toBe('Больше всего за день: 0')
  })
})

// FE-371: money on a ticket is Finance's, and a role that only views Support
// reads the conversation.
describe('a demo build, by the role', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('shows no payments to a role without Finance', async () => {
    mockRoleLevels({ finance: 'none' })
    await mount()
    await roleLevelsReceived()
    await vi.waitFor(() => expect(testid('context-tickets')).not.toBeNull())

    expect(testid('context-paid')).toBeNull()
  })

  it('shows no payments while the levels are unknown', async () => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))
    await mount()
    await vi.waitFor(() => expect(testid('context-tickets')).not.toBeNull())

    expect(testid('context-paid')).toBeNull()
  })

  it.each([
    { level: 'manage', held: FREE, notice: true, composer: false },
    { level: 'manage', held: MINE, notice: false, composer: true },
    { level: 'view', held: FREE, notice: false, composer: false },
    { level: 'view', held: MINE, notice: false, composer: false },
  ] as const)(
    'at Support "$level" offers the actions of ticket $held.id',
    async ({ level, held, notice, composer }) => {
      mockRoleLevels({ support: level })
      vi.mocked(supportApi.listAdminTickets).mockResolvedValue({
        tickets: [held],
        next_cursor: null,
      })
      vi.mocked(supportApi.getAdminTicket).mockResolvedValue(held)
      // A message whose translation failed and may be asked again.
      vi.mocked(supportApi.getAdminSupportMessages).mockResolvedValue({
        messages: [
          {
            id: 'm1',
            thread_id: held.id,
            sender: held.opener?.user_id ?? 'u1',
            body: 'Hello',
            original: 'Hello',
            translation: {
              locale: 'ru',
              state: 'impossible',
              source_locale: 'en',
              retryable: true,
            },
            created_at: '2026-12-01T10:00:00Z',
          },
        ],
        next_cursor: null,
      })
      await mount()
      await roleLevelsReceived()
      await vi.waitFor(() => expect(testid('ticket-aside')).not.toBeNull())
      await vi.waitFor(() => expect(host?.textContent).toContain('Ошибка перевода'))

      const retry = Array.from(host?.querySelectorAll('button') ?? []).some(
        (b) => b.textContent?.trim() === 'Повторить',
      )
      expect(retry).toBe(level === 'manage')
      expect(testid('view-only') !== null).toBe(level === 'view')
      expect(host?.querySelector('.ticket-detail__actions') !== null).toBe(level === 'manage')
      expect(testid('claim-notice') !== null).toBe(notice)
      expect(host?.querySelector('textarea') !== null).toBe(composer)
    },
  )
})
