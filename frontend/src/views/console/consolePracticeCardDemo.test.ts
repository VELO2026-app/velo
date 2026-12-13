// =============================================================================
// VELO Frontend -- price, client, reviews and "view" on a practice (FE-370)
// =============================================================================
//
// The practice card of a demo build, and that a normal build shows none of it.
// Real Pinia + Pinia Colada and a memory router; the data layers are mocked
// (@/api/admin, adminPracticeExtras) and so are the role's
// levels. The card as it was is ConsolePracticeDetailView.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache, type EntryKey } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import ConsolePracticeDetailView from '@/views/console/ConsolePracticeDetailView.vue'
import * as adminApi from '@/api/admin'
import * as accessApi from '@/api/adminAccess'
import * as extrasApi from '@/api/adminPracticeExtras'
import * as kindsApi from '@/api/serviceKinds'
import * as eventsApi from '@/api/financeEvents'
import type {
  AdminPracticeDetailResponse,
  AdminRosterEntry,
  PaginatedReviewsResponse,
  ReviewItem,
} from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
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
vi.mock('@/api/financeEvents')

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
  status: 'past',
  timezone: 'UTC',
  attended: 1,
  roster: [],
  outcome_counts: null,
  company_event: false,
  late_cancel_threshold_hours: 24,
  ...over,
})

const FACTS: extrasApi.PracticeExtras = {
  segment: 'b2b',
  price_cents: 50_000,
  currency: 'UAH',
}

const review = (n: number, over: Partial<ReviewItem> = {}): ReviewItem => ({
  user_id: `u${n}`,
  reviewer_name: `Reviewer ${n}`,
  avatar_url: null,
  rating: 'fire',
  comment: `Comment ${n}`,
  created_at: '2026-03-02T09:15:00Z',
  ...over,
})

/** Serve a list of reviews in the pages asked for. */
function serveReviews(items: ReviewItem[]): void {
  vi.mocked(extrasApi.getAdminPracticeReviews).mockImplementation(
    async (_id, limit, offset): Promise<PaginatedReviewsResponse> => ({
      items: items.slice(offset, offset + limit),
      total: items.length,
      limit,
      offset,
    }),
  )
}

const TWO = [review(1), review(2, { rating: 'low', comment: null })]
const MANY = Array.from({ length: 25 }, (_, i) => review(i + 1))

/** A booking whose session the system has decided: the roster then shows an outcome. */
const DECIDED: AdminRosterEntry = {
  booking_id: 'b1',
  user_id: 'u1',
  name: 'Павел Волков',
  avatar_url: null,
  status: 'no_show',
  outcome: 'no_show',
  outcome_decided_by: 'system',
  outcome_reason: null,
  billable: true,
  segment: 'b2c',
  company_name: null,
  cancelled_at: null,
  telegram_username: null,
}

/** The outcomes of a roster of DECIDED alone, as the API counts them (BE-339). */
const DECIDED_COUNTS: NonNullable<AdminPracticeDetailResponse['outcome_counts']> = {
  attended: 0,
  late_cancel: 0,
  no_show: 1,
  not_billable: 0,
  billable: 1,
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
const all = (selector: string): Element[] => Array.from(host?.querySelectorAll(selector) ?? [])
const tabs = (): string[] =>
  all('[aria-label="Разделы практики"] [role="tab"]').map((el) => text(el))
const reviews = (): string[] =>
  all('[data-testid="review"] .person-cell__name').map((el) => text(el))
const editButtons = (): Element[] => all('button[aria-label^="Исправить итог"]')

async function openReviews(): Promise<void> {
  await vi.waitFor(() => expect(tabs().some((label) => label.startsWith('Отзывы'))).toBe(true))
  all('[role="tab"]')
    .find((el) => text(el).startsWith('Отзывы'))
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

async function refetch(key: EntryKey): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key })
    .catch(() => {})
}

