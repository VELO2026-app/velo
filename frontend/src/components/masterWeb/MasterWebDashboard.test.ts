// @vitest-environment happy-dom
// =============================================================================
// VELO Frontend -- MasterWebDashboard (FE-432)
// =============================================================================
//
// The master's dashboard at the computer workplace, drawn from the console's components. It owns no
// data: the view hands it the figures, the nearest-practices state and the way into the calls, and it
// answers with events. Under test:
//   1. The figures: the number and its change, no change for a zero figure (owner 2026-10-01), a
//      dash until they arrive, a failed read in place of the tiles, the period switch.
//   2. The nearest-practices card: a row per practice with what the phone's card showed, the
//      actions in the row (a row opens the practice, its buttons do not), the states of the call, and the
//      loading / failed / empty states with their buttons.
// Time is not read here: every date is a literal in the practice's own zone.
// =============================================================================

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createApp, h, type App } from 'vue'
import i18n, { t } from '@/locales'
import { createTestI18n } from '@/locales/testing'
import MasterWebDashboard, {
  type MasterDashboardNearest,
  type MasterDashboardPeriod,
  type MasterDashboardPeriodOption,
  type MasterDashboardRow,
  type MasterDashboardEntry,
} from '@/components/masterWeb/MasterWebDashboard.vue'
import type { MasterStatsResponse, PracticeResponse } from '@/api/types'

const STATS: MasterStatsResponse = {
  practices_count: 12,
  practices_delta_pct: 23.4,
  participants_count: 148,
  participants_delta_pct: -8.6,
  income_cents: 0,
  income_delta_pct: null,
}

const PERIOD_OPTIONS: MasterDashboardPeriodOption[] = [
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
  { value: 'quarter', label: 'Квартал' },
]

function practice(id: string, overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id,
    master_id: 'm1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-12-05T12:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 15,
    current_participants: 3,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

const P_FIRST = practice('p1', {
  title: 'Утренняя йога',
  scheduled_at: '2026-12-05T12:00:00Z',
  duration_minutes: 60,
  max_participants: 15,
  current_participants: 3,
  checkin_count: 2,
})
const P_SECOND = practice('p2', {
  title: 'Вечерняя медитация',
  scheduled_at: '2026-12-06T10:00:00Z',
  duration_minutes: 30,
  max_participants: 2,
  current_participants: 2,
})
const P_SERIES = practice('s1', {
  title: 'Серия дыхания',
  practice_type: 'series',
  recurrence_days: [1, 3, 5],
  total_sessions: 8,
  completed_sessions: 3,
})

// The view writes a row's two lines (recurrence + remaining sessions, check-ins); the component
// shows them as handed down. The wording itself is pinned by MasterDashboardView.test.ts.
const ROW_FIRST: MasterDashboardRow = { practice: P_FIRST, meta: '', checkIns: '2/15' }
const ROW_SECOND: MasterDashboardRow = { practice: P_SECOND, meta: '', checkIns: null }
const ROW_SERIES: MasterDashboardRow = {
  practice: P_SERIES,
  meta: 'Пн, Ср, Пт · Осталось 5 из 8 занятий',
  checkIns: null,
}

const ENTRY_READY: MasterDashboardEntry = {
  retryingId: null,
  stateFor: () => 'ready',
  noteFor: () => null,
  offersMove: () => false,
}

let app: App | null = null
let host: HTMLElement | null = null

/** A listener the test can read back: it takes whatever the component emits. */
type Spy = Mock<(...args: unknown[]) => void>

interface Handlers {
  'onUpdate:period': Spy
  onRetryStats: Spy
  onRetryUpcoming: Spy
  onRetryPast: Spy
  onOpenPractice: Spy
  onCheckIns: Spy
  onEnter: Spy
  onRetryMeeting: Spy
  onMoveMeeting: Spy
  onCreatePractice: Spy
  onOpenGroups: Spy
}

interface Props {
  period: MasterDashboardPeriod
  periodOptions: MasterDashboardPeriodOption[]
  stats: MasterStatsResponse | null
  statsFailed: boolean
  statsError: string
  nearest: MasterDashboardNearest
  entry: MasterDashboardEntry
}

function mount(overrides: Partial<Props> = {}): Handlers {
  const props: Props = {
    period: 'week',
    periodOptions: PERIOD_OPTIONS,
    stats: STATS,
    statsFailed: false,
    statsError: 'Нет связи',
    nearest: { kind: 'list', rows: [ROW_FIRST, ROW_SECOND] },
    entry: ENTRY_READY,
    ...overrides,
  }
  const handlers: Handlers = {
    'onUpdate:period': vi.fn(),
    onRetryStats: vi.fn(),
    onRetryUpcoming: vi.fn(),
    onRetryPast: vi.fn(),
    onOpenPractice: vi.fn(),
    onCheckIns: vi.fn(),
    onEnter: vi.fn(),
    onRetryMeeting: vi.fn(),
    onMoveMeeting: vi.fn(),
    onCreatePractice: vi.fn(),
    onOpenGroups: vi.fn(),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(MasterWebDashboard, { ...props, ...handlers }),
  }).use(createTestI18n())
  app.mount(host)
  return handlers
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

// The U+00A0 / U+202F / U+2009 that Intl puts into dates and numbers vary by ICU build.
function norm(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[\u00A0\u202F\u2009]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tiles(): Array<{ label: string; value: string; delta: string }> {
  return Array.from(host?.querySelectorAll('[data-testid="figure-tile"]') ?? []).map((tile) => ({
    label: norm(tile.querySelector('.figure-tile__label')?.textContent),
    value: norm(tile.querySelector('.figure-tile__value')?.textContent),
    delta: norm(tile.querySelector('.delta__value')?.textContent),
  }))
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => norm(b.textContent) === label,
  )
}

function mustButton(label: string): HTMLButtonElement {
  const found = button(label)
  if (!found) throw new Error(`no button «${label}»`)
  return found
}

function rows(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [])
}

