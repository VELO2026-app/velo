// =============================================================================
// VELO Frontend -- ConsolePracticeDetailView screen tests (FE-262, slice 3)
// =============================================================================
//
// Two Colada queries over @/api/admin (getAdminPracticeDetail, and
// getAdminAttendance once the attendance tab is opened). The screen mounts with
// a real router (web history: the way back reads `history.state.back`; the
// practice id is a route param), a real Pinia and Colada. The clock is frozen: dates in the fixtures sit far from
// "today", so no relative day label can appear.
//
// The booking outcomes (FE-358) come with the practice answer, counted there
// (BE-339) as the tiles show them, with the late-cancel threshold of the
// payment rule; the correction of one is the third request (@/api/admin
// correctBookingOutcome).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import i18n from '@/locales'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createRouter, createWebHistory, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache, type EntryKey } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsolePracticeDetailView from '@/views/console/ConsolePracticeDetailView.vue'
import * as adminApi from '@/api/admin'
import * as kindsApi from '@/api/serviceKinds'
import * as eventsApi from '@/api/financeEvents'
import * as actsApi from '@/api/adminPracticeActs'
import * as financeApi from '@/api/financePrices'
import * as taxonomyApi from '@/api/taxonomy'
import { useAuthStore } from '@/stores/auth'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { ApiResponseError } from '@/api/client'
import type {
  AdminPracticeDetailResponse,
  AdminRosterEntry,
  GroupListResponse,
  LateChangeItem,
  PracticeResponse,
} from '@/api/types'

vi.mock('@/api/admin')
// The kinds of the catalog (FE-396); the practice's own and the admin's change of it.
vi.mock('@/api/serviceKinds')
// The card of an event's terms (PracticeEventTermsCard.test.ts) reads this one.
vi.mock('@/api/financeEvents')
// The practice's whole record and what an admin does with it (FE-492); the edit
// form also reads the instance's settings and the admin's default price.
vi.mock('@/api/adminPracticeActs')
vi.mock('@/api/settings', async () => {
  const { appSettings } = await import('@/utils/appSettings')
  return { getAppSettings: vi.fn(async () => ({ ...appSettings() })) }
})
vi.mock('@/api/financePrices', () => ({
  getFinancePrices: vi.fn(async () => ({ default_practice_price: { current: null } })),
}))
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})

// The instance options: the attendance of a call is the option stream's.
const options = vi.hoisted(() => ({ stream: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'stream' ? options.stream : true),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: toastSuccess }),
}))

// The window width classes (composables/useConsoleWidth.ts):
// happy-dom is 1024 px wide, so the test sets them. Default: the wide layout.
const width = vi.hoisted(() => ({ narrow: false, medium: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow), medium: ref(width.medium) }) }
})

const NOW = new Date('2026-11-24T10:00:00Z')

function entry(overrides: Partial<AdminRosterEntry>): AdminRosterEntry {
  // BE-245: a roster entry carries its booking and the session's outcome.
  return {
    booking_id: `b_${overrides.user_id ?? 'u_1'}`,
    user_id: 'u_1',
    name: 'Участник',
    avatar_url: null,
    status: 'confirmed',
    outcome: null,
    outcome_decided_by: null,
    outcome_reason: null,
    billable: null,
    segment: null,
    company_name: null,
    cancelled_at: null,
    telegram_username: null,
    ...overrides,
  }
}

/** A finished practice: one participant per booking status, and one status nobody knows. */
const ROSTER: AdminRosterEntry[] = [
  entry({ user_id: 'u_att', name: 'Ксения Морозова', status: 'attended' }),
  entry({ user_id: 'u_no', name: 'Никита Белов', status: 'no_show' }),
  entry({ user_id: 'u_conf', name: 'Юлия Титова', status: 'confirmed' }),
  entry({ user_id: 'u_pend', name: 'Павел Волков', status: 'pending' }),
  entry({ user_id: 'u_odd', name: 'Роман Акулов', status: 'refunded' }),
]

function detail(overrides: Partial<AdminPracticeDetailResponse> = {}): AdminPracticeDetailResponse {
  return {
    id: 'p_1',
    title: 'Утренняя медитация',
    direction: 'meditation',
    master_name: 'Анна Лебедева',
    master_verified: true,
    scheduled_at: '2026-03-02T07:00:00Z',
    duration_minutes: 60,
    booked: 5,
    capacity: 15,
    status: 'past',
    timezone: 'Europe/Moscow',
    attended: 1,
    roster: ROSTER,
    outcome_counts: null,
    company_event: false,
    late_cancel_threshold_hours: 24,
    late_changes: [],
    ...overrides,
  }
}

/** The practice's whole record: a scheduled public one, a week ahead. */
function recordOf(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p_1',
    master_id: 'u_master',
    master_name: 'Анна Лебедева',
    master_methods: ['meditation'],
    practice_type: 'live',
    status: 'scheduled',
    title: 'Утренняя медитация',
    description: null,
    scheduled_at: '2026-12-01T07:00:00Z',
    duration_minutes: 60,
    timezone: 'Europe/Moscow',
    max_participants: 15,
    current_participants: 0,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    direction: 'meditation',
    audience_kind: 'public',
    audience_group_names: [],
    school_id: null,
    addressee_user_id: null,
    created_at: '2026-11-01T07:00:00Z',
    updated_at: null,
    currency: 'PLN',
    ...overrides,
  }
}

/**
 * The master's groups as the admin's route lists them (BE-404): the two every
 * master has, the master's own (`g_1`, `g_2`, ...) between them. The own
 * groups are as many as the names given.
 */
function groupsOf(...own: string[]): GroupListResponse {
  return {
    items: [
      { id: 'students', kind: 'students', name: 'Ученики', members_count: 4 },
      ...own.map((name, i) => ({
        id: `g_${i + 1}`,
        kind: 'custom' as const,
        name,
        members_count: 2,
      })),
      { id: 'deleted', kind: 'deleted', name: 'Удалённые', members_count: 1 },
    ],
  }
}

function attendanceAnswer(
  overrides: Partial<adminApi.AdminAttendanceResponse> = {},
): adminApi.AdminAttendanceResponse {
  return {
    practice_id: 'p_1',
    meetings: [
      {
        generation: 1,
        connection: 'main',
        connector: 'c',
        status: 'active',
        last_sync_error: null,
      },
    ],
    report_ingested: true,
    bookings: [
      {
        booking_id: 'b_1',
        user_id: 'u_att',
        user_name: 'Ксения Морозова',
        status: 'attended',
        minutes_present: 58,
        attendance_decided_via: 'service_report',
      },
      {
        booking_id: 'b_2',
        user_id: 'u_no',
        user_name: 'Никита Белов',
        status: 'no_show',
        minutes_present: null,
        attendance_decided_via: 'legacy_proxy',
      },
    ],
    unmatched: [
      {
        presence_id: 's_1',
        contact_email: 'guest@example.com',
        joined_at: '2026-03-02T07:02:00Z',
        left_at: '2026-03-02T07:12:00Z',
        duration_seconds: 600,
      },
      {
        presence_id: 's_2',
        contact_email: null,
        joined_at: null,
        left_at: null,
        duration_seconds: null,
      },
    ],
    unmatched_count: 2,
    ...overrides,
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let pinia: Pinia

/** Open the practice; `from` is a list address visited before it (the way the admin came). */
async function mount(from?: string): Promise<HTMLElement> {
  window.history.replaceState(null, '', '/')
  router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/admin/practices', name: 'console-practices', component: { render: () => null } },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  if (from !== undefined) await router.push(from)
  await router.push('/admin/practices/p_1')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsolePracticeDetailView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
  return host
}

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function statValues(): Record<string, string> {
  return Object.fromEntries(
    Array.from(host?.querySelectorAll('.console-stat') ?? []).map((el) => [
      el.querySelector('.console-stat__label')?.textContent?.trim() ?? '',
      el.querySelector('.console-stat__value')?.textContent?.trim() ?? '',
    ]),
  )
}
/** A table's rows as arrays of cell texts (an avatar's initials are not text of the cell). */
function tableRows(label: string): string[][] {
  const table = host?.querySelector(`[role="table"][aria-label="${label}"]`)
  return Array.from(table?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map((row) =>
    Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => {
      const copy = cell.cloneNode(true) as HTMLElement
      copy.querySelectorAll('.v-avatar').forEach((avatar) => avatar.remove())
      return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
    }),
  )
}
function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
    b.textContent?.trim().startsWith(text),
  )
}
async function openAttendanceTab(): Promise<void> {
  button('Посещаемость')?.click()
  await flush()
}
/** A background refetch of what is held under a key prefix, as a return to the app does. */
async function refetchInBackground(key: EntryKey): Promise<void> {
  useQueryCache(pinia)
    .invalidateQueries({ key })
    .catch(() => {})
  await flush()
}