beforeEach(() => {
  toastError.mockReset()
  vi.mocked(adminApi.getAdminPracticeDetail).mockReset().mockResolvedValue(detail())
  vi.mocked(extrasApi.getPracticeExtras).mockReset().mockResolvedValue(FACTS)
  vi.mocked(extrasApi.getAdminPracticeReviews).mockReset()
  serveReviews(TWO)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('a normal build', () => {
  it('has no client, price or reviews and asks for none', async () => {
    await mount()

    expect(testid('about-client')).toBeNull()
    expect(testid('about-price')).toBeNull()
    expect(testid('about-demo-badge')).toBeNull()
    expect(testid('practice-view-only')).toBeNull()
    expect(tabs()).toEqual(['Участники · 0', 'Посещаемость Zoom'])
    expect(extrasApi.getPracticeExtras).not.toHaveBeenCalled()
    expect(extrasApi.getAdminPracticeReviews).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
  })

  describe('about the practice', () => {
    const client = () => vi.waitFor(() => expect(text(testid('about-client'))).toBe('B2B'))

    it('names the client and the price, marked as demo data', async () => {
      await mount()

      await client()
      await vi.waitFor(() => expect(text(testid('about-price'))).toContain('500,00'))
      expect(text(testid('about-demo-badge'))).toBe('Демо-данные')
      expect(extrasApi.getPracticeExtras).toHaveBeenCalledWith('p_1')
    })

    it('marks no company on a private session', async () => {
      vi.mocked(extrasApi.getPracticeExtras).mockResolvedValue({ ...FACTS, segment: 'b2c' })

      await mount()

      await vi.waitFor(() => expect(testid('about-price')).not.toBeNull())
      expect(testid('about-client')).toBeNull()
      expect(testid('about-demo-badge')).not.toBeNull()
    })

    it('keeps the price from a role without Finance', async () => {
      mockRoleLevels({ finance: 'none' })

      await mount()
      await roleLevelsReceived()

      await client()
      expect(testid('about-price')).toBeNull()
      expect(testid('about-demo-badge')).not.toBeNull()
    })

    it.each([
      ['asks', 'manage', 1],
      ['keeps', 'none', 0],
    ])(
      "%s an event's price and rate with Finance at %s (FE-388)",
      async (_verb, finance, reads) => {
        mockRoleLevels({ finance })
        vi.mocked(kindsApi.getAdminServiceKinds).mockResolvedValue({
          service_kinds: [
            {
              id: 'k_w',
              value: 'webinar',
              label: 'Вебинар',
              display_order: 0,
              is_active: true,
              billed_per_event: true,
            },
          ],
        })
        vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
          detail({ service_kind: 'webinar' }),
        )
        vi.mocked(eventsApi.getEventTerms)
          .mockReset()
          .mockReturnValue(new Promise(() => {}))

        await mount()
        await roleLevelsReceived()
        // The catalog is read once the kind has its name.
        await vi.waitFor(() => expect(text(testid('about-service-kind'))).toContain('Вебинар'))
        await vi.waitFor(() => expect(eventsApi.getEventTerms).toHaveBeenCalledTimes(reads))
      },
    )

    it('calls nothing demo data while nothing invented is on the card', async () => {
      mockRoleLevels({ finance: 'none' })
      vi.mocked(extrasApi.getPracticeExtras).mockResolvedValue({
        ...FACTS,
        segment: 'b2c',
      })

      await mount()
      await vi.waitFor(() => expect(tabs()).toContain('Отзывы · 2'))
      await roleLevelsReceived()

      expect(testid('about-client')).toBeNull()
      expect(testid('about-price')).toBeNull()
      expect(testid('about-demo-badge')).toBeNull()
    })

    it('shows no client and no price until the facts arrive', async () => {
      vi.mocked(extrasApi.getPracticeExtras).mockReturnValue(new Promise(() => {}))

      await mount()

      expect(testid('about-client')).toBeNull()
      expect(testid('about-price')).toBeNull()
      expect(testid('about-demo-badge')).toBeNull()
    })

    it('tells a failed refetch and keeps what is shown', async () => {
      await mount()
      await vi.waitFor(() => expect(testid('about-price')).not.toBeNull())
      vi.mocked(extrasApi.getPracticeExtras).mockRejectedValue(new Error('down'))

      await refetch(adminKeys.practiceExtras('p_1'))

      await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      expect(text(testid('about-price'))).toContain('500,00')
    })
  })

  describe('reviews', () => {
    it('counts them on the tab and lists who, how and what, marked as demo data', async () => {
      await mount()
      await vi.waitFor(() =>
        expect(tabs()).toEqual(['Участники · 0', 'Посещаемость Zoom', 'Отзывы · 2']),
      )

      await openReviews()

      await vi.waitFor(() => expect(reviews()).toEqual(['Reviewer 1', 'Reviewer 2']))
      const [first, second] = all('[data-testid="review"]')
      expect(text(first)).toContain('Огонь')
      expect(text(first)).toContain('Comment 1')
      expect(text(first)).toContain('09:15')
      expect(text(second)).toContain('Не очень')
      expect(second?.querySelector('.reviews__comment')).toBeNull()
      expect(text(testid('practice-demo-badge'))).toBe('Демо-данные')
      expect(extrasApi.getAdminPracticeReviews).toHaveBeenCalledWith('p_1', 20, 0)
    })

    it('are not offered on a practice still ahead', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(detail({ status: 'upcoming' }))

      await mount()

      await vi.waitFor(() => expect(text(testid('about-client'))).toBe('B2B'))
      expect(tabs()).toEqual(['Участники · 0', 'Посещаемость Zoom'])
      expect(extrasApi.getAdminPracticeReviews).not.toHaveBeenCalled()
    })

    it('say there are none', async () => {
      serveReviews([])
      await mount()

      await openReviews()

      await vi.waitFor(() => expect(text(testid('reviews-empty'))).toBe('Отзывов пока нет'))
      expect(tabs()).toContain('Отзывы · 0')
    })

    it('page through, the count staying on the tab', async () => {
      serveReviews(MANY)
      await mount()
      await openReviews()
      await vi.waitFor(() => expect(reviews()).toHaveLength(20))

      vi.mocked(extrasApi.getAdminPracticeReviews).mockReturnValueOnce(new Promise(() => {}))
      host?.querySelector<HTMLButtonElement>('button[aria-label="Страница 2"]')?.click()

      await vi.waitFor(() => expect(testid('reviews-loading')).not.toBeNull())
      expect(extrasApi.getAdminPracticeReviews).toHaveBeenLastCalledWith('p_1', 20, 20)
      expect(tabs()).toContain('Отзывы · 25')
    })

    it('go to the last page when the one shown is gone', async () => {
      serveReviews(MANY)
      await mount()
      await openReviews()
      await vi.waitFor(() => expect(reviews()).toHaveLength(20))
      host?.querySelector<HTMLButtonElement>('button[aria-label="Страница 2"]')?.click()
      await vi.waitFor(() => expect(reviews()).toHaveLength(5))

      serveReviews(TWO)
      await refetch(adminKeys.practiceReviews('p_1', 2))

      await vi.waitFor(() => expect(reviews()).toEqual(['Reviewer 1', 'Reviewer 2']))
    })

    it('show an error with Retry when they cannot be read', async () => {
      vi.mocked(extrasApi.getAdminPracticeReviews).mockRejectedValue(new Error('down'))
      await mount()
      await openReviews()
      await vi.waitFor(() =>
        expect(text(testid('practice-reviews'))).toContain('Не удалось загрузить отзывы'),
      )
      expect(tabs()).toContain('Отзывы')

      serveReviews(TWO)
      Array.from(testid('practice-reviews')?.querySelectorAll('button') ?? [])
        .find((el) => text(el) === 'Повторить')
        ?.click()

      await vi.waitFor(() => expect(reviews()).toEqual(['Reviewer 1', 'Reviewer 2']))
    })

    it('ask again on a return to the app and tell a failure over what is shown', async () => {
      await mount()
      await openReviews()
      await vi.waitFor(() => expect(reviews()).toHaveLength(2))
      serveReviews([review(3), ...TWO])
      await refetch(adminKeys.practiceReviews('p_1', 1))
      await vi.waitFor(() => expect(reviews()).toHaveLength(3))

      vi.mocked(extrasApi.getAdminPracticeReviews).mockRejectedValue(new Error('down'))
      await refetch(adminKeys.practiceReviews('p_1', 1))

      await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      expect(reviews()).toHaveLength(3)
    })
  })

  describe('a role that only views the practices', () => {
    it('corrects no outcome, and the title says so', async () => {
      mockRoleLevels({ practices: 'view' })
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ roster: [DECIDED], outcome_counts: DECIDED_COUNTS }),
      )

      await mount()
      await roleLevelsReceived()

      await vi.waitFor(() => expect(testid('practice-roster')).not.toBeNull())
      await vi.waitFor(() => expect(editButtons()).toEqual([]))
      expect(text(testid('practice-view-only'))).toBe('Только просмотр')
      expect(text(testid('practice-roster'))).toContain('Павел Волков')
      expect(text(testid('outcome-badge'))).toBe('Неявка')
    })

    it('reads the practice kind without the control to change it (FE-396)', async () => {
      vi.mocked(kindsApi.getAdminServiceKinds).mockResolvedValue({
        service_kinds: [
          {
            id: 'k_w',
            value: 'webinar',
            label: 'Вебинар',
            display_order: 1,
            is_active: true,
            billed_per_event: false,
          },
          {
            id: 'k_c',
            value: 'consultation',
            label: 'Консультация',
            display_order: 2,
            is_active: true,
            billed_per_event: false,
          },
        ],
      })
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ service_kind: 'webinar' }),
      )
      mockRoleLevels({ practices: 'view' })
      await mount()
      await roleLevelsReceived()

      await vi.waitFor(() => expect(testid('about-service-kind')).not.toBeNull())
      expect(testid('about-service-kind')?.querySelector('select')).toBeNull()
      expect(text(testid('about-service-kind'))).toBe('Вебинар')
    })

    it('says nothing where there is nothing to correct', async () => {
      mockRoleLevels({ practices: 'view' })
      await mount()
      await roleLevelsReceived()

      await openReviews()

      await vi.waitFor(() => expect(reviews()).toHaveLength(2))
      expect(testid('practice-view-only')).toBeNull()
    })

    it('says nothing on the participants while no outcome is decided', async () => {
      mockRoleLevels({ practices: 'view' })
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({
          roster: [
            { ...DECIDED, outcome: null, outcome_decided_by: null, billable: null, segment: null },
          ],
        }),
      )
      await mount()
      await roleLevelsReceived()

      await vi.waitFor(() => expect(text(testid('practice-roster'))).toContain('Павел Волков'))
      expect(testid('practice-view-only')).toBeNull()
    })

    it('a role that manages them has the buttons and no mark', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ roster: [DECIDED], outcome_counts: DECIDED_COUNTS }),
      )
      await mount()
      await roleLevelsReceived()

      await vi.waitFor(() => expect(editButtons()).toHaveLength(1))
      expect(testid('practice-view-only')).toBeNull()
    })

    it('closes an open correction when the right to correct goes', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ roster: [DECIDED], outcome_counts: DECIDED_COUNTS }),
      )
      await mount()
      await vi.waitFor(() => expect(editButtons()).toHaveLength(1))
      editButtons()[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      const dialog = () =>
        document.body.querySelector(
          '.v-modal__overlay:not(.v-modal-leave-active) .correction__title',
        )
      await vi.waitFor(() => expect(dialog()).not.toBeNull())

      vi.mocked(accessApi.getMyAdminAccess).mockResolvedValue({
        role: { id: 'r1', name: 'Role one', is_owner: false },
        access: { practices: 'view' } as never,
      })
      await refetch(adminKeys.myAccess())

      await vi.waitFor(() => expect(dialog()).toBeNull())
      expect(editButtons()).toEqual([])
    })
  })
})
