// @vitest-environment happy-dom
// =============================================================================
// VELO Frontend -- MasterWebPracticeDetail (FE-433)
// =============================================================================
//
// The master's practice at the computer workplace, drawn from the console's components. It owns no
// data: the view hands it the practice, the attendance read, the reviews and the Zoom entry, and it
// answers with events. MasterPracticeDetailView.test.ts drives the whole screen through it; what
// is pinned here is what only the component decides:
//   1. The state badge: the lifecycle words and tones, an unknown status read as "upcoming".
//   2. The figures: a dash until the attendance arrives, the free seats never below zero, the
//      infinity sign for a practice without a limit.
//   3. The participants table: the check-in column only on a finished practice, a status the
//      screen has no word for shown as it came, the empty and failed states.
//   4. The practice data: a fact the practice does not have is not drawn as an empty line; the text
//      blocks and the link card appear only with their text.
//   5. The reviews: which "more" button is due, and that each of the buttons asks its own thing.
// Time is not read here: the dates arrive as finished strings.
// =============================================================================

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createApp, h, type App } from 'vue'
import { createTestI18n } from '@/locales/testing'
import MasterWebPracticeDetail, {
  type PracticeDetailReviews,
  type PracticeDetailZoom,
} from '@/components/masterWeb/MasterWebPracticeDetail.vue'
import type { AttendanceItemResponse, AttendanceResponse, PracticeResponse } from '@/api/types'

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'm1',
    practice_type: 'live',
    status: 'scheduled',
    title: 'Утренняя йога',
    description: null,
    scheduled_at: '2026-12-05T12:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 10,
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

function member(
  n: number,
  overrides: Partial<AttendanceItemResponse> = {},
): AttendanceItemResponse {
  return {
    booking_id: `b${n}`,
    user_id: `user_${n}0000000`,
    status: 'confirmed',
    joined_at: null,
    left_at: null,
    user_display_name: `Участник ${n}`,
    user_avatar_url: null,
    checkin: null,
    email: null,
    companies: [],
    request: null,
    ...overrides,
  }
}

function attendance(overrides: Partial<AttendanceResponse> = {}): AttendanceResponse {
  return {
    practice_id: 'p1',
    total: 2,
    attended: 0,
    no_show: 0,
    pending: 2,
    items: [member(1), member(2)],
    ...overrides,
  }
}

const NO_REVIEWS: PracticeDetailReviews = {
  items: [],
  total: 0,
  loading: false,
  failed: false,
  more: null,
}

const ZOOM_NONE: PracticeDetailZoom = {
  shown: false,
  state: 'pending',
  retrying: false,
  label: 'Zoom',
  movable: false,
}

let app: App | null = null
let host: HTMLElement | null = null

/** A listener the test can read back: it takes whatever the component emits. */
type Spy = Mock<(...args: unknown[]) => void>

interface Handlers {
  onZoom: Spy
  onRetryZoom: Spy
  onMoveToZoom: Spy
  onEdit: Spy
  onDestructive: Spy
  onCheckIns: Spy
  onAttendance: Spy
  onRetryAttendance: Spy
  onRetryReviews: Spy
  onExpandReviews: Spy
  onMoreReviews: Spy
  onCopyLink: Spy
}

interface Props {
  practice: PracticeResponse
  isPast: boolean
  attendance: AttendanceResponse | null
  attendanceFailed: boolean
  whenLabel: string
  durationLabel: string
  directionName: string | null
  difficultyLabel: string
  recurrenceLabel: string | null
  ratingPcts: null
  reviews: PracticeDetailReviews
  zoom: PracticeDetailZoom
  publicLink: string | null
  copying: boolean
  destructiveLabel: string
}

