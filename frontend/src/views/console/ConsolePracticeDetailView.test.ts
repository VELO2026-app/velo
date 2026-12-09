// =============================================================================
// VELO Frontend -- ConsolePracticeDetailView screen tests (FE-262, slice 3)
// =============================================================================
//
// Two Colada queries over @/api/admin (getAdminPracticeDetail, and
// getAdminZoomAttendance once the Zoom tab is opened). The screen mounts with
// a real router (web history: the way back reads `history.state.back`; the
// practice id is a route param), a real Pinia and Colada. The clock is frozen: dates in the fixtures sit far from
// "today", so no relative day label can appear.
//
// The booking outcomes (FE-358) are a demo build's: the data layer is mocked,
// the build flag is stubbed per test.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createRouter, createWebHistory, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache, type EntryKey } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsolePracticeDetailView from '@/views/console/ConsolePracticeDetailView.vue'
import * as adminApi from '@/api/admin'
import * as outcomesApi from '@/api/practiceOutcomes'
import * as kindsApi from '@/api/serviceKinds'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import type { PracticeOutcomes } from '@/api/practiceOutcomes'
// Loaded up front, so the screen's lazy import of it settles within a flush.
import '@/components/console/content/PracticeOutcomesPanel.vue'
import { ApiResponseError } from '@/api/client'
import type { AdminPracticeDetailResponse, AdminRosterEntry } from '@/api/types'

vi.mock('@/api/admin')
// The kinds of the catalog (FE-396); the practice's own and the admin's change of it.
vi.mock('@/api/serviceKinds')
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})
vi.mock('@/api/practiceOutcomes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/practiceOutcomes')>()),
  getPracticeOutcomes: vi.fn(),
  setPracticeOutcome: vi.fn(),
}))

// The instance options: the Zoom attendance is the zoom option's.
const options = vi.hoisted(() => ({ zoom: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'zoom' ? options.zoom : true),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: toastSuccess }),
}))

/** Outcomes of a finished practice: one late cancellation of a company's employee. */
function outcomes(outcome: 'late_cancel' | 'attended' = 'late_cancel'): PracticeOutcomes {
  const late = outcome === 'late_cancel'
  return {
    roster: [
      {
        booking_id: 'b_late',
        user_id: 'u_late',
        name: 'Павел Волков',
        username: 'pvolkov',
        avatar_url: null,
        segment: 'b2b',
        company_name: 'Северный ветер',
        outcome,
        billable: true,
        cancel_notice_minutes: late ? 190 : null,
        override: null,
      },
    ],
    outcome_counts: {
      attended: late ? 0 : 1,
      late_cancel: late ? 1 : 0,
      no_show: 0,
      cancelled_in_time: 0,
      billable: 1,
    },
    late_cancel_threshold_hours: 36,
  }
}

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
    ...overrides,
  }
}