beforeEach(() => {
  options.stream = true
  width.narrow = false
  width.medium = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(adminApi.getAdminPracticeDetail).mockReset().mockResolvedValue(detail())
  vi.mocked(adminApi.getAdminAttendance).mockReset().mockResolvedValue(attendanceAnswer())
  // An instance without service kinds, unless a test gives it some.
  vi.mocked(kindsApi.getAdminServiceKinds).mockReset().mockResolvedValue({ service_kinds: [] })
  vi.mocked(kindsApi.setPracticeServiceKind).mockReset()
  vi.mocked(eventsApi.getEventTerms).mockReset().mockResolvedValue({
    practice_id: 'p_1',
    company_id: 'c_1',
    price_cents: null,
    rate_cents: null,
    currency: 'PLN',
  })
  vi.mocked(adminApi.correctBookingOutcome).mockReset()
  // A finished practice has no acts, so the screen reads as it did without them.
  vi.mocked(actsApi.getAdminPracticeRecord)
    .mockReset()
    .mockResolvedValue(recordOf({ status: 'completed' }))
  vi.mocked(actsApi.editPracticeForMaster).mockReset()
  vi.mocked(actsApi.getMasterStudentsForAdmin)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 })
  // A new answer on every read, as the wire gives.
  vi.mocked(actsApi.getMasterGroupsForAdmin)
    .mockReset()
    .mockImplementation(async () => groupsOf('Утро', 'Вечер'))
  vi.mocked(actsApi.previewAudienceForMaster).mockReset()
  vi.mocked(actsApi.cancelPracticeForMaster).mockReset()
  vi.mocked(actsApi.deletePracticeForMaster).mockReset().mockResolvedValue()
  vi.mocked(actsApi.setPracticePriceForMaster).mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('ConsolePracticeDetailView', () => {
  it('a finished practice: figures, participants with their booking status, the practice data', async () => {
    await mount()

    expect(adminApi.getAdminPracticeDetail).toHaveBeenCalledWith('p_1')
    expect(host?.querySelector('h1')?.textContent).toBe('Утренняя медитация')
    expect(host?.querySelector('[data-testid="practice-state"]')?.textContent?.trim()).toBe(
      'Завершена',
    )
    expect(statValues()).toEqual({ Записано: '5', Был: '1', 'Не пришёл': '1' })
    expect(
      Array.from(host?.querySelectorAll('[role="tab"]') ?? []).map((el) => el.textContent?.trim()),
    ).toEqual(['Участники · 5', 'Посещаемость'])
    expect(tableRows('Участники практики')).toEqual([
      ['Ксения Морозова', 'Был'],
      ['Никита Белов', 'Не пришёл'],
      ['Юлия Титова', 'Записан'],
      ['Павел Волков', 'Ожидает'],
      // A status the screen does not know is shown as it came.
      ['Роман Акулов', 'refunded'],
    ])
    const about = Array.from(host?.querySelectorAll('.practice-detail__side dl > div') ?? []).map(
      (row) => [
        row.querySelector('dt')?.textContent?.trim(),
        row.querySelector('dd')?.textContent?.trim(),
      ],
    )
    expect(about).toEqual([
      ['Когда', '2 марта, 10:00'],
      ['Длительность', '60 мин'],
      ['Мастер', 'Анна Лебедева'],
      ['Направление', 'Медитация'],
      ['Мест', '15'],
    ])
  })

  it('a practice ahead: booked and free seats, no attendance figures', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ status: 'upcoming', booked: 4, capacity: 10, roster: ROSTER.slice(2, 4) }),
    )
    await mount()

    expect(host?.querySelector('[data-testid="practice-state"]')?.textContent?.trim()).toBe(
      'Предстоит',
    )
    expect(statValues()).toEqual({ Записано: '4', Свободно: '6' })
  })

  it('a first load shows the loader, then the participants (FE-260)', async () => {
    let answer!: (value: AdminPracticeDetailResponse) => void
    vi.mocked(adminApi.getAdminPracticeDetail).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    await mount()

    expect(host?.querySelector('[data-testid="practice-loading"]')).not.toBeNull()
    expect(host?.textContent).not.toContain('Пока никто не записался')

    answer(detail({ status: 'upcoming', booked: 0, capacity: null, roster: [] }))
    await flush()

    expect(host?.querySelector('[data-testid="practice-loading"]')).toBeNull()
    expect(host?.textContent).toContain('Пока никто не записался')
  })

  it('a practice with no seat limit: free seats are the infinity sign; an empty roster says so', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ status: 'upcoming', booked: 0, capacity: null, roster: [] }),
    )
    await mount()

    expect(statValues()).toEqual({ Записано: '0', Свободно: '∞' })
    expect(host?.textContent).toContain('Пока никто не записался')
  })

  it('a failed load shows the error and Retry recovers', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockRejectedValueOnce(
      new ApiResponseError(500, 'Сервер недоступен', 'server_error'),
    )
    await mount()

    expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
      'Не удалось загрузить практику',
    )
    expect(host?.querySelector('[role="table"]')).toBeNull()

    button('Повторить')?.click()
    await flush()

    expect(host?.querySelector('.v-empty__title')).toBeNull()
    expect(tableRows('Участники практики')).toHaveLength(5)
  })

  it('a 404 is "not found", with no Retry', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockRejectedValue(
      new ApiResponseError(404, 'Практика не найдена', 'not_found'),
    )
    await mount()

    expect(host?.querySelector('[data-testid="practice-not-found"]')).not.toBeNull()
    expect(host?.querySelector('.v-empty__title')?.textContent).toBe('Практика не найдена')
    expect(button('Повторить')).toBeUndefined()
  })

  describe('background refetch (a return to the app)', () => {
    it('keeps the practice on screen while it runs, then shows the fresh answer', async () => {
      await mount()

      let resolveFresh!: (value: AdminPracticeDetailResponse) => void
      vi.mocked(adminApi.getAdminPracticeDetail).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve
          }),
      )
      await refetchInBackground(adminKeys.practiceAll())

      expect(host?.querySelector('[data-testid="practice-loading"]')).toBeNull()
      expect(statValues()).toEqual({ Записано: '5', Был: '1', 'Не пришёл': '1' })

      resolveFresh(detail({ booked: 9, attended: 4, roster: ROSTER.slice(0, 2) }))
      await flush()
      expect(statValues()).toEqual({ Записано: '9', Был: '4', 'Не пришёл': '1' })
      expect(toastError).not.toHaveBeenCalled()
    })

    it('failing again and again is told once, until an answer arrives; the practice stays', async () => {
      await mount()
      vi.mocked(adminApi.getAdminPracticeDetail).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground(adminKeys.practiceAll())
      await refetchInBackground(adminKeys.practiceAll())

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практику')
      expect(tableRows('Участники практики')).toHaveLength(5)
      expect(host?.querySelector('.v-empty__title')).toBeNull()

      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(detail())
      await refetchInBackground(adminKeys.practiceAll())
      vi.mocked(adminApi.getAdminPracticeDetail).mockImplementation(() =>
        Promise.reject(new Error('down again')),
      )
      await refetchInBackground(adminKeys.practiceAll())

      expect(toastError).toHaveBeenCalledTimes(2)
    })

    it('a failed refetch over a practice shown is not "not found"', async () => {
      await mount()
      vi.mocked(adminApi.getAdminPracticeDetail).mockRejectedValue(
        new ApiResponseError(404, 'Практика не найдена', 'not_found'),
      )

      await refetchInBackground(adminKeys.practiceAll())

      expect(host?.querySelector('[data-testid="practice-not-found"]')).toBeNull()
      expect(tableRows('Участники практики')).toHaveLength(5)
    })
  })

  describe('late changes by the master (FE-519)', () => {
    const MOVED: LateChangeItem = {
      kind: 'moved',
      actor_id: 'u_master',
      actor_name: 'Анна Лебедева',
      starts_at: '2026-03-01T07:00:00Z',
      moved_to: '2026-03-02T07:00:00Z',
      bookings: 5,
      reason: 'Заболела.\nСогласовала с группой',
      created_at: '2026-02-28T19:30:00Z',
    }
    const CANCELLED: LateChangeItem = {
      ...MOVED,
      kind: 'cancelled',
      actor_id: 'u_curator',
      actor_name: 'Ольга Бондарь',
      starts_at: '2026-03-02T07:00:00Z',
      moved_to: null,
      reason: 'Нет света',
      created_at: '2026-03-02T05:00:00Z',
    }
    // The card's own words are the brands' (locales/brand-keys.json): the core
    // catalogs of the suite have none, so a word reads as its key's last part.
    const entries = (): string[][] | null => {
      const card = host?.querySelector('[data-testid="practice-late-changes"]')
      if (!card) return null
      return Array.from(card.querySelectorAll('li')).map((li) => [
        li.querySelector('.console-badge')?.textContent?.trim().split('.').pop() ?? '',
        ...Array.from(li.querySelectorAll('p')).map((p) => p.textContent?.trim() ?? ''),
      ])
    }

    it('name each action, its reason, who did it and when, in the zone of the practice', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ late_changes: [MOVED, CANCELLED] }),
      )
      await mount()

      expect(entries()).toEqual([
        [
          'moved',
          '1 марта, 10:00 → 2 марта, 10:00',
          'Заболела.\nСогласовала с группой',
          'Анна Лебедева · 28 февраля, 22:30',
        ],
        // A cancellation has no new start to tell.
        ['cancelled', 'Нет света', 'Ольга Бондарь · 2 марта, 08:00'],
      ])
    })

    it('have no card while there is none, and get it with a background refetch', async () => {
      await mount()
      expect(entries()).toBeNull()

      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ late_changes: [CANCELLED] }),
      )
      await refetchInBackground(adminKeys.practiceAll())

      expect(entries()).toHaveLength(1)
    })
  })

  describe('booking outcomes (FE-358)', () => {
    /** A finished practice whose sessions the system has decided: one late cancellation among them. */
    const DECIDED: AdminRosterEntry[] = [
      entry({
        booking_id: 'b_att',
        user_id: 'u_att',
        name: 'Ксения Морозова',
        status: 'attended',
        outcome: 'attended',
        outcome_decided_by: 'system',
        billable: true,
        segment: 'b2c',
      }),
      entry({
        booking_id: 'b_late',
        user_id: 'u_late',
        name: 'Павел Волков',
        status: 'cancelled',
        outcome: 'late_cancel',
        outcome_decided_by: 'admin',
        outcome_reason: 'Отменил за три часа',
        billable: true,
        segment: 'b2b',
        company_name: 'Северный ветер',
        cancelled_at: '2026-03-02T04:00:00Z',
      }),
    ]
    /** The roster above as the server counts it (BE-339). */
    const COUNTS = { attended: 1, late_cancel: 1, no_show: 0, not_billable: 0, billable: 2 }
    const decided = (over: Partial<AdminPracticeDetailResponse> = {}) =>
      detail({ booked: 1, attended: 1, roster: DECIDED, outcome_counts: COUNTS, ...over })
    const COUNT_TILES = {
      Проведена: '1',
      'Поздняя отмена': '1',
      Неявка: '0',
      'Не оплачивается': '0',
      Оплачиваемых: '2',
    }
    const rule = () =>
      Array.from(host?.querySelectorAll('.payment-rule p') ?? []).map((el) =>
        el.textContent?.trim(),
      )
    const demoBadge = () => host?.querySelector('[data-testid="practice-demo-badge"]') ?? null
    const viewOnly = () => host?.querySelector('[data-testid="practice-view-only"]') ?? null
    const outcomeColumn = () =>
      Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).some(
        (el) => el.textContent?.trim() === 'Итог сессии',
      )
    const tabLabels = () =>
      Array.from(host?.querySelectorAll('[aria-label="Разделы практики"] [role="tab"]') ?? []).map(
        (el) => el.textContent?.trim(),
      )

    it('are not on the card while the system has decided none: it is as it was', async () => {
      await mount()

      expect(outcomeColumn()).toBe(false)
      expect(host?.querySelector('button[aria-label^="Исправить итог"]')).toBeNull()
      expect(demoBadge()).toBeNull()
      expect(viewOnly()).toBeNull()
      expect(statValues()).toEqual({ Записано: '5', Был: '1', 'Не пришёл': '1' })
      expect(tableRows('Участники практики')).toHaveLength(5)
    })

    it('join the participants with the cancelled bookings, in a normal build, as real data', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(decided())
      await mount()

      expect(outcomeColumn()).toBe(true)
      expect(tableRows('Участники практики')).toEqual([
        // The lines of a stacked cell have no space between them in the markup.
        ['Ксения Морозова', 'ЧастныйB2C', 'ПроведенаОплачивается', '—', ''],
        [
          'Павел Волков',
          'Северный ветерB2B',
          'Поздняя отменаОплачиваетсяИсправлено администратором: Отменил за три часа',
          // The time of the cancellation, in the practice's time zone (Moscow).
          '2 марта, 07:00',
          '',
        ],
      ])
      expect(tabLabels()[0]).toBe('Участники · 2')
      expect(demoBadge()).toBeNull()
    })

    it('are counted on the tiles, which take the place of a finished practice’s booking figures', async () => {
      // Figures the server counted, not the two rows: the screen shows them as they came.
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        decided({
          outcome_counts: {
            attended: 11,
            late_cancel: 2,
            no_show: 1,
            not_billable: 3,
            billable: 14,
          },
        }),
      )
      await mount()

      expect(statValues()).toEqual({
        Проведена: '11',
        'Поздняя отмена': '2',
        Неявка: '1',
        'Не оплачивается': '3',
        Оплачиваемых: '14',
      })
    })

    it('tell the payment rule with the threshold of the answer', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        decided({ late_cancel_threshold_hours: 12 }),
      )
      await mount()

      expect(rule()).toEqual([
        'Оплачиваются сессии с итогом «Проведена», «Поздняя отмена» или «Неявка».',
        'Поздняя отмена — за 12 ч до начала и позже. Это действующая настройка.',
        'Итог ставит система, администратор может его исправить.',
      ])
    })

    it('are paid as a whole on an event for a company: no billable tile, no filter, the rule says so', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        decided({
          company_event: true,
          roster: DECIDED.map((e) => ({ ...e, billable: null })),
          outcome_counts: { ...COUNTS, billable: null },
        }),
      )
      await mount()

      const { Оплачиваемых: _, ...outcomes } = COUNT_TILES
      expect(statValues()).toEqual(outcomes)
      expect(host?.querySelector('[aria-label="Каких участников показать"]')).toBeNull()
      expect(rule()[0]).toContain('мероприятие для компании')
    })

    it('can be narrowed to the billable ones on a practice of clients', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(decided())
      await mount()

      expect(
        Array.from(
          host?.querySelectorAll('[aria-label="Каких участников показать"] [role="tab"]') ?? [],
        ).map((el) => el.textContent?.trim()),
      ).toEqual(['Все', 'Оплачиваемые', 'Не оплачиваются'])
    })

    it('are on a practice still ahead too, where its bookings were cancelled', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({
          status: 'upcoming',
          booked: 1,
          roster: [
            entry({ user_id: 'u_conf', name: 'Юлия Титова', status: 'confirmed' }),
            entry({
              booking_id: 'b_early',
              user_id: 'u_early',
              name: 'Роман Акулов',
              status: 'cancelled',
              outcome: 'not_billable',
              outcome_decided_by: 'system',
              billable: false,
              segment: 'b2c',
              cancelled_at: '2026-02-20T07:00:00Z',
            }),
          ],
          outcome_counts: {
            attended: 0,
            late_cancel: 0,
            no_show: 0,
            not_billable: 1,
            billable: 0,
          },
        }),
      )
      await mount()

      // Ahead: the booked and free seats stay, the counts of the decided join them.
      expect(statValues()).toEqual({
        Записано: '1',
        Свободно: '14',
        Проведена: '0',
        'Поздняя отмена': '0',
        Неявка: '0',
        'Не оплачивается': '1',
        Оплачиваемых: '0',
      })
      expect(tableRows('Участники практики')).toEqual([
        ['Юлия Титова', '—', 'ЗаписанИтога ещё нет', '—', ''],
        ['Роман Акулов', 'ЧастныйB2C', 'Не оплачивается', '20 февраля, 10:00', ''],
      ])
    })

    it('leave the attendance tab as it is, under the same tiles', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(decided())
      await mount()
      await openAttendanceTab()

      expect(outcomeColumn()).toBe(false)
      expect(statValues()).toEqual(COUNT_TILES)
    })

    it('a correction is sent for the booking and read back: the new outcome is on the card', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(decided())
      vi.mocked(adminApi.correctBookingOutcome).mockImplementation(async () => {
        vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
          decided({
            roster: [
              DECIDED[0] as AdminRosterEntry,
              {
                ...(DECIDED[1] as AdminRosterEntry),
                outcome: 'not_billable',
                outcome_reason: 'Предупредил заранее',
                billable: false,
              },
            ],
            outcome_counts: { ...COUNTS, late_cancel: 0, not_billable: 1, billable: 1 },
          }),
        )
        return {
          booking_id: 'b_late',
          outcome: 'not_billable',
          decided_by: 'admin',
          reason: 'Предупредил заранее',
        }
      })
      await mount()

      host
        ?.querySelector<HTMLButtonElement>('button[aria-label="Исправить итог: Павел Волков"]')
        ?.click()
      await flush()
      const dialog = Array.from(document.body.querySelectorAll('[role="dialog"]')).pop()
      const select = dialog?.querySelector('select')
      const reason = dialog?.querySelector('textarea')
      if (!select || !reason) throw new Error('no correction window')
      select.value = 'not_billable'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      reason.value = 'Предупредил заранее'
      reason.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
      dialog?.querySelector<HTMLButtonElement>('[data-testid="outcome-save"]')?.click()
      await flush()

      expect(adminApi.correctBookingOutcome).toHaveBeenCalledWith('b_late', {
        outcome: 'not_billable',
        reason: 'Предупредил заранее',
      })
      expect(tableRows('Участники практики')[1]?.[2]).toBe(
        'Не оплачиваетсяИсправлено администратором: Предупредил заранее',
      )
      // The tiles are the fresh answer's too.
      expect(statValues()).toEqual({
        ...COUNT_TILES,
        'Поздняя отмена': '0',
        'Не оплачивается': '1',
        Оплачиваемых: '1',
      })
    })
  })

  describe('"Back"', () => {
    it('returns to the list the admin came from, with its tab and page', async () => {
      await mount('/admin/practices?scope=all&page=3')

      button('К практикам')?.click()
      await flush()

      expect(router.currentRoute.value.name).toBe('console-practices')
      expect(router.currentRoute.value.query).toEqual({ scope: 'all', page: '3' })
    })

    it('after a deep link goes to the tab the practice belongs to', async () => {
      await mount()

      button('К практикам')?.click()
      await flush()

      expect(router.currentRoute.value.name).toBe('console-practices')
      expect(router.currentRoute.value.query).toEqual({ scope: 'past' })
    })
  })

  describe('attendance of the call', () => {
    it('has no tab on an instance without the option stream', async () => {
      options.stream = false
      await mount()

      const tabs = Array.from(host?.querySelectorAll('[role="tab"]') ?? []).map((tab) =>
        tab.textContent?.replace(/\s+/g, ' ').trim(),
      )
      expect(tabs).toEqual([expect.stringContaining('Участники')])
    })

    it('is asked only when its tab opens, then shows the meeting, the matches and the leftovers', async () => {
      await mount()
      expect(adminApi.getAdminAttendance).not.toHaveBeenCalled()

      await openAttendanceTab()

      expect(adminApi.getAdminAttendance).toHaveBeenCalledWith('p_1')
      expect(host?.querySelector('[data-testid="meeting-status"]')?.textContent?.trim()).toBe(
        'Активна',
      )
      expect(
        host?.querySelector('[data-testid="attendance-unmatched-count"]')?.textContent?.trim(),
      ).toBe('2')
      expect(host?.querySelector('[data-testid="meeting-last-error"]')).toBeNull()
      expect(tableRows('Посещаемость участников')).toEqual([
        ['Ксения Морозова', 'Был', '58 мин', 'По отчёту сервиса звонков'],
        ['Никита Белов', 'Не пришёл', '—', 'По входу и отметке'],
      ])
      expect(tableRows('Строки отчёта без участника')).toEqual([
        ['guest@example.com', '2 марта, 10:02', '2 марта, 10:12', '10 мин'],
        ['Почты нет', '—', '—', '—'],
      ])
      // The participants table gave way to this tab.
      expect(host?.querySelector('[aria-label="Участники практики"]')).toBeNull()
    })

    it('on a screen under 1400 px the tables drop their secondary columns', async () => {
      width.medium = true
      await mount()
      await openAttendanceTab()

      expect(tableRows('Посещаемость участников')).toEqual([
        ['Ксения Морозова', 'Был', '58 мин'],
        ['Никита Белов', 'Не пришёл', '—'],
      ])
      expect(tableRows('Строки отчёта без участника')).toEqual([
        ['guest@example.com', '2 марта, 10:02', '10 мин'],
        ['Почты нет', '—', '—'],
      ])
    })

    it('a practice that never asked for a meeting: one line that says so', async () => {
      vi.mocked(adminApi.getAdminAttendance).mockResolvedValue(
        attendanceAnswer({
          meetings: [],
          report_ingested: false,
          bookings: [],
          unmatched: [],
          unmatched_count: 0,
        }),
      )
      await mount()
      await openAttendanceTab()

      expect(host?.querySelector('[data-testid="meeting-status"]')?.textContent?.trim()).toBe(
        'Не создана',
      )
      expect(host?.querySelector('[data-testid="meeting-service"]')).toBeNull()
      expect(host?.textContent).toContain('Нет записей для сверки')
      // No leftovers: no table for them.
      expect(host?.querySelector('[aria-label="Строки отчёта без участника"]')).toBeNull()
    })

    it('a practice that was moved has a line for each meeting, with its service and its error', async () => {
      const meeting = (
        generation: number,
        connection: string | null,
        status: string,
        error: string | null,
      ) => ({
        generation,
        connection,
        connector: connection && 'c',
        status,
        last_sync_error: error,
      })
      vi.mocked(adminApi.getAdminAttendance).mockResolvedValue(
        attendanceAnswer({
          meetings: [
            meeting(1, 'main', 'moved', 'no answer'),
            meeting(2, 'reserve', 'create_failed', '429'),
            meeting(3, null, 'something_new', null),
          ],
        }),
      )
      await mount()
      await openAttendanceTab()

      const texts = (id: string) =>
        Array.from(host?.querySelectorAll(`[data-testid="${id}"]`) ?? []).map((el) =>
          el.textContent?.trim(),
        )
      expect(texts('meeting-status')).toEqual([
        'console.practices.detail.meeting.status.moved',
        'Ошибка создания',
        'something_new',
      ])
      expect(texts('meeting-service')).toEqual(['main', 'reserve'])
      expect(texts('meeting-last-error')).toEqual(['no answer', '429'])
    })

    it('a failed refetch over attendance shown keeps it and is told once', async () => {
      await mount()
      await openAttendanceTab()
      vi.mocked(adminApi.getAdminAttendance).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground(adminKeys.practiceAll())
      await refetchInBackground(adminKeys.practiceAll())

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить посещаемость')
      expect(host?.querySelector('[data-testid="meeting-status"]')).not.toBeNull()
    })

    it('a failed read is an error with Retry, not "no data"; the participants stay', async () => {
      vi.mocked(adminApi.getAdminAttendance).mockRejectedValueOnce(new Error('ECONNRESET'))
      await mount()
      await openAttendanceTab()

      expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
        'Не удалось загрузить посещаемость',
      )
      expect(host?.querySelector('[data-testid="meeting-status"]')).toBeNull()

      button('Повторить')?.click()
      await flush()
      expect(host?.querySelector('[data-testid="meeting-status"]')).not.toBeNull()

      button('Участники')?.click()
      await flush()
      expect(tableRows('Участники практики')).toHaveLength(5)
    })
  })
})