function cellsOf(row: HTMLElement | undefined): string[] {
  return Array.from(row?.querySelectorAll('[role="cell"]') ?? []).map((cell) =>
    norm(cell.textContent),
  )
}

function cardTitle(): string | undefined {
  const title = host?.querySelector('[data-testid="master-web-nearest"] .console-card__title')
  return title ? norm(title.textContent) : undefined
}

describe('the figures', () => {
  it('writes each figure with its change against the period before', () => {
    mount()

    expect(tiles()).toEqual([
      { label: 'Практики', value: '12', delta: '+23%' },
      { label: 'Участники', value: '148', delta: '-9%' },
    ])
  })

  it('has no change for a zero figure, whatever the server sends, and keeps the real one', () => {
    mount({
      stats: {
        ...STATS,
        practices_count: 0,
        practices_delta_pct: -100,
        participants_count: 5,
        participants_delta_pct: 40,
      },
    })

    expect(tiles()).toEqual([
      { label: 'Практики', value: '0', delta: '' },
      { label: 'Участники', value: '5', delta: '+40%' },
    ])
  })

  it('reads the words of a change from the cabinet catalog, not the console one', () => {
    // The cabinet's zone carries no console strings (they would join the startup bundle): put
    // other words in the console's keys and the tiles must not show them.
    const consoleWords = (vsPrevious: string, none: string) => ({
      console: { delta: { vsPrevious, none } },
    })
    // The catalog object is merged in place: put the real words back by value.
    const real = consoleWords(t('console.delta.vsPrevious'), t('console.delta.none'))
    i18n.global.mergeLocaleMessage('ru', consoleWords('CONSOLE', 'CONSOLE'))
    try {
      mount({ stats: { ...STATS, participants_count: 0 } })

      const words = Array.from(
        host?.querySelectorAll(
          '[data-testid="delta"] .delta__vs, [data-testid="delta"] .velo-sr-only',
        ) ?? [],
      ).map((el) => norm(el.textContent))
      expect(words).toEqual(['к прошлому периоду', 'нет данных для сравнения'])
    } finally {
      i18n.global.mergeLocaleMessage('ru', real)
    }
  })

  it('reads a dash until the figures arrive', () => {
    mount({ stats: null })

    expect(tiles().map((tile) => tile.value)).toEqual(['—', '—'])
  })

  it('puts a failed read in place of the tiles, keeps the way to the groups and retries', () => {
    const handlers = mount({ statsFailed: true })

    expect(tiles()).toEqual([])
    expect(
      norm(host?.querySelector('[data-testid="master-web-stats-failed"]')?.textContent),
    ).toContain('Нет связи')
    mustButton('Повторить').click()
    mustButton('Мои группы').click()

    expect(handlers.onRetryStats).toHaveBeenCalledTimes(1)
    expect(handlers.onOpenGroups).toHaveBeenCalledTimes(1)
  })

  it('switches the period to another one and ignores a click on the current one', () => {
    const handlers = mount({ period: 'week' })

    mustButton('Неделя').click()
    expect(handlers['onUpdate:period']).not.toHaveBeenCalled()

    mustButton('Квартал').click()
    expect(handlers['onUpdate:period']).toHaveBeenCalledExactlyOnceWith('quarter')
  })
})