function zoomAnswer(
  overrides: Partial<adminApi.AdminZoomAttendanceResponse> = {},
): adminApi.AdminZoomAttendanceResponse {
  return {
    practice_id: 'p_1',
    zoom_meeting_status: 'active',
    report_ingested: true,
    bookings: [
      {
        booking_id: 'b_1',
        user_id: 'u_att',
        user_name: 'Ксения Морозова',
        status: 'attended',
        zoom_minutes_present: 58,
        attendance_decided_via: 'zoom_report',
      },
      {
        booking_id: 'b_2',
        user_id: 'u_no',
        user_name: 'Никита Белов',
        status: 'no_show',
        zoom_minutes_present: null,
        attendance_decided_via: 'legacy_proxy',
      },
    ],
    unmatched: [
      {
        segment_id: 's_1',
        user_email: 'guest@example.com',
        join_time: '2026-03-02T07:02:00Z',
        leave_time: '2026-03-02T07:12:00Z',
        duration_seconds: 600,
      },
      {
        segment_id: 's_2',
        user_email: null,
        join_time: null,
        leave_time: null,
        duration_seconds: null,
      },
    ],
    unmatched_count: 2,
    last_sync_error: null,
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
async function openZoomTab(): Promise<void> {
  button('Посещаемость Zoom')?.click()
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
  options.zoom = true
  width.narrow = false
  width.medium = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(adminApi.getAdminPracticeDetail).mockReset().mockResolvedValue(detail())
  vi.mocked(adminApi.getAdminZoomAttendance).mockReset().mockResolvedValue(zoomAnswer())
  vi.mocked(outcomesApi.getPracticeOutcomes).mockReset().mockResolvedValue(outcomes())
  vi.mocked(outcomesApi.setPracticeOutcome).mockReset()
  // An instance without service kinds, unless a test gives it some.
  vi.mocked(kindsApi.getAdminServiceKinds).mockReset().mockResolvedValue({ service_kinds: [] })
  vi.mocked(kindsApi.setPracticeServiceKind).mockReset()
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
    ).toEqual(['Участники · 5', 'Посещаемость Zoom'])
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

  describe('booking outcomes (FE-358)', () => {
    const demoBadge = () => host?.querySelector('[data-testid="practice-demo-badge"]') ?? null
    const panel = () => host?.querySelector('[data-testid="practice-outcomes"]') ?? null
    const rule = () => host?.querySelector('[data-testid="outcomes-rule"]')?.textContent?.trim()
    // The panel's billing filter is a row of tabs too: the screen's tabs are read by name.
    const tabLabels = () =>
      Array.from(host?.querySelectorAll('[aria-label="Разделы практики"] [role="tab"]') ?? []).map(
        (el) => el.textContent?.trim(),
      )

    async function mountDemo(): Promise<void> {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      await mount()
      await vi.dynamicImportSettled()
      await flush()
    }

    it('do not exist in a normal build: the card is as it was and nothing asks for them', async () => {
      await mount()

      expect(outcomesApi.getPracticeOutcomes).not.toHaveBeenCalled()
      expect(demoBadge()).toBeNull()
      expect(panel()).toBeNull()
      expect(rule()).toBeUndefined()
      expect(statValues()).toEqual({ Записано: '5', Был: '1', 'Не пришёл': '1' })
      expect(tableRows('Участники практики')).toHaveLength(5)
    })

    it('replace the participants of a finished practice in a demo build, marked as demo data', async () => {
      await mountDemo()

      expect(outcomesApi.getPracticeOutcomes).toHaveBeenCalledWith('p_1')
      expect(demoBadge()?.textContent?.trim()).toBe('Демо-данные')
      expect(tabLabels()).toEqual([
        'Участники · 1',
        'Посещаемость Zoom',
        expect.stringMatching(/^Отзывы/),
      ])
      expect(statValues()).toEqual({
        Был: '0',
        'Поздняя отмена': '1',
        'Не пришёл': '0',
        'Отменил вовремя': '0',
        Оплачиваемых: '1',
      })
      expect(host?.textContent).toContain('Павел Волков')
      expect(host?.textContent).not.toContain('Ксения Морозова')
      // The threshold of the rule comes with the data.
      expect(rule()).toContain('меньше чем за 36 ч до начала')
    })

    it('leave the Zoom tab as it is: real figures and no demo mark', async () => {
      await mountDemo()
      await openZoomTab()

      expect(demoBadge()).toBeNull()
      expect(panel()).toBeNull()
      expect(rule()).toBeUndefined()
      expect(statValues()).toEqual({ Записано: '5', Был: '1', 'Не пришёл': '1' })
    })

    it('are not asked about a practice still ahead', async () => {
      vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
        detail({ status: 'upcoming', booked: 2, capacity: 10, roster: ROSTER.slice(2, 4) }),
      )
      await mountDemo()

      expect(outcomesApi.getPracticeOutcomes).not.toHaveBeenCalled()
      expect(demoBadge()).toBeNull()
      expect(statValues()).toEqual({ Записано: '2', Свободно: '8' })
      expect(tableRows('Участники практики')).toHaveLength(2)
      expect(tabLabels()[0]).toBe('Участники · 2')
    })

    it('a first load shows the loader and no count on the tab; a failed one an error with Retry', async () => {
      let fail!: (reason: unknown) => void
      vi.mocked(outcomesApi.getPracticeOutcomes).mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject
          }),
      )
      await mountDemo()

      expect(host?.querySelector('[data-testid="outcomes-loading"]')).not.toBeNull()
      expect(tabLabels()[0]).toBe('Участники')
      expect(rule()).toBeUndefined()

      fail(new ApiResponseError(500, 'Сервер недоступен', 'server_error'))
      await flush()
      expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
        'Не удалось загрузить итоги участников',
      )
      expect(toastError).not.toHaveBeenCalled()

      button('Повторить')?.click()
      await flush()
      await vi.dynamicImportSettled()
      await flush()
      expect(panel()).not.toBeNull()
    })

    it('stay on screen through a failed refetch, told once', async () => {
      await mountDemo()
      vi.mocked(outcomesApi.getPracticeOutcomes).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground(adminKeys.practiceOutcomes('p_1'))
      await refetchInBackground(adminKeys.practiceOutcomes('p_1'))

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить итоги участников')
      expect(panel()).not.toBeNull()
      expect(host?.querySelector('[data-testid="outcomes-loading"]')).toBeNull()
    })

    it('a correction is read back: the new outcome and counts', async () => {
      await mountDemo()
      vi.mocked(outcomesApi.setPracticeOutcome).mockImplementation(async () => {
        vi.mocked(outcomesApi.getPracticeOutcomes).mockResolvedValue(outcomes('attended'))
        return outcomes('attended').roster[0] as PracticeOutcomes['roster'][number]
      })

      host?.querySelector<HTMLButtonElement>('button[aria-label^="Исправить итог"]')?.click()
      await flush()
      const dialog = Array.from(document.body.querySelectorAll('[role="dialog"]')).pop()
      const select = dialog?.querySelector('select')
      const reason = dialog?.querySelector('textarea')
      if (!select || !reason) throw new Error('no correction window')
      select.value = 'attended'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      reason.value = 'Пришёл'
      reason.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
      dialog?.querySelector<HTMLButtonElement>('[data-testid="outcome-save"]')?.click()
      await flush()

      expect(statValues()).toMatchObject({ Был: '1', 'Поздняя отмена': '0' })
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

  describe('Zoom attendance', () => {
    it('has no tab on an instance without the zoom option', async () => {
      options.zoom = false
      await mount()

      const tabs = Array.from(host?.querySelectorAll('[role="tab"]') ?? []).map((tab) =>
        tab.textContent?.replace(/\s+/g, ' ').trim(),
      )
      expect(tabs).toEqual([expect.stringContaining('Участники')])
    })

    it('is asked only when its tab opens, then shows the meeting, the matches and the leftovers', async () => {
      await mount()
      expect(adminApi.getAdminZoomAttendance).not.toHaveBeenCalled()

      await openZoomTab()

      expect(adminApi.getAdminZoomAttendance).toHaveBeenCalledWith('p_1')
      expect(host?.querySelector('[data-testid="zoom-meeting-status"]')?.textContent?.trim()).toBe(
        'Активна',
      )
      expect(host?.querySelector('[data-testid="zoom-unmatched-count"]')?.textContent?.trim()).toBe(
        '2',
      )
      expect(host?.querySelector('[data-testid="zoom-last-error"]')).toBeNull()
      expect(tableRows('Посещаемость участников в Zoom')).toEqual([
        ['Ксения Морозова', 'Был', '58 мин', 'По отчёту Zoom'],
        ['Никита Белов', 'Не пришёл', '—', 'По входу и отметке'],
      ])
      expect(tableRows('Строки Zoom без участника')).toEqual([
        ['guest@example.com', '2 марта, 10:02', '2 марта, 10:12', '10 мин'],
        ['Почты нет', '—', '—', '—'],
      ])
      // The participants table gave way to the Zoom tab.
      expect(host?.querySelector('[aria-label="Участники практики"]')).toBeNull()
    })

    it('on a screen under 1400 px the Zoom tables drop their secondary columns', async () => {
      width.medium = true
      await mount()
      await openZoomTab()

      expect(tableRows('Посещаемость участников в Zoom')).toEqual([
        ['Ксения Морозова', 'Был', '58 мин'],
        ['Никита Белов', 'Не пришёл', '—'],
      ])
      expect(tableRows('Строки Zoom без участника')).toEqual([
        ['guest@example.com', '2 марта, 10:02', '10 мин'],
        ['Почты нет', '—', '—'],
      ])
    })

    it('a meeting never created, and the error the sync recorded', async () => {
      vi.mocked(adminApi.getAdminZoomAttendance).mockResolvedValue(
        zoomAnswer({
          zoom_meeting_status: null,
          report_ingested: false,
          bookings: [],
          unmatched: [],
          unmatched_count: 0,
          last_sync_error: 'zoom api: 429',
        }),
      )
      await mount()
      await openZoomTab()

      expect(host?.querySelector('[data-testid="zoom-meeting-status"]')?.textContent?.trim()).toBe(
        'Не создана',
      )
      expect(host?.querySelector('[data-testid="zoom-last-error"]')?.textContent?.trim()).toBe(
        'zoom api: 429',
      )
      expect(host?.textContent).toContain('Нет записей для сверки')
      // No leftovers: no table for them.
      expect(host?.querySelector('[aria-label="Строки Zoom без участника"]')).toBeNull()
    })

    it('a failed refetch over Zoom data shown keeps it and is told once', async () => {
      await mount()
      await openZoomTab()
      vi.mocked(adminApi.getAdminZoomAttendance).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground(adminKeys.practiceAll())
      await refetchInBackground(adminKeys.practiceAll())

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить посещаемость Zoom')
      expect(host?.querySelector('[data-testid="zoom-meeting-status"]')).not.toBeNull()
    })

    it('a failed read is an error with Retry, not "no Zoom data"; the participants stay', async () => {
      vi.mocked(adminApi.getAdminZoomAttendance).mockRejectedValueOnce(new Error('ECONNRESET'))
      await mount()
      await openZoomTab()

      expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
        'Не удалось загрузить посещаемость Zoom',
      )
      expect(host?.querySelector('[data-testid="zoom-meeting-status"]')).toBeNull()

      button('Повторить')?.click()
      await flush()
      expect(host?.querySelector('[data-testid="zoom-meeting-status"]')).not.toBeNull()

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

  it('a catalog that cannot be read names no kind (a machine code is no name) and offers no control', async () => {
    vi.mocked(kindsApi.getAdminServiceKinds).mockRejectedValue(new Error('offline'))
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({
        service_kind: 'custom_1f2e3d4c',
        roster: [
          entry({
            user_id: 'u_att',
            name: 'Ксения Морозова',
            status: 'attended',
            outcome: 'attended',
            outcome_service_kind: 'custom_1f2e3d4c',
          }),
        ],
      }),
    )
    await mount()

    expect(kindSelect()).toBeNull()
    expect(kindLine()?.textContent?.trim()).toBe('—')
    expect(tableRows('Участники практики')).toEqual([['Ксения Морозова', 'Был', '—']])
    expect(host?.textContent).not.toContain('custom_1f2e3d4c')
  })

  it('the roster gets a snapshot column, marked as one, only when an outcome carries a kind', async () => {
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({
        service_kind: 'webinar',
        roster: [
          entry({
            user_id: 'u_att',
            name: 'Ксения Морозова',
            status: 'attended',
            outcome: 'attended',
            outcome_service_kind: 'consultation',
          }),
          entry({ user_id: 'u_conf', name: 'Юлия Титова', status: 'confirmed' }),
        ],
      }),
    )
    await mount()

    expect(
      Array.from(host?.querySelectorAll('[role="columnheader"]') ?? [], (el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Участник', 'Статус', 'Вид услуги (снимок)'])
    expect(tableRows('Участники практики')).toEqual([
      ['Ксения Морозова', 'Был', 'Консультация'],
      ['Юлия Титова', 'Записан', '—'],
    ])
    expect(host?.querySelector('[data-testid="roster-snapshot-note"]')?.textContent).toContain(
      'снимок',
    )
  })

  it('no outcome carries a kind: no snapshot column, no note', async () => {
    serveKinds(CONSULTATION)
    await mount()

    expect(host?.querySelector('[data-testid="roster-snapshot-note"]')).toBeNull()
    expect(
      Array.from(host?.querySelectorAll('[role="columnheader"]') ?? [], (el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['Участник', 'Статус'])
  })

  it('a role that only views the practices reads the kind and cannot change it', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ practices: 'view' })
    serveKinds(CONSULTATION, WEBINAR)
    vi.mocked(adminApi.getAdminPracticeDetail).mockResolvedValue(
      detail({ service_kind: 'webinar' }),
    )
    // The demo sources of the card are not under test here.
    vi.mocked(outcomesApi.getPracticeOutcomes).mockRejectedValue(new Error('none'))
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(kindSelect()).toBeNull()
    expect(kindLine()?.textContent?.trim()).toBe('Вебинар')
  })
})