function mount(overrides: Partial<Props> = {}): Handlers {
  const props: Props = {
    practice: practice(),
    isPast: false,
    attendance: attendance(),
    attendanceFailed: false,
    whenLabel: '5 декабря, 12:00',
    durationLabel: '60 минут',
    directionName: null,
    difficultyLabel: '',
    recurrenceLabel: null,
    ratingPcts: null,
    reviews: NO_REVIEWS,
    zoom: ZOOM_NONE,
    publicLink: null,
    copying: false,
    destructiveLabel: 'Отменить практику',
    ...overrides,
  }
  const handlers: Handlers = {
    onZoom: vi.fn(),
    onRetryZoom: vi.fn(),
    onMoveToZoom: vi.fn(),
    onEdit: vi.fn(),
    onDestructive: vi.fn(),
    onCheckIns: vi.fn(),
    onAttendance: vi.fn(),
    onRetryAttendance: vi.fn(),
    onRetryReviews: vi.fn(),
    onExpandReviews: vi.fn(),
    onMoreReviews: vi.fn(),
    onCopyLink: vi.fn(),
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(MasterWebPracticeDetail, { ...props, ...handlers }),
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

function norm(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[\u00a0\u202f\u2009]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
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

function figures(): string[][] {
  return Array.from(host?.querySelectorAll('.console-stat') ?? []).map((stat) => [
    norm(stat.querySelector('.console-stat__label')?.textContent),
    norm(stat.querySelector('.console-stat__value')?.textContent),
  ])
}

function state(): string {
  return norm(host?.querySelector('[data-testid="master-web-practice-state"]')?.textContent)
}

function factLabels(): string[] {
  return Array.from(host?.querySelectorAll('.master-web-practice__fact dt') ?? []).map((dt) =>
    norm(dt.textContent),
  )
}

function columnHeads(): string[] {
  return Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map((cell) =>
    norm(cell.textContent),
  )
}

// FE-476: the build with the difficulty hidden (the alt layout, Goodo).
const difficulty = vi.hoisted(() => ({ shown: true }))
vi.mock('@/utils/sessionDifficulty', () => ({
  isDifficultyShown: () => difficulty.shown,
}))
afterEach(() => {
  difficulty.shown = true
})

describe('the state badge', () => {
  it.each([
    ['draft', 'Черновик'],
    ['scheduled', 'Предстоит'],
    ['live', 'Идёт'],
  ])('reads %s as «%s»', (status, word) => {
    mount({ practice: practice({ status: status as PracticeResponse['status'] }) })

    expect(state()).toBe(word)
  })

  it.each([
    ['completed', 'Завершена'],
    ['cancelled', 'Отменена'],
  ])('reads a past %s practice as «%s»', (status, word) => {
    mount({ practice: practice({ status: status as PracticeResponse['status'] }), isPast: true })

    expect(state()).toBe(word)
  })

  it('reads a status it has no word for as an upcoming practice, not as its raw name', () => {
    mount({ practice: practice({ status: 'pending_review' as PracticeResponse['status'] }) })

    expect(state()).toBe('Предстоит')
    // The badge itself, not the info-toned booking badge of the participants under it.
    expect(
      host
        ?.querySelector('[data-testid="master-web-practice-state"]')
        ?.classList.contains('console-badge--info'),
    ).toBe(true)
  })
})

describe('the figures', () => {
  it('are dashes until the attendance arrives, whatever the capacity', () => {
    mount({ attendance: null })

    expect(figures()).toEqual([
      ['Записалось', '—'],
      ['Свободно', '—'],
    ])
  })

  it('never show a negative number of free seats', () => {
    mount({
      practice: practice({ max_participants: 2 }),
      attendance: attendance({ total: 5 }),
    })

    expect(figures()[1]).toEqual(['Свободно', '0'])
  })

  it('show the infinity sign for a practice without a limit, with or without the attendance', () => {
    mount({ practice: practice({ max_participants: null }), attendance: null })

    expect(figures()[1]).toEqual(['Свободно', '∞'])
    expect(norm(host?.querySelector('.master-web-practice__fact:last-child dd')?.textContent)).toBe(
      '∞',
    )
  })

  it('count the attended and the no-shows of a finished practice instead of the free seats', () => {
    mount({
      practice: practice({ status: 'completed' }),
      isPast: true,
      attendance: attendance({ total: 7, attended: 5, no_show: 2 }),
    })

    expect(figures()).toEqual([
      ['Записалось', '7'],
      ['Присутствовало', '5'],
      ['Не пришли', '2'],
    ])
  })
})

describe('the participants', () => {
  it('have no check-in column before the practice has happened', () => {
    mount()

    expect(columnHeads()).toEqual(['Участник', 'Статус'])
  })

  it('show the address under the name of a participant who has one (FE-489)', () => {
    mount({
      attendance: attendance({ items: [member(1, { email: 'client@example.com' }), member(2)] }),
    })

    const rows = Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? [])
    expect(
      rows.map((row) => row.querySelector('[data-testid="client-email"]')?.textContent),
    ).toEqual(['client@example.com', undefined])
  })

  it('show the request under the name of a participant who has one (FE-483)', () => {
    mount({
      attendance: attendance({
        items: [
          member(1, {
            request: {
              topics: [
                { id: 'sleep', label: 'Сон' },
                { id: 'anxiety', label: 'Тревога' },
              ],
              text: 'Плохо сплю',
            },
          }),
          member(2),
        ],
      }),
    })

    const rows = Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? [])
    expect(
      rows.map((row) => row.querySelector('[data-testid="client-request"]')?.textContent),
    ).toEqual([expect.stringContaining('Цели: Сон, Тревога'), undefined])
  })

  it('have one after it, and a mood face only where a check-in was left', () => {
    mount({
      practice: practice({ status: 'completed' }),
      isPast: true,
      attendance: attendance({
        items: [
          member(1, { status: 'attended', checkin: { mood: 9, comment: null } }),
          member(2, { status: 'attended' }),
        ],
      }),
    })

    expect(columnHeads()).toEqual(['Участник', 'Check-in', 'Статус'])
    const cells = Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(
      (row) => row.querySelectorAll('[role="cell"]')[1],
    )
    expect(cells[0]?.querySelector('svg, img')).not.toBeNull()
    expect(norm(cells[1]?.textContent)).toBe('—')
  })

  it('show a status the screen has no word for as it came', () => {
    mount({
      attendance: attendance({
        items: [member(1, { status: 'waitlisted' as AttendanceItemResponse['status'] })],
      }),
    })

    const badge = host?.querySelector('[data-testid="console-table-row"] .console-badge')
    expect(norm(badge?.textContent)).toBe('waitlisted')
    expect(badge?.classList.contains('console-badge--muted')).toBe(true)
  })

  it('call a participant with no name by the start of the account id', () => {
    mount({
      attendance: attendance({ items: [member(1, { user_display_name: null })] }),
    })

    expect(norm(host?.querySelector('.person-cell__name')?.textContent)).toBe('#user_100')
  })

  it('say that nobody has booked, with a table of nothing but its head', () => {
    mount({ attendance: attendance({ total: 0, items: [] }) })

    expect(norm(host?.textContent)).toContain('Пока никто не записался')
    expect(host?.querySelectorAll('[data-testid="console-table-row"]')).toHaveLength(0)
  })

  it('wait on a loader while the retry of the attendance is in flight', () => {
    mount({ attendance: null })

    expect(host?.querySelector('.console-loading')).not.toBeNull()
    expect(host?.querySelector('[role="table"]')).toBeNull()
  })

  it('show the failure in place of the table, and the button asks the view to read it again', () => {
    const handlers = mount({ attendance: null, attendanceFailed: true })

    expect(
      host?.querySelector('[data-testid="master-web-practice-attendance-failed"]'),
    ).not.toBeNull()
    expect(host?.querySelector('[role="table"]')).toBeNull()
    mustButton('Повторить').click()

    expect(handlers.onRetryAttendance).toHaveBeenCalledOnce()
  })
})

describe('the practice data', () => {
  it('draws only the facts the practice has', () => {
    mount()
    expect(factLabels()).toEqual(['Когда', 'Длительность', 'Мест'])

    app?.unmount()
    host?.remove()
    mount({ directionName: 'Йога', difficultyLabel: 'Начальный', recurrenceLabel: 'Пн, Ср' })
    expect(factLabels()).toEqual([
      'Когда',
      'Длительность',
      'Направление',
      'Сложность',
      'Повторение',
      'Мест',
    ])
  })

  it('draws no difficulty while the build hides it (FE-476)', () => {
    difficulty.shown = false
    mount({ directionName: 'Йога', difficultyLabel: 'Начальный' })
    expect(factLabels()).toEqual(['Когда', 'Длительность', 'Направление', 'Мест'])
  })

  it('draws a text block only when the practice has its text, in the order of the phone', () => {
    mount({
      practice: practice({
        description: 'О дыхании',
        contraindications: '',
        what_to_prepare: 'Коврик',
      }),
    })

    const titles = Array.from(host?.querySelectorAll('.console-card__title') ?? []).map((el) =>
      norm(el.textContent),
    )
    expect(titles).toEqual(['Участники', 'Подробности', 'Описание', 'Что подготовить'])
  })

  it('draws the link card only with a link, and the button asks the view to copy it', () => {
    mount()
    expect(host?.querySelector('[data-testid="master-web-practice-link"]')).toBeNull()

    app?.unmount()
    host?.remove()
    const handlers = mount({ publicLink: 'https://velo.example/z/Ab12' })
    mustButton('Копировать').click()

    expect(handlers.onCopyLink).toHaveBeenCalledOnce()
  })

  it('says beside the link whom it lets in (FE-504)', () => {
    mount({
      practice: { ...practice(), link_access: 'booked' },
      publicLink: 'https://velo.example/z/Ab12',
    })

    expect(
      host?.querySelector('[data-testid="master-web-practice-link"] p')?.textContent,
    ).toContain('masterScreens.masterPracticeDetail.shareLinkHintBooked')
  })
})

describe('the actions', () => {
  it('of an upcoming practice are Zoom, edit and the destructive one, with the view own word', () => {
    const handlers = mount({
      zoom: { shown: true, state: 'ready', retrying: false, label: 'Zoom', movable: false },
      destructiveLabel: 'Удалить',
    })

    mustButton('Zoom').click()
    mustButton('Редактировать').click()
    mustButton('Удалить').click()

    expect(handlers.onZoom).toHaveBeenCalledOnce()
    expect(handlers.onEdit).toHaveBeenCalledOnce()
    expect(handlers.onDestructive).toHaveBeenCalledOnce()
    expect(button('Check-ins')).toBeUndefined()
  })

  it('wait for the meeting: Zoom is disabled while it is being created', () => {
    mount({
      zoom: { shown: true, state: 'pending', retrying: false, label: 'Zoom', movable: false },
    })

    expect(mustButton('Zoom').disabled).toBe(true)
  })

  it('turn Zoom into the retry when the meeting failed, and block it while the retry runs', () => {
    const handlers = mount({
      zoom: { shown: true, state: 'failed', retrying: false, label: 'Zoom', movable: false },
    })

    expect(button('Zoom')).toBeUndefined()
    expect(norm(host?.textContent)).toContain('Не удалось создать встречу Zoom')
    mustButton('Повторить').click()
    expect(handlers.onRetryZoom).toHaveBeenCalledOnce()

    app?.unmount()
    host?.remove()
    mount({ zoom: { shown: true, state: 'failed', retrying: true, label: 'Zoom', movable: false } })
    expect(mustButton('Повторить').disabled).toBe(true)
  })

  it('offer the move beside the way in when the call did not open (FE-505)', () => {
    const handlers = mount({
      zoom: { shown: true, state: 'ready', retrying: false, label: 'Начать', movable: true },
    })

    const way = mustButton('Начать')
    ;(way.nextElementSibling as HTMLButtonElement).click()

    expect(handlers.onMoveToZoom).toHaveBeenCalledOnce()
    expect(handlers.onZoom).not.toHaveBeenCalled()
  })

  it('offer no Zoom at all when the view says it is not shown', () => {
    mount({
      zoom: { shown: false, state: 'failed', retrying: false, label: 'Zoom', movable: false },
    })

    expect(button('Zoom')).toBeUndefined()
    expect(button('Повторить')).toBeUndefined()
    expect(norm(host?.textContent)).not.toContain('Не удалось создать встречу Zoom')
  })

  it('of a finished practice are the check-ins and the attendance, nothing that changes it', () => {
    const handlers = mount({
      practice: practice({ status: 'completed' }),
      isPast: true,
      zoom: { shown: true, state: 'ready', retrying: false, label: 'Zoom', movable: false },
    })

    mustButton('Check-ins').click()
    mustButton('Посещаемость').click()

    expect(handlers.onCheckIns).toHaveBeenCalledOnce()
    expect(handlers.onAttendance).toHaveBeenCalledOnce()
    expect(button('Редактировать')).toBeUndefined()
    expect(button('Отменить практику')).toBeUndefined()
    expect(button('Zoom')).toBeUndefined()
  })
})

describe('the reviews of a finished practice', () => {
  const finished = {
    practice: practice({ status: 'completed' }),
    isPast: true,
  }

  function reviews(overrides: Partial<PracticeDetailReviews>): PracticeDetailReviews {
    return { ...NO_REVIEWS, ...overrides }
  }

  it('are not drawn before the practice has happened', () => {
    mount()

    expect(host?.querySelector('[data-testid="master-web-practice-reviews"]')).toBeNull()
  })

  it('wait on a loader while the first page is in flight, and the empty text does not flash', () => {
    mount({ ...finished, reviews: reviews({ loading: true }) })

    expect(
      host?.querySelector('[data-testid="master-web-practice-reviews"] .console-loading'),
    ).not.toBeNull()
    expect(norm(host?.textContent)).not.toContain('Отзывов пока нет')
  })

  it('ask the view to read again after a failure, which is not "no reviews yet"', () => {
    const handlers = mount({ ...finished, reviews: reviews({ failed: true }) })

    expect(norm(host?.textContent)).not.toContain('Отзывов пока нет')
    mustButton('Повторить').click()
    expect(handlers.onRetryReviews).toHaveBeenCalledOnce()
  })

  it('open the page already read with the first button, and ask for the next one with the second', () => {
    const handlers = mount({ ...finished, reviews: reviews({ more: 'expand' }) })
    mustButton('посмотреть еще').click()
    expect(handlers.onExpandReviews).toHaveBeenCalledOnce()
    expect(handlers.onMoreReviews).not.toHaveBeenCalled()

    app?.unmount()
    host?.remove()
    const next = mount({ ...finished, reviews: reviews({ more: 'next' }) })
    mustButton('Показать ещё').click()
    expect(next.onMoreReviews).toHaveBeenCalledOnce()
    expect(next.onExpandReviews).not.toHaveBeenCalled()
  })

  it('show no "more" button once everything is shown', () => {
    mount({ ...finished, reviews: reviews({}) })

    expect(button('посмотреть еще')).toBeUndefined()
    expect(button('Показать ещё')).toBeUndefined()
  })
})

describe('a long audience warning', () => {
  it('stands only on an upcoming practice', () => {
    mount({ practice: practice({ audience_unavailable: true }) })
    expect(host?.querySelector('[data-testid="master-web-practice-audience"]')).not.toBeNull()

    app?.unmount()
    host?.remove()
    mount({
      practice: practice({ status: 'completed', audience_unavailable: true }),
      isPast: true,
    })
    expect(host?.querySelector('[data-testid="master-web-practice-audience"]')).toBeNull()
  })
})

// The Goodo skin renames "practice" to "session" through its text overlay, and the overlay (the
// goodo-brand package) holds no line for the card's own keys: a word of the base catalog reaches
// Goodo as it stands. So the words the card adds say nothing of a practice.
describe('the card words that carry no skin-specific word', () => {
  type Tree = { [key: string]: string | Tree }
  const catalogs = import.meta.glob<{ masterScreens: { masterPracticeDetail: { web: Tree } } }>(
    '../../locales/*/master.json',
    { eager: true, import: 'default' },
  )

  function lines(tree: Tree, path = ''): Array<[string, string]> {
    return Object.entries(tree).flatMap(([key, value]) =>
      typeof value === 'string' ? [[path + key, value]] : lines(value, `${path}${key}.`),
    )
  }

  it('hold no "practice" in any language', () => {
    const found = Object.entries(catalogs).flatMap(([file, catalog]) =>
      lines(catalog.masterScreens.masterPracticeDetail.web).map(
        ([key, text]) => [file.split('/').at(-2) ?? file, key, text] as const,
      ),
    )

    // Not a vacuous pass: the three languages are all read and the block has its lines.
    expect([...new Set(found.map(([locale]) => locale))].sort()).toEqual(['en', 'ru', 'uk'])
    expect(found.length).toBeGreaterThan(30)
    expect(found.filter(([, , text]) => /практик|практиц|practic/i.test(text))).toEqual([])
  })
})