describe('the nearest practices', () => {
  it('has a row per practice with its day, length, seats and check-ins', () => {
    mount()

    expect(rows().map((row) => norm(row.textContent))).toEqual([
      expect.stringContaining('Утренняя йога'),
      expect.stringContaining('Вечерняя медитация'),
    ])
    const first = norm(rows()[0]?.textContent)
    expect(first).toContain('05.12 • 12:00')
    expect(first).toContain('1 час')
    expect(first).toContain('3 / 15')
    // The check-ins cell: 2 of 15 seats; a practice that carries no count has a dash, not "0/2".
    expect(cellsOf(rows()[0]).at(3)).toBe('2/15')
    expect(cellsOf(rows()[1]).at(3)).toBe('—')
  })

  it("writes the row's meta under the name", () => {
    mount({ nearest: { kind: 'list', rows: [ROW_SERIES] } })

    expect(norm(rows()[0]?.textContent)).toContain('Пн, Ср, Пт · Осталось 5 из 8 занятий')
  })

  it('writes nothing under the name for a row without a meta', () => {
    mount({ nearest: { kind: 'list', rows: [ROW_FIRST] } })

    expect(
      rows()[0]?.querySelector('.master-web-dashboard__practice .master-web-dashboard__meta'),
    ).toBeNull()
  })

  it('keeps the seats readable under the name, for the tablet where their column is folded', () => {
    mount()

    const seats = rows().map((row) =>
      norm(
        row.querySelector('.master-web-dashboard__practice .master-web-dashboard__seats')
          ?.textContent,
      ),
    )
    expect(seats).toEqual(['Записано 3 / 15', 'Записано 2 / 2'])
  })

  it('keeps the check-ins readable under the name too, and writes none where there is no count', () => {
    mount()

    const arrived = rows().map((row) =>
      row.querySelector('.master-web-dashboard__practice .master-web-dashboard__arrived'),
    )
    expect(norm(arrived[0]?.textContent)).toBe(
      `${t('masterScreens.masterDashboard.web.columns.checkins')} 2/15`,
    )
    expect(arrived[1]).toBeNull()
  })

  it('folds the seats column on a tablet, as the console tables do', () => {
    mount()

    const header = Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).find(
      (cell) => norm(cell.textContent) === 'Записано',
    )
    expect(header?.classList.contains('console-table__cell--secondary')).toBe(true)
  })

  const HEADINGS: Array<[string, MasterDashboardNearest, string | undefined]> = [
    ['two practices', { kind: 'list', rows: [ROW_FIRST, ROW_SECOND] }, 'Ближайшие практики'],
    ['one practice', { kind: 'list', rows: [ROW_FIRST] }, 'Ближайшая практика'],
    ['a loader of the upcoming list', { kind: 'loading', titled: true }, 'Ближайшая практика'],
    ['a loader of the past list', { kind: 'loading', titled: false }, undefined],
  ]

  it.each(HEADINGS)('is headed by the count (%s)', (_case, nearest, title) => {
    mount({ nearest })

    expect(cardTitle()).toBe(title)
  })

  it('opens a practice from its row, but not from its buttons', () => {
    const handlers = mount()

    rows()[1]?.click()
    expect(handlers.onOpenPractice).toHaveBeenCalledExactlyOnceWith(P_SECOND)
    handlers.onOpenPractice.mockClear()

    const checkIns = Array.from(rows()[0]?.querySelectorAll('button') ?? []).find(
      (b) => norm(b.textContent) === 'Check-ins',
    )
    checkIns?.click()
    // Enter or Space pressed on the button is the button's, and the row is not told.
    checkIns?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    checkIns?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))

    expect(handlers.onCheckIns).toHaveBeenCalledExactlyOnceWith(P_FIRST)
    expect(handlers.onOpenPractice).not.toHaveBeenCalled()
  })

  it('opens a practice from the Enter key on its row', () => {
    const handlers = mount()

    rows()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(handlers.onOpenPractice).toHaveBeenCalledExactlyOnceWith(P_FIRST)
  })

  describe('the call', () => {
    it('enters a ready meeting and holds the button while it is still being made', () => {
      const states: Record<string, 'ready' | 'pending'> = { p1: 'ready', p2: 'pending' }
      const handlers = mount({
        entry: { ...ENTRY_READY, stateFor: (p) => states[p.id] ?? 'ready' },
      })

      const [ready, pending] = Array.from(host?.querySelectorAll('button') ?? []).filter(
        (b) => norm(b.textContent) === 'Начать',
      )
      expect(pending?.disabled).toBe(true)
      expect(ready?.disabled).toBe(false)
      ready?.click()

      expect(handlers.onEnter).toHaveBeenCalledExactlyOnceWith(P_FIRST)
    })

    const FAILED_P2 = (p: PracticeResponse): 'retry' | 'ready' =>
      p.id === 'p2' ? 'retry' : 'ready'
    const FAILED_NOTE = (p: PracticeResponse): string | null =>
      p.id === 'p2' ? 'Не удалось создать встречу' : null

    it("names a failed meeting in its row and swaps that row's button for a retry", () => {
      mount({ entry: { ...ENTRY_READY, stateFor: FAILED_P2, noteFor: FAILED_NOTE } })

      expect(norm(rows()[1]?.textContent)).toContain('Не удалось создать встречу')
      const labels = (row: HTMLElement | undefined): string[] =>
        Array.from(row?.querySelectorAll('button') ?? []).map((b) => norm(b.textContent))
      expect(labels(rows()[1])).toEqual(['Повторить', 'Check-ins'])
      // The other row keeps its button.
      expect(labels(rows()[0])).toEqual(['Начать', 'Check-ins'])
    })

    it('retries the meeting of the row it stands in', () => {
      const handlers = mount({
        entry: { ...ENTRY_READY, stateFor: FAILED_P2, noteFor: FAILED_NOTE },
      })

      mustButton('Повторить').click()

      expect(handlers.onRetryMeeting).toHaveBeenCalledExactlyOnceWith(P_SECOND)
    })

    it('holds the retry while it runs', () => {
      mount({ entry: { ...ENTRY_READY, retryingId: 'p2', stateFor: FAILED_P2 } })

      expect(mustButton('Повторить').disabled).toBe(true)
    })

    it('offers the move beside the way in of the row whose call did not open (FE-505)', () => {
      const handlers = mount({
        entry: { ...ENTRY_READY, offersMove: (p) => p.id === 'p2' },
      })

      const buttons = (row: HTMLElement | undefined) =>
        Array.from(row?.querySelectorAll('button') ?? [])
      expect(buttons(rows()[0])).toHaveLength(2)
      expect(buttons(rows()[1])).toHaveLength(3)
      expect(norm(buttons(rows()[1])[0]?.textContent)).toBe('Начать')
      buttons(rows()[1])[1]?.click()

      expect(handlers.onMoveMeeting).toHaveBeenCalledExactlyOnceWith(P_SECOND)
    })

    it('has neither the call nor a retry when the practice has none', () => {
      mount({ entry: { ...ENTRY_READY, stateFor: () => 'none' } })

      expect(button('Начать')).toBeUndefined()
      expect(button('Повторить')).toBeUndefined()
      expect(button('Check-ins')).toBeDefined()
    })
  })

  describe('before there is a list', () => {
    it('shows a loader', () => {
      mount({ nearest: { kind: 'loading', titled: true } })

      expect(host?.querySelector('[data-testid="master-web-nearest-loading"]')).not.toBeNull()
      expect(rows()).toEqual([])
    })

    it.each([
      ['upcoming', 'onRetryUpcoming', 'onRetryPast'],
      ['past', 'onRetryPast', 'onRetryUpcoming'],
    ] as const)(
      'says a failed %s list failed and retries that list only',
      (retry, called, other) => {
        const handlers = mount({
          nearest: { kind: 'failed', titled: true, text: 'Сервер недоступен', retry },
        })

        expect(
          norm(host?.querySelector('[data-testid="master-web-nearest-failed"]')?.textContent),
        ).toContain('Сервер недоступен')
        // A failed list is not "no practices": no offer to create one.
        expect(button('Создать практику')).toBeUndefined()
        mustButton('Повторить').click()

        expect(handlers[called]).toHaveBeenCalledTimes(1)
        expect(handlers[other]).not.toHaveBeenCalled()
      },
    )

    it.each([
      [true, 'Данных пока нет — создайте первую практику'],
      [false, 'Нет предстоящих практик'],
    ])('for a master who is new = %s says so and offers to create one', (newMaster, line) => {
      const handlers = mount({ nearest: { kind: 'empty', newMaster } })

      expect(
        norm(host?.querySelector('[data-testid="master-web-nearest-empty"]')?.textContent),
      ).toBe(line)
      mustButton('Создать практику').click()

      expect(handlers.onCreatePractice).toHaveBeenCalledTimes(1)
    })
  })
})