// FE-396 (BE-318): the service kind of the practice, and the kind each outcome snapshotted.
describe('ConsolePracticeDetailView: service kind', () => {
  const kind = (over: Partial<ServiceKindResponse>): ServiceKindResponse => ({
    id: 'k_0',
    value: 'kind',
    label: 'Вид',
    display_order: 0,
    is_active: true,
    billed_per_event: false,
    ...over,
  })
  const CONSULTATION = kind({ id: 'k_c', value: 'consultation', label: 'Консультация' })
  const WEBINAR = kind({ id: 'k_w', value: 'webinar', label: 'Вебинар', display_order: 2 })
  const TRAINING = kind({
    id: 'k_t',
    value: 'training',
    label: 'Тренинг',
    display_order: 3,
    is_active: false,
  })

  function serveKinds(...kinds: ServiceKindResponse[]): void {
    vi.mocked(kindsApi.getAdminServiceKinds).mockResolvedValue({ service_kinds: kinds })
  }
  const kindLine = (): HTMLElement | null =>
    host?.querySelector<HTMLElement>('[data-testid="about-service-kind"]') ?? null
  const kindSelect = (): HTMLSelectElement | null => kindLine()?.querySelector('select') ?? null
  // The kind an outcome snapshotted, as the roster says it under the outcome.
  const snapshotKinds = (): string[] =>
    Array.from(host?.querySelectorAll('[data-testid="roster-service-kind"]') ?? [], (el) =>
      (el.textContent ?? '').trim(),
    )
  const kindOptions = (): string[] =>
    Array.from(kindSelect()?.querySelectorAll('option:not([disabled])') ?? [], (o) =>
      (o.textContent ?? '').trim(),
    )
  async function pick(value: string): Promise<void> {
    const select = kindSelect()
    if (!select) throw new Error('no select')
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
  }

  // FE-388: an event for a company is a practice of a kind billed per event.
  describe('the terms of an event for a company', () => {
    const PER_EVENT = kind({ ...WEBINAR, billed_per_event: true })
    const termsCard = () => host?.querySelector('[data-testid="event-terms"]') ?? null
    const practiceOfKind = (value: string | null) =>
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(detail({ service_kind: value }))

    it('are on the card of a practice of a kind billed per event', async () => {
      serveKinds(CONSULTATION, PER_EVENT)
      practiceOfKind('webinar')

      await mount()

      expect(eventsApi.getEventTerms).toHaveBeenCalledExactlyOnceWith('p_1')
      expect(termsCard()).not.toBeNull()
    })

    it.each([
      ['a kind billed per booking', 'consultation'],
      ['no kind', null],
    ])('are not asked for a practice of %s', async (_name, value) => {
      serveKinds(CONSULTATION, PER_EVENT)
      practiceOfKind(value)

      await mount()

      expect(eventsApi.getEventTerms).not.toHaveBeenCalled()
      expect(termsCard()).toBeNull()
    })

    it('are not asked while the catalog is on its way', async () => {
      vi.mocked(kindsApi.getAdminServiceKinds).mockReturnValue(new Promise(() => {}))
      practiceOfKind('webinar')

      await mount()

      expect(eventsApi.getEventTerms).not.toHaveBeenCalled()
    })

    it('are not asked for a practice of no kind when the catalog cannot be read', async () => {
      vi.mocked(kindsApi.getAdminServiceKinds).mockRejectedValue(new Error('offline'))
      practiceOfKind(null)

      await mount()

      expect(eventsApi.getEventTerms).not.toHaveBeenCalled()
    })

    it('are asked of the server when the catalog cannot be read: its answer says', async () => {
      vi.mocked(kindsApi.getAdminServiceKinds).mockRejectedValue(new Error('offline'))
      practiceOfKind('webinar')

      await mount()

      expect(termsCard()).not.toBeNull()
    })
  })

  it('an instance without kinds shows no line for a practice that has none', async () => {
    await mount()

    expect(kindLine()).toBeNull()
  })

  it('the practice holds a kind and the catalog has active ones: a select with the active kinds, the held one picked', async () => {
    serveKinds(CONSULTATION, WEBINAR, TRAINING)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    await mount()

    expect(kindOptions()).toEqual(['Консультация', 'Вебинар'])
    expect(kindSelect()?.value).toBe('webinar')
  })

  it('a practice with no kind while the catalog has active ones offers the choice and sends nothing before it is made', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    await mount()

    expect(kindSelect()?.value).toBe('')
    expect(kindsApi.setPracticeServiceKind).not.toHaveBeenCalled()
  })

  it('a changed kind goes to the practice alone, is told, and the line shows what the refetch returned', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    vi.mocked(kindsApi.setPracticeServiceKind).mockImplementation(async (id, value) => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(detail({ service_kind: value }))
      return { practice_id: id, service_kind: value }
    })
    await mount()

    await pick('consultation')

    expect(kindsApi.setPracticeServiceKind).toHaveBeenCalledWith('p_1', 'consultation')
    expect(toastSuccess).toHaveBeenCalledWith('Вид услуги изменён')
    expect(kindSelect()?.value).toBe('consultation')
  })

  it('picking the kind the practice already holds sends nothing', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    await mount()

    await pick('webinar')

    expect(kindsApi.setPracticeServiceKind).not.toHaveBeenCalled()
  })

  it('a pick while the previous change is still on its way is not sent', async () => {
    const SEMINAR = kind({ id: 'k_s', value: 'seminar', label: 'Семинар', display_order: 4 })
    serveKinds(CONSULTATION, WEBINAR, SEMINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    let release: () => void = () => {}
    vi.mocked(kindsApi.setPracticeServiceKind).mockImplementation(
      (id, value) =>
        new Promise((resolve) => {
          release = () => resolve({ practice_id: id, service_kind: value })
        }),
    )
    await mount()

    await pick('consultation')
    await pick('seminar')

    expect(kindsApi.setPracticeServiceKind).toHaveBeenCalledTimes(1)
    release()
    await flush()
  })

  it('a refusal (the kind was switched off meanwhile) is told in words, the select stays on the held kind, the catalog is read again', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    vi.mocked(kindsApi.setPracticeServiceKind).mockRejectedValue(
      new ApiResponseError(400, 'not active', 'service_kind_not_active'),
    )
    await mount()
    const reads = vi.mocked(kindsApi.getAdminServiceKinds).mock.calls.length

    await pick('consultation')

    expect(toastError).toHaveBeenCalledWith('Этот вид услуги больше недоступен. Выберите другой.')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(kindSelect()?.value).toBe('webinar')
    expect(vi.mocked(kindsApi.getAdminServiceKinds).mock.calls.length).toBeGreaterThan(reads)
  })

  it('a held kind that is switched off stays in the select, marked, named by its label', async () => {
    serveKinds(CONSULTATION, TRAINING)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'training' }),
    )
    await mount()

    expect(kindOptions()).toEqual(['Консультация', 'Тренинг (отключён)'])
    expect(kindSelect()?.value).toBe('training')
  })

  it('no active kind in the catalog: the line names the held kind in words and offers no change', async () => {
    serveKinds(TRAINING)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'training' }),
    )
    await mount()

    expect(kindSelect()).toBeNull()
    expect(kindLine()?.textContent?.trim()).toBe('Тренинг')
  })

  /** An attended booking of a private person, as the server marks it (BE-339). */
  const ATTENDED = {
    user_id: 'u_att',
    name: 'Ксения Морозова',
    status: 'attended',
    outcome: 'attended',
    outcome_decided_by: 'system',
    billable: true,
    segment: 'b2c',
  } as const
  const ONE_ATTENDED = { attended: 1, late_cancel: 0, no_show: 0, not_billable: 0, billable: 1 }

  it('a catalog that cannot be read names no kind (a machine code is no name) and offers no control', async () => {
    vi.mocked(kindsApi.getAdminServiceKinds).mockRejectedValue(new Error('offline'))
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({
        service_kind: 'custom_1f2e3d4c',
        roster: [entry({ ...ATTENDED, outcome_service_kind: 'custom_1f2e3d4c' })],
        outcome_counts: ONE_ATTENDED,
      }),
    )
    await mount()

    expect(kindSelect()).toBeNull()
    expect(kindLine()?.textContent?.trim()).toBe('—')
    expect(snapshotKinds()).toEqual(['Вид услуги на момент итога: —'])
    expect(host?.textContent).not.toContain('custom_1f2e3d4c')
  })

  it('an outcome that carries a kind shows it, named from the catalog, with a note that it is a snapshot', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({
        service_kind: 'webinar',
        roster: [
          entry({ ...ATTENDED, outcome_service_kind: 'consultation' }),
          entry({ user_id: 'u_conf', name: 'Юлия Титова', status: 'confirmed' }),
        ],
        outcome_counts: ONE_ATTENDED,
      }),
    )
    await mount()

    // The booking still ahead has no outcome and so no kind; no column was added for it.
    expect(snapshotKinds()).toEqual(['Вид услуги на момент итога: Консультация'])
    expect(tableRows('Участники практики')).toEqual([
      [
        'Ксения Морозова',
        'ЧастныйB2C',
        'ПроведенаОплачиваетсяВид услуги на момент итога: Консультация',
        '—',
        '',
      ],
      ['Юлия Титова', '—', 'ЗаписанИтога ещё нет', '—', ''],
    ])
    expect(host?.querySelector('[data-testid="roster-snapshot-note"]')?.textContent).toContain(
      'записан на момент итога сессии',
    )
  })

  it('no outcome carries a kind: no kind under an outcome, no note', async () => {
    serveKinds(CONSULTATION)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ roster: [entry(ATTENDED)], outcome_counts: ONE_ATTENDED }),
    )
    await mount()

    expect(snapshotKinds()).toEqual([])
    expect(host?.querySelector('[data-testid="roster-snapshot-note"]')).toBeNull()
  })

  it('a role that only views the practices reads the kind and cannot change it', async () => {
    // The role's levels come with the demo build.
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ practices: 'view' })
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(kindSelect()).toBeNull()
    expect(kindLine()?.textContent?.trim()).toBe('Вебинар')
  })
})

