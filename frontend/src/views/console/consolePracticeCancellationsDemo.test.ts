// =============================================================================
// VELO Frontend -- the cancelled bookings of a demo build (FE-271, BE-257)
// =============================================================================
//
// The card under the roster and the Zoom attendance of a practice, and that a
// normal build shows none of it. Real Pinia + Pinia Colada and a memory router;
// the data layers are mocked and so are the role's levels. The rest of the
// practice card is ConsolePracticeDetailView.test.ts and
// consolePracticeCardDemo.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { mockRoleLevels } from '@/composables/console/useConsoleAccess.testing'
import ConsolePracticeDetailView from '@/views/console/ConsolePracticeDetailView.vue'
import * as adminApi from '@/api/admin'
import * as cancellationsApi from '@/api/practiceCancellations'
import * as outcomesApi from '@/api/practiceOutcomes'
import { demoCancelledBookings } from '@/components/console/content/practiceCancellationsDemo'
import type { AdminPracticeDetailResponse } from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/content/CancelledBookings.vue'
import '@/components/console/content/PracticeOutcomesPanel.vue'
import '@/components/console/content/PracticeReviewsPanel.vue'
import '@/components/console/content/PracticeB2bMark.vue'

vi.mock('@/api/admin')
// The service kinds of the catalog (FE-396): this instance has none.
vi.mock('@/api/serviceKinds', () => ({
  getAdminServiceKinds: vi.fn(async () => ({ service_kinds: [] })),
  setPracticeServiceKind: vi.fn(),
}))
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})
vi.mock('@/api/adminPracticeExtras')
vi.mock('@/api/practiceCancellations')
vi.mock('@/api/practiceOutcomes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/practiceOutcomes')>()),
  getPracticeOutcomes: vi.fn(),
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => true,
}))

const detail = (over: Partial<AdminPracticeDetailResponse> = {}): AdminPracticeDetailResponse => ({
  id: 'p_1',
  title: 'Утренняя медитация',
  direction: null,
  master_name: 'Анна Лебедева',
  master_verified: true,
  scheduled_at: '2026-03-02T07:00:00Z',
  duration_minutes: 60,
  booked: 1,
  capacity: 15,
  status: 'upcoming',
  timezone: 'UTC',
  attended: 0,
  roster: [],
  ...over,
})

const CANCELLED: cancellationsApi.CancelledBooking = {
  booking_id: 'b_c1',
  user_id: 'u_c1',
  name: 'Павел Волков',
  avatar_url: null,
  status: 'cancelled',
  cancelled_at: '2026-03-01T18:05:00Z',
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

async function mount(): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/practices', name: 'console-practices', component: { render: () => null } },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push('/admin/practices/p_1')
  pinia = createPinia()
  setActivePinia(pinia)
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(ConsolePracticeDetailView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await vi.waitFor(() => expect(testid('about-when')).not.toBeNull())
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const testid = (id: string): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
const card = (): HTMLElement | null => testid('practice-cancelled')
const cells = (): string[] =>
  Array.from(
    card()?.querySelectorAll('[data-testid="console-table-row"] [role="cell"]') ?? [],
    text,
  )
const shown = (): Promise<void> =>
  vi.waitFor(() => expect(cells().join(' ')).toContain('Павел Волков'))

function openTab(label: string): void {
  Array.from(host?.querySelectorAll('[role="tab"]') ?? [])
    .find((el) => text(el).startsWith(label))
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

async function refetch(): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key: adminKeys.practiceCancellations('p_1') })
    .catch(() => {})
}

beforeEach(() => {
  toastError.mockReset()
  vi.mocked(adminApi.getAdminPracticeDetail).mockReset().mockResolvedValue(detail())
  vi.mocked(adminApi.getAdminZoomAttendance)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(cancellationsApi.getCancelledBookings).mockReset().mockResolvedValue([CANCELLED])
  vi.mocked(outcomesApi.getPracticeOutcomes)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no card of cancelled bookings and asks for none', async () => {
    await mount()

    expect(card()).toBeNull()
    openTab('Посещаемость Zoom')
    await vi.waitFor(() => expect(testid('zoom-loading')).not.toBeNull())
    expect(card()).toBeNull()
    expect(cancellationsApi.getCancelledBookings).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
  })

  it('lists who cancelled, the status and when, marked as demo data', async () => {
    await mount()
    await shown()

    expect(cells().slice(1, 2)).toEqual(['Отменена'])
    expect(cells()[2]).toMatch(/1 марта.*18:05/)
    expect(text(card())).toContain('Демо-данные')
    expect(cancellationsApi.getCancelledBookings).toHaveBeenCalledWith('p_1')
  })

  it('keeps the card under the Zoom attendance', async () => {
    await mount()
    await shown()

    openTab('Посещаемость Zoom')
    await vi.waitFor(() => expect(testid('zoom-loading')).not.toBeNull())
    expect(card()).not.toBeNull()
  })

  it('leaves a finished practice to its outcomes, and asks only for the Zoom tab', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(detail({ status: 'past' }))

    await mount()
    await vi.waitFor(() => expect(testid('outcomes-loading')).not.toBeNull())
    expect(card()).toBeNull()
    expect(cancellationsApi.getCancelledBookings).not.toHaveBeenCalled()

    openTab('Посещаемость Zoom')
    await shown()
  })

  it('says when nobody cancelled', async () => {
    vi.mocked(cancellationsApi.getCancelledBookings).mockResolvedValue([])

    await mount()

    await vi.waitFor(() => expect(text(card())).toContain('Отмен не было'))
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(cancellationsApi.getCancelledBookings).mockRejectedValueOnce(new Error('down'))

    await mount()
    await vi.waitFor(() => expect(text(card())).toContain('Не удалось загрузить отменённые брони'))
    expect(toastError).not.toHaveBeenCalled()

    Array.from(card()?.querySelectorAll('button') ?? [])
      .find((button) => text(button) === 'Повторить')
      ?.click()
    await shown()
  })

  it('keeps the rows when a refetch fails, and says so once', async () => {
    await mount()
    await shown()
    vi.mocked(cancellationsApi.getCancelledBookings).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(cells().join(' ')).toContain('Павел Волков')
  })
})

describe('the invented cancellations', () => {
  const HOUR = 3_600_000

  it('came before the start of a finished practice', async () => {
    const rows = await demoCancelledBookings('p_1')

    const start = Date.parse('2026-03-02T07:00:00Z')
    expect(rows.map((row) => (start - Date.parse(row.cancelled_at)) / HOUR)).toEqual([5, 53])
    expect(rows.map((row) => row.status)).toEqual(['cancelled', 'cancelled'])
  })

  it('came before now on a practice still ahead', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-02-01T00:00:00Z') })

    const rows = await demoCancelledBookings('p_1')

    expect(rows.every((row) => Date.parse(row.cancelled_at) < Date.now())).toBe(true)
  })
})
