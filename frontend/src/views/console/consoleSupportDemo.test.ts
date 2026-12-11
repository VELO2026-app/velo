// =============================================================================
// VELO Frontend -- what a demo build adds to support (FE-271)
// =============================================================================
//
// The answer times (BE-260) and the days of a month; a normal build shows
// none of them. The tab totals and the person's panel are the API's now and
// are tested with the screen (ConsoleSupportView.test.ts); here the panel is
// read under the demo role levels. Real Pinia + Pinia Colada and a real memory
// router; @/api/support and @/api/admin are the mocked boundary, the demo layer
// behind them is real.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleSupportView from '@/views/console/ConsoleSupportView.vue'
import * as supportApi from '@/api/support'
import * as extrasApi from '@/api/supportExtras'
import * as accessApi from '@/api/adminAccess'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import type {
  AdminSupportTicket,
  AdminSupportTicketDetail,
  AdminSupportTicketList,
  SupportOpenerContext,
  SupportStats,
} from '@/api/support'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/demo/SupportMonthExtras.vue'
import '@/components/console/requests/supportDemo'

vi.mock('@/api/support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/support')>()),
  listAdminTickets: vi.fn(),
  getAdminTicket: vi.fn(),
  getSupportTabCounts: vi.fn(),
  getAdminSupportMessages: vi.fn(),
  getSupportStats: vi.fn(),
}))
// The real function, spied on: a case can make it fail.
vi.mock('@/api/supportExtras', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/supportExtras')>()
  return { getSupportResponseFigures: vi.fn(real.getSupportResponseFigures) }
})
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
const COUNTS = { open: 2, mine: 1, closed: 0 }
/** A page of the list as the API answers it. */
const page = (tickets: AdminSupportTicket[]): AdminSupportTicketList => ({
  tickets,
  next_cursor: null,
  counts: COUNTS,
})

const CONTEXT: SupportOpenerContext = {
  role: 'master',
  practices_count: 7,
  next_practice_at: null,
  paid_cents: 123400,
  currency: 'eur',
  tickets_count: 1,
}
/** One ticket as its own read answers it. */
const detail = (held: AdminSupportTicket): AdminSupportTicketDetail => ({
  ...held,
  opener_context: CONTEXT,
})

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

beforeEach(() => {
  options.payments = true
  toastError.mockReset()
  vi.mocked(supportApi.listAdminTickets)
    .mockReset()
    .mockImplementation(async (query = {}) => {
      const open = query.claimedByMe ? [MINE] : [FREE, MINE]
      return page(query.status && query.status !== 'open' ? [] : open)
    })
  vi.mocked(supportApi.getSupportTabCounts).mockReset().mockResolvedValue(COUNTS)
  vi.mocked(supportApi.getAdminTicket).mockReset().mockResolvedValue(detail(FREE))
  vi.mocked(supportApi.getAdminSupportMessages)
    .mockReset()
    .mockResolvedValue({ messages: [], next_cursor: null })
  vi.mocked(supportApi.getSupportStats).mockReset().mockResolvedValue(stats())
  vi.mocked(extrasApi.getSupportResponseFigures).mockClear()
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

  it('shows the payments to a role with Finance', async () => {
    mockRoleLevels({ finance: 'view' })
    await mount()
    await roleLevelsReceived()
    await vi.waitFor(() => expect(testid('context-paid')).not.toBeNull())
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
      vi.mocked(supportApi.listAdminTickets).mockResolvedValue(page([held]))
      vi.mocked(supportApi.getAdminTicket).mockResolvedValue(detail(held))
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