describe('ConsolePracticeDetailView: edit, cancel, delete (FE-492)', () => {
  /** Serve the record, a new object on every read; a later change of it is what the next read answers. */
  function serveRecord(record: PracticeResponse): void {
    vi.mocked(actsApi.getAdminPracticeRecord).mockImplementation(async () => ({ ...record }))
  }
  function upcoming(): void {
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ status: 'upcoming', booked: 0, roster: [] }),
    )
  }
  const stateText = (): string | undefined =>
    host?.querySelector('[data-testid="practice-state"]')?.textContent?.trim()
  const act = (name: string): HTMLButtonElement | null =>
    host?.querySelector<HTMLButtonElement>(`[data-testid="practice-act-${name}"]`) ?? null
  const form = (): HTMLElement | null =>
    host?.querySelector<HTMLElement>('[data-testid="practice-edit"]') ?? null
  /** A button of an open dialog (teleported to the body), by its words. */
  function dialogButton(text: string): HTMLButtonElement | undefined {
    return Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay button'),
    ).find((b) => b.textContent?.trim() === text)
  }
  /** A radio of the form or of an open dialog, by its words. */
  function radio(root: ParentNode, text: string): HTMLElement | undefined {
    return Array.from(root.querySelectorAll<HTMLElement>('[role="radio"]')).find(
      (el) => el.textContent?.trim() === text,
    )
  }
  async function click(element: HTMLElement | null | undefined): Promise<void> {
    expect(element).toBeTruthy()
    element?.click()
    await flush()
  }
  /** The form a step expects to be open. */
  function openForm(): HTMLElement {
    const open = form()
    if (!open) throw new Error('the edit form is not open')
    return open
  }
  async function type(label: string, value: string): Promise<void> {
    const field = Array.from(form()?.querySelectorAll('label') ?? []).find(
      (l) => l.textContent?.trim() === label,
    )
    const input = field
      ? form()?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${field.htmlFor}`)
      : null
    expect(input).toBeTruthy()
    if (!input) return
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }
  const titleValue = (): string | undefined =>
    form()?.querySelector<HTMLInputElement>('input')?.value
  const save = (): Promise<void> =>
    click(host?.querySelector<HTMLElement>('[data-testid="practice-edit-save"]'))
  async function openEdit(): Promise<void> {
    await click(act('edit'))
    expect(form()).not.toBeNull()
  }

  it('a scheduled practice is edited or cancelled; the cancelled one says so and offers neither', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.cancelPracticeForMaster).mockImplementation(async () => {
      const cancelled = recordOf({ status: 'cancelled' })
      serveRecord(cancelled)
      return cancelled
    })
    await mount()
    expect(stateText()).toBe('Предстоит')
    expect(act('delete')).toBeNull()

    await click(act('cancel'))
    expect(actsApi.cancelPracticeForMaster).not.toHaveBeenCalled()
    await click(dialogButton('Отменить'))

    expect(actsApi.cancelPracticeForMaster).toHaveBeenCalledWith('p_1', 'this')
    expect(toastSuccess).toHaveBeenCalledWith('Практика отменена, возвраты выполнены')
    expect(stateText()).toBe('Отменена')
    expect(act('edit')).toBeNull()
    expect(act('cancel')).toBeNull()
    expect(statValues()).not.toHaveProperty('Свободно')
  })

  it('a series occurrence is cancelled alone or with every later one', async () => {
    upcoming()
    serveRecord(recordOf({ practice_type: 'series' }))
    vi.mocked(actsApi.cancelPracticeForMaster).mockResolvedValue(recordOf({ status: 'cancelled' }))
    await mount()

    await click(act('cancel'))
    await click(radio(document.body, 'Эту и будущие'))
    await click(dialogButton('Отменить'))

    expect(actsApi.cancelPracticeForMaster).toHaveBeenCalledWith('p_1', 'this_and_future')
  })

  it('a draft is edited or deleted, after a confirmation; the card goes back to the list', async () => {
    upcoming()
    serveRecord(recordOf({ status: 'draft' }))
    await mount('/admin/practices')
    expect(stateText()).toBe('Черновик')
    expect(act('cancel')).toBeNull()
    const reads = vi.mocked(actsApi.getAdminPracticeRecord).mock.calls.length
    const detailReads = vi.mocked(adminApi.getAdminPracticeDetail).mock.calls.length

    await click(act('delete'))
    expect(actsApi.deletePracticeForMaster).not.toHaveBeenCalled()
    await click(dialogButton('Удалить'))

    expect(actsApi.deletePracticeForMaster).toHaveBeenCalledWith('p_1')
    expect(toastSuccess).toHaveBeenCalledWith('Черновик удалён')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/admin/practices'))
    // The deleted practice is not asked for again.
    expect(vi.mocked(actsApi.getAdminPracticeRecord).mock.calls.length).toBe(reads)
    expect(vi.mocked(adminApi.getAdminPracticeDetail).mock.calls.length).toBe(detailReads)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a draft is not a finished practice, whatever its date says: no attendance figures', async () => {
    // The detail says "past" of a draft by its date; only the record says "draft".
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ status: 'past', booked: 0, attended: 0, roster: [] }),
    )
    serveRecord(recordOf({ status: 'draft', scheduled_at: '2026-03-02T07:00:00Z' }))
    await mount()

    expect(stateText()).toBe('Черновик')
    expect(statValues()).toEqual({ Записано: '0', Свободно: '15' })
  })

  it('deleting a draft after a deep link goes to the drafts of the list', async () => {
    upcoming()
    serveRecord(recordOf({ status: 'draft' }))
    await mount()

    await click(act('delete'))
    await click(dialogButton('Удалить'))

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-practices'))
    expect(router.currentRoute.value.query).toEqual({ scope: 'draft' })
  })

  it('a finished or a cancelled practice offers nothing', async () => {
    serveRecord(recordOf({ status: 'cancelled' }))
    await mount()

    expect(stateText()).toBe('Отменена')
    expect(act('edit')).toBeNull()
    expect(act('cancel')).toBeNull()
    expect(act('delete')).toBeNull()
  })

  it('the admin does not act on his own practice here, and is told where', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    useAuthStore(pinia).user = { id: 'u_master' } as never
    await flush()

    expect(act('edit')).toBeNull()
    expect(host?.querySelector('[data-testid="practice-own"]')?.textContent).toContain(
      'в режиме мастера',
    )
  })

  it('a role that only views the practices reads the record for its status, and has no acts', async () => {
    // The role's levels come with the demo build.
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ practices: 'view' })
    upcoming()
    serveRecord(recordOf({ status: 'draft' }))
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(actsApi.getAdminPracticeRecord).toHaveBeenCalledWith('p_1')
    expect(stateText()).toBe('Черновик')
    expect(act('edit')).toBeNull()
    expect(act('delete')).toBeNull()
  })

  it('a role that only views the practices is not offered to load the acts again', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ practices: 'view' })
    upcoming()
    vi.mocked(actsApi.getAdminPracticeRecord).mockImplementation(() =>
      Promise.reject(new Error('down')),
    )
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(host?.querySelector('[data-testid="practice-acts-retry"]')).toBeNull()
  })

  it('a failed read of the record is told once and can be asked again', async () => {
    upcoming()
    vi.mocked(actsApi.getAdminPracticeRecord).mockRejectedValueOnce(
      new ApiResponseError(500, 'down', 'server_error'),
    )
    await mount()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(act('edit')).toBeNull()

    serveRecord(recordOf())
    await click(host?.querySelector<HTMLElement>('[data-testid="practice-acts-retry"]'))
    expect(act('edit')).not.toBeNull()
  })

  it('an edit sends only what changed, by the admin route, and closes', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(recordOf({ title: 'Вечерняя' }))
    await mount()
    await openEdit()
    expect(router.currentRoute.value.query.edit).toBe('1')

    await type('Название', 'Вечерняя')
    await save()

    expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { title: 'Вечерняя' })
    expect(actsApi.setPracticePriceForMaster).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
    expect(form()).toBeNull()
  })

  it('saving an untouched form sends nothing', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    await openEdit()

    await save()

    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()
    expect(form()).toBeNull()
  })

  /** Choose «paid» in the open form and type the amount. */
  async function makePaid(amount: string): Promise<void> {
    await click(radio(openForm(), 'Платно'))
    const field = form()?.querySelector<HTMLElement>('[data-testid="practice-price"]')
    const input = field instanceof HTMLInputElement ? field : field?.querySelector('input')
    expect(input).toBeTruthy()
    if (!input) return
    input.value = amount
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }

  it('the price goes by its own route, after the fields', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.setPracticePriceForMaster).mockResolvedValue({
      practice_id: 'p_1',
      is_free: false,
      price_cents: 2500,
    })
    await mount()
    await openEdit()

    await makePaid('25')
    await save()

    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()
    expect(actsApi.setPracticePriceForMaster).toHaveBeenCalledWith('p_1', {
      is_free: false,
      price_cents: 2500,
    })
    expect(form()).toBeNull()
  })

  it('a price refused after saved fields is told, and the next save sends the price alone', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.editPracticeForMaster).mockImplementation(async () => {
      const saved = recordOf({ title: 'Вечерняя' })
      serveRecord(saved)
      return saved
    })
    vi.mocked(actsApi.setPracticePriceForMaster).mockRejectedValue(
      new ApiResponseError(409, 'off', 'payments_unavailable'),
    )
    await mount()
    await openEdit()

    await type('Название', 'Вечерняя')
    await makePaid('25')
    await save()

    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining('Остальное сохранено, цена — нет.'),
    )
    expect(form()).not.toBeNull()

    await save()
    expect(actsApi.editPracticeForMaster).toHaveBeenCalledTimes(1)
    expect(actsApi.setPracticePriceForMaster).toHaveBeenCalledTimes(2)
  })

  it('a booked practice keeps its price', async () => {
    upcoming()
    serveRecord(recordOf({ current_participants: 2 }))
    await mount()
    await openEdit()

    const radios = Array.from(
      form()?.querySelectorAll<HTMLButtonElement>('.practice-payment [role="radio"]') ?? [],
    )
    expect(radios.length).toBeGreaterThan(0)
    expect(radios.every((button) => button.disabled)).toBe(true)
  })

  it('a narrower audience that leaves bookers out is asked about first', async () => {
    upcoming()
    serveRecord(recordOf({ current_participants: 2 }))
    vi.mocked(actsApi.previewAudienceForMaster).mockResolvedValue({ stranded_count: 2 })
    vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(
      recordOf({ audience_kind: 'students' }),
    )
    await mount()
    await openEdit()

    await click(radio(openForm(), 'Все ученики мастера'))
    await save()

    expect(actsApi.previewAudienceForMaster).toHaveBeenCalledWith('p_1', {
      audience_kind: 'students',
      group_ids: [],
    })
    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()

    await click(dialogButton('Сохранить всё равно'))
    expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', {
      audience_kind: 'students',
      group_ids: [],
    })
  })

  describe('the master’s groups (FE-506, BE-404)', () => {
    /** The groups of the audience block, in the order drawn, with whether each is chosen. */
    const chips = (): [string, boolean][] =>
      Array.from(audienceBlock()?.querySelectorAll<HTMLElement>('.v-chip') ?? []).map((chip) => [
        chip.textContent?.trim() ?? '',
        chip.classList.contains('v-chip--active'),
      ])
    const chip = (name: string): HTMLElement | undefined =>
      Array.from(audienceBlock()?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find(
        (el) => el.textContent?.trim() === name,
      )
    /** A practice stored for the groups of the master named. */
    function forGroups(...names: string[]): PracticeResponse {
      return recordOf({ audience_kind: 'groups', audience_group_names: names })
    }

    it('a stored «specific groups» audience shows its groups chosen and is kept by a save of other fields', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(recordOf())
      await mount()
      await openEdit()

      // The groups are the master's, read by the admin's route.
      expect(actsApi.getMasterGroupsForAdmin).toHaveBeenCalledWith('u_master')
      expect(chips()).toEqual([
        ['Утро', true],
        ['Вечер', false],
      ])

      await type('Название', 'Вечерняя')
      await save()

      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { title: 'Вечерняя' })
      expect(actsApi.previewAudienceForMaster).not.toHaveBeenCalled()
    })

    it('another group chosen is checked by its id, and sent', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      vi.mocked(actsApi.previewAudienceForMaster).mockResolvedValue({ stranded_count: 0 })
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(forGroups('Утро', 'Вечер'))
      await mount()
      await openEdit()

      await click(chip('Вечер'))
      await save()

      const audience = { audience_kind: 'groups', group_ids: ['g_1', 'g_2'] }
      expect(actsApi.previewAudienceForMaster).toHaveBeenCalledWith('p_1', audience)
      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', audience)
    })

    it('a public practice is given to groups: none chosen is refused, one chosen is sent', async () => {
      upcoming()
      serveRecord(recordOf())
      vi.mocked(actsApi.previewAudienceForMaster).mockResolvedValue({ stranded_count: 0 })
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(forGroups('Вечер'))
      await mount()
      await openEdit()

      await click(radio(openForm(), 'Конкретные группы'))
      expect(chips()).toEqual([
        ['Утро', false],
        ['Вечер', false],
      ])
      await save()
      expect(audienceBlock()?.textContent).toContain('Выберите хотя бы одну группу')
      expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()

      await click(chip('Вечер'))
      await save()

      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', {
        audience_kind: 'groups',
        group_ids: ['g_2'],
      })
    })

    it('the group of the master’s own called «Ученики» is the one chosen, the system group is not offered', async () => {
      upcoming()
      serveRecord(forGroups('Ученики'))
      vi.mocked(actsApi.getMasterGroupsForAdmin).mockResolvedValue(groupsOf('Ученики', 'Вечер'))
      vi.mocked(actsApi.previewAudienceForMaster).mockResolvedValue({ stranded_count: 0 })
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(forGroups('Ученики', 'Вечер'))
      await mount()
      await openEdit()

      expect(chips()).toEqual([
        ['Ученики', true],
        ['Вечер', false],
      ])

      await click(chip('Вечер'))
      await save()

      // `g_1` is the own group; the system one has the id `students`.
      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', {
        audience_kind: 'groups',
        group_ids: ['g_1', 'g_2'],
      })
    })

    it.each<[string, Partial<PracticeResponse>]>([
      [
        'a «Личная»',
        {
          practice_type: 'one_on_one',
          audience_kind: 'addressee',
          addressee_user_id: 'u_one',
          max_participants: 1,
        },
      ],
      ['an occurrence of a series', { practice_type: 'series', parent_practice_id: 'p_root' }],
      ['a school’s practice', { school_id: 's_1', school_name: 'Тихая вода' }],
    ])('are not read for %s: its audience is not the master’s groups', async (_, stored) => {
      upcoming()
      serveRecord(recordOf(stored))
      await mount()
      await openEdit()

      expect(actsApi.getMasterGroupsForAdmin).not.toHaveBeenCalled()
    })

    it('an occurrence of a series for groups saves other fields: its groups are the series’', async () => {
      upcoming()
      serveRecord(
        recordOf({
          practice_type: 'series',
          parent_practice_id: 'p_root',
          audience_kind: 'groups',
          audience_group_names: ['Утро'],
        }),
      )
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(recordOf())
      await mount()
      await openEdit()

      await type('Название', 'Вечерняя')
      await save()

      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { title: 'Вечерняя' })
    })

    it('a failed read is an error in the picker; the other fields still save', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      vi.mocked(actsApi.getMasterGroupsForAdmin).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )
      vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(recordOf())
      await mount()
      await openEdit()

      expect(chips()).toEqual([])
      expect(audienceBlock()?.textContent).toContain('Ошибка загрузки')

      // The groups were not read: the stored ones are not asked about.
      await type('Название', 'Вечерняя')
      await save()

      expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { title: 'Вечерняя' })
    })

    it('Retry reads the groups again', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      vi.mocked(actsApi.getMasterGroupsForAdmin).mockImplementationOnce(() =>
        Promise.reject(new Error('down')),
      )
      await mount()
      await openEdit()
      expect(chips()).toEqual([])

      await click(
        Array.from(audienceBlock()?.querySelectorAll('button') ?? []).find(
          (b) => b.textContent?.trim() === 'Повторить',
        ),
      )

      expect(actsApi.getMasterGroupsForAdmin).toHaveBeenCalledTimes(2)
      expect(chips()).toEqual([
        ['Утро', true],
        ['Вечер', false],
      ])
    })

    it('a refetch over the groups shown that fails is told once; the groups stay', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      await mount()
      await openEdit()
      vi.mocked(actsApi.getMasterGroupsForAdmin).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground(adminKeys.masterGroups('u_master'))
      await refetchInBackground(adminKeys.masterGroups('u_master'))

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить группы')
      expect(chips()).toEqual([
        ['Утро', true],
        ['Вечер', false],
      ])
    })

    it('a background read that brings a new group keeps what was chosen', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      await mount()
      await openEdit()
      await click(chip('Вечер'))

      vi.mocked(actsApi.getMasterGroupsForAdmin).mockImplementation(async () =>
        groupsOf('Утро', 'Вечер', 'Ночь'),
      )
      await refetchInBackground(adminKeys.masterGroups('u_master'))

      expect(chips()).toEqual([
        ['Утро', true],
        ['Вечер', true],
        ['Ночь', false],
      ])
    })

    it('a background read of the record that changes it keeps its groups chosen', async () => {
      upcoming()
      serveRecord(forGroups('Утро'))
      await mount()
      await openEdit()

      // The record names its groups by name only: the ids are found again.
      serveRecord({ ...forGroups('Утро'), title: 'Другое название' })
      await refetchInBackground(adminKeys.practiceRecord('p_1'))

      expect(titleValue()).toBe('Другое название')
      expect(chips()).toEqual([
        ['Утро', true],
        ['Вечер', false],
      ])
    })
  })

  it('a «Личная» names its booked person from the roster and keeps them', async () => {
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ status: 'upcoming', booked: 1, roster: [entry({ user_id: 'u_one', name: 'Ира' })] }),
    )
    serveRecord(
      recordOf({
        practice_type: 'one_on_one',
        addressee_user_id: 'u_one',
        max_participants: 1,
        current_participants: 1,
        audience_kind: 'addressee',
      }),
    )
    await mount()
    await openEdit()

    expect(
      form()?.querySelector('[data-testid="addressee-locked-name"]')?.textContent?.trim(),
    ).toBe('Ира')
    expect(actsApi.getMasterStudentsForAdmin).not.toHaveBeenCalled()
    expect(form()?.querySelector('[data-testid="practice-edit-audience"]')).toBeNull()
  })

  it('a background read keeps what was typed and takes the rest', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    await openEdit()
    await type('Название', 'Моя правка')

    serveRecord(recordOf({ title: 'Чужая правка', description: 'Новое описание' }))
    await refetchInBackground(adminKeys.practiceAll())

    expect(titleValue()).toBe('Моя правка')
    expect(form()?.querySelector('textarea')?.value).toBe('Новое описание')
  })

  /** Press twice before the screen is drawn again. */
  async function twice(element: HTMLElement | null | undefined): Promise<void> {
    expect(element).toBeTruthy()
    element?.click()
    element?.click()
    await flush()
  }
  const saveButton = (): HTMLElement | null =>
    host?.querySelector<HTMLElement>('[data-testid="practice-edit-save"]') ?? null
  const audienceBlock = (): HTMLElement | null =>
    host?.querySelector<HTMLElement>('[data-testid="practice-edit-audience"]') ?? null

  it('a live practice says so and is still edited or cancelled', async () => {
    upcoming()
    serveRecord(recordOf({ status: 'live' }))
    await mount()

    expect(stateText()).toBe('Идёт')
    expect(act('edit')).not.toBeNull()
    expect(act('cancel')).not.toBeNull()
  })

  it('the cancel answer is shown while the next read has not come', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.cancelPracticeForMaster).mockResolvedValue(recordOf({ status: 'cancelled' }))
    await mount()
    vi.mocked(actsApi.getAdminPracticeRecord).mockReturnValue(new Promise(() => {}))

    await click(act('cancel'))
    await click(dialogButton('Отменить'))

    expect(stateText()).toBe('Отменена')
  })

  it('cancels once for two presses before the dialog is redrawn', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.cancelPracticeForMaster).mockReturnValue(new Promise(() => {}))
    await mount()

    await click(act('cancel'))
    await twice(dialogButton('Отменить'))

    expect(actsApi.cancelPracticeForMaster).toHaveBeenCalledTimes(1)
  })

  it('deletes a draft once for two presses before the dialog is redrawn', async () => {
    upcoming()
    serveRecord(recordOf({ status: 'draft' }))
    vi.mocked(actsApi.deletePracticeForMaster).mockReturnValue(new Promise(() => {}))
    await mount()

    await click(act('delete'))
    await twice(dialogButton('Удалить'))

    expect(actsApi.deletePracticeForMaster).toHaveBeenCalledTimes(1)
  })

  it('a failed delete leaves the draft to be deleted or edited again', async () => {
    upcoming()
    serveRecord(recordOf({ status: 'draft' }))
    vi.mocked(actsApi.deletePracticeForMaster).mockRejectedValue(
      new ApiResponseError(500, 'down', 'server_error'),
    )
    await mount()

    await click(act('delete'))
    await click(dialogButton('Удалить'))

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(act('delete')?.disabled).toBe(false)
    expect(act('edit')?.disabled).toBe(false)
  })

  it('a practice that is not there is said by the card alone, with no toast over it', async () => {
    const gone = new ApiResponseError(404, 'gone', 'not_found')
    vi.mocked(adminApi.getAdminPracticeDetail).mockRejectedValue(gone)
    vi.mocked(actsApi.getAdminPracticeRecord).mockRejectedValue(gone)
    await mount()

    expect(toastError).not.toHaveBeenCalled()
  })

  it('an address asking for the form does not open it for a practice with no acts', async () => {
    serveRecord(recordOf({ status: 'cancelled' }))
    await mount()

    await router.replace({ query: { edit: '1' } })
    await flush()

    expect(form()).toBeNull()
  })

  it('the form opens on a fresh read of the record', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    serveRecord(recordOf({ title: 'Свежее название' }))

    await openEdit()

    expect(titleValue()).toBe('Свежее название')
  })

  it('does not open the form over a failed fresh read, and says so', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    vi.mocked(actsApi.getAdminPracticeRecord).mockRejectedValue(
      new ApiResponseError(500, 'down', 'server_error'),
    )

    await click(act('edit'))

    expect(form()).toBeNull()
    expect(router.currentRoute.value.query.edit).toBeUndefined()
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(act('edit')?.disabled).toBe(false)
  })

  it('does not open the form when the fresh read says the practice was cancelled', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    serveRecord(recordOf({ status: 'cancelled' }))

    await click(act('edit'))

    expect(form()).toBeNull()
    expect(router.currentRoute.value.query.edit).toBeUndefined()
    expect(stateText()).toBe('Отменена')
  })

  it('reads the record once for two presses on «edit»', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    vi.mocked(actsApi.getAdminPracticeRecord).mockClear()

    await twice(act('edit'))

    expect(actsApi.getAdminPracticeRecord).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Partial<PracticeResponse>]>([
    ['a practice stored without a direction', { direction: null }],
    [
      'a «Личная» still waiting for its person',
      {
        practice_type: 'one_on_one',
        audience_kind: 'addressee',
        addressee_user_id: null,
        max_participants: 1,
      },
    ],
    ['a paid practice stored with no amount', { is_free: false, price_cents: 0 }],
    [
      'a live practice, whose start has passed',
      { status: 'live', scheduled_at: '2026-11-24T09:30:00Z' },
    ],
    ['one stored outside the instance’s bounds', { duration_minutes: 1, max_participants: 100000 }],
  ])('saves the title of %s', async (_, stored) => {
    upcoming()
    serveRecord(recordOf(stored))
    vi.mocked(actsApi.editPracticeForMaster).mockResolvedValue(recordOf(stored))
    await mount()
    await openEdit()

    await type('Название', 'Вечерняя')
    await save()

    expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { title: 'Вечерняя' })
    expect(actsApi.previewAudienceForMaster).not.toHaveBeenCalled()
  })

  it('sends nothing while a required field is empty', async () => {
    upcoming()
    serveRecord(recordOf())
    await mount()
    await openEdit()

    await type('Название', '')
    await save()

    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()
    expect(form()).not.toBeNull()
  })

  it('writes nothing when the new audience cannot be checked', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.previewAudienceForMaster).mockRejectedValue(
      new ApiResponseError(500, 'down', 'server_error'),
    )
    await mount()
    await openEdit()

    await click(radio(openForm(), 'Все ученики мастера'))
    await save()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()
    expect(form()).not.toBeNull()
  })

  it('checks the new audience once for two presses on «save»', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.previewAudienceForMaster).mockReturnValue(new Promise(() => {}))
    await mount()
    await openEdit()

    await click(radio(openForm(), 'Все ученики мастера'))
    await twice(saveButton())

    expect(actsApi.previewAudienceForMaster).toHaveBeenCalledTimes(1)
  })

  it('writes once for two presses on «save anyway»', async () => {
    upcoming()
    serveRecord(recordOf({ current_participants: 2 }))
    vi.mocked(actsApi.previewAudienceForMaster).mockResolvedValue({ stranded_count: 2 })
    vi.mocked(actsApi.editPracticeForMaster).mockReturnValue(new Promise(() => {}))
    await mount()
    await openEdit()

    await click(radio(openForm(), 'Все ученики мастера'))
    await save()
    await twice(dialogButton('Сохранить всё равно'))

    expect(actsApi.editPracticeForMaster).toHaveBeenCalledTimes(1)
  })

  it('a refused price on its own reads as the refusal, with nothing said to be saved', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.setPracticePriceForMaster).mockRejectedValue(
      new ApiResponseError(409, 'off', 'payments_unavailable'),
    )
    await mount()
    await openEdit()

    await makePaid('25')
    await save()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError.mock.calls[0]?.[0]).not.toContain('Остальное сохранено')
    expect(form()).not.toBeNull()
  })

  it('a price refused for a booking meanwhile says so in words (BE-404)', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.setPracticePriceForMaster).mockRejectedValue(
      new ApiResponseError(400, 'Cannot change price with active bookings', 'active_bookings'),
    )
    await mount()
    await openEdit()

    await makePaid('25')
    await save()

    expect(toastError).toHaveBeenCalledWith('Цену нельзя изменить, пока есть записи')
  })

  it('a catalog refusal reads next to its field, not as a toast', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(actsApi.editPracticeForMaster).mockRejectedValue(
      new ApiResponseError(400, "direction 'own_way' is not an active direction", 'bad_request'),
    )
    await mount()
    await openEdit()

    await type('Название', 'Вечерняя')
    await save()

    expect(toastError).not.toHaveBeenCalled()
    expect(form()?.textContent).toContain('Это направление больше недоступно.')
  })

  it('an occurrence of a series keeps the series’ audience, and says so', async () => {
    upcoming()
    serveRecord(recordOf({ practice_type: 'series', parent_practice_id: 'p_root' }))
    await mount()
    await openEdit()

    expect(audienceBlock()?.textContent).toContain('задаётся у всей серии')
    expect(audienceBlock()?.querySelector('[role="radio"]')).toBeNull()
  })

  it('a school’s practice offers its school’s audiences, not the master’s students', async () => {
    upcoming()
    serveRecord(recordOf({ school_id: 's_1', school_name: 'Тихая вода' }))
    await mount()
    await openEdit()

    const block = audienceBlock()
    expect(block?.querySelectorAll('[role="radio"]')).toHaveLength(2)
    expect(block && radio(block, 'Все ученики мастера')).toBeUndefined()
  })

  it.each<[string, Partial<PracticeResponse>]>([
    ['it is running', { status: 'live', scheduled_at: '2999-01-01T10:00:00Z' }],
    ['its start has passed', { scheduled_at: '2026-11-24T09:00:00Z' }],
  ])('keeps the person of a «Личная» once %s', async (_, stored) => {
    upcoming()
    serveRecord(
      recordOf({
        practice_type: 'one_on_one',
        audience_kind: 'addressee',
        addressee_user_id: 'u_one',
        max_participants: 1,
        ...stored,
      }),
    )
    await mount()
    await openEdit()

    // Nobody is booked and the answer names nobody: the form says only that somebody is.
    expect(
      form()?.querySelector('[data-testid="addressee-locked-name"]')?.textContent?.trim(),
    ).toBe('Человек выбран, записи нет')
    expect(actsApi.getMasterStudentsForAdmin).not.toHaveBeenCalled()
  })

  it.each<[string, string[], number]>([
    ['not for a record that carries the methods', ['meditation'], 0],
    ['for a record that carries none', [], 1],
  ])('reads the master’s card %s', async (_, methods, reads) => {
    upcoming()
    serveRecord(recordOf({ master_methods: methods }))
    vi.mocked(adminApi.getMasterById)
      .mockReset()
      .mockResolvedValue({ methods: ['meditation'] } as never)
    await mount()
    await openEdit()

    expect(adminApi.getMasterById).toHaveBeenCalledTimes(reads)
  })

  it('a failed read of the catalog is asked again', async () => {
    upcoming()
    serveRecord(recordOf())
    vi.mocked(taxonomyApi.getFullTaxonomy).mockRejectedValue(new Error('down'))
    await mount()
    await openEdit()
    // The reads heal: a reset brings the module's own answer back.
    vi.mocked(taxonomyApi.getFullTaxonomy).mockReset()

    await click(
      Array.from(openForm().querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Повторить',
      ),
    )

    expect(taxonomyApi.getFullTaxonomy).toHaveBeenCalledTimes(1)
  })

  it('a failed read of the master’s card is asked again', async () => {
    upcoming()
    serveRecord(recordOf({ master_methods: [] }))
    vi.mocked(adminApi.getMasterById).mockReset().mockRejectedValue(new Error('down'))
    await mount()
    await openEdit()
    vi.mocked(adminApi.getMasterById)
      .mockReset()
      .mockResolvedValue({ methods: ['meditation'] } as never)

    await click(
      Array.from(openForm().querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Повторить',
      ),
    )

    expect(adminApi.getMasterById).toHaveBeenCalledTimes(1)
  })

  it('a role that sees no money edits everything but the price', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'none' })
    vi.mocked(financeApi.getFinancePrices).mockClear()
    upcoming()
    serveRecord(recordOf())
    await mount()
    await roleLevelsReceived()
    await flush()

    await openEdit()

    expect(form()?.querySelector('.practice-payment')).toBeNull()
    expect(financeApi.getFinancePrices).not.toHaveBeenCalled()
  })

  it('takes no more of a title than the API takes, and only digits into the places (FE-550)', async () => {
    upcoming()
    serveRecord(recordOf({ max_participants: 12 }))
    await mount()
    await openEdit()
    const places = (): HTMLInputElement => {
      const field = form()?.querySelector<HTMLInputElement>('[data-testid="practice-places"]')
      if (!field) throw new Error('no places field')
      return field
    }

    expect(form()?.querySelector<HTMLInputElement>('input')?.maxLength).toBe(200)
    expect(places().getAttribute('inputmode')).toBe('numeric')
    for (const refused of ['12a', '2.5', '1e3', '-12']) {
      places().value = refused
      places().dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
      expect(places().value).toBe('12')
    }

    places().value = '14'
    places().dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    await save()
    expect(actsApi.editPracticeForMaster).toHaveBeenCalledWith('p_1', { max_participants: 14 })
  })

  // FE-550: the shared rules limit the long texts, so the refusal must be seen here.
  it('says at a long text that it is over the limit and sends nothing; a stored long one does not block', async () => {
    i18n.global.mergeLocaleMessage('ru', { common: { fieldTooLong: '{have}/{max}' } })
    upcoming()
    serveRecord(recordOf({ description: 'a'.repeat(6000) }))
    await mount()
    await openEdit()

    await type('Противопоказания', 'a'.repeat(5001))
    await type('Что подготовить', 'a'.repeat(5002))
    await save()

    const shown = Array.from(form()?.querySelectorAll('.v-field-error--open') ?? [], (el) =>
      el.textContent?.trim(),
    )
    expect(shown).toEqual(['5001/5000', '5002/5000'])
    expect(actsApi.editPracticeForMaster).not.toHaveBeenCalled()

    await type('Описание', 'a'.repeat(6001))
    await save()
    expect(form()?.textContent).toContain('6001/5000')
  })
})
