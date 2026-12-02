// =============================================================================
// VELO Frontend -- DiaryThreadCardAlt Tests (FE-303, the alt layout of the diary)
// =============================================================================
// Kind -> markup for the alt card (the same forms as DiaryThreadCard) and the CSS
// contract of the three numbers the task names: 5 px between the master's name and
// the verified mark, 6 px at the sides of the outcome tag, the tag centred on the
// row. happy-dom does not compute styles, so the CSS is read as text (the way
// styles/layout-grid.test.ts does) and the token values come from variables.css.
// =============================================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, afterEach } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import DiaryThreadCardAlt from '@/components/shared/DiaryThreadCardAlt.vue'
import { declarationsOf } from '@/styles/declarationsOf.test.fixture'
import type { DiaryFeedItem } from '@/api/types'

function feedItem(kind: string, snapshot: Record<string, unknown> = {}): DiaryFeedItem {
  return {
    id: 'e1',
    kind,
    occurred_at: '2026-07-16T10:30:00Z',
    source_type: 'diary_entry',
    source_id: 'src_1',
    snapshot,
    created_at: '2026-07-16T10:30:00Z',
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let taps: { item: DiaryFeedItem; editable: boolean }[] = []

function mountCard(item: DiaryFeedItem): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  taps = []
  const Wrapper = defineComponent({
    setup: () => () =>
      h(DiaryThreadCardAlt, {
        item,
        timezone: 'UTC',
        onTap: (p: { item: DiaryFeedItem; editable: boolean }) => taps.push(p),
      }),
  })
  app = createApp(Wrapper).use(createTestI18n())
  app.mount(host)
  return host
}

const q = <E extends HTMLElement = HTMLElement>(selector: string): E | null =>
  host?.querySelector<E>(selector) ?? null

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

const PRACTICE = {
  practice_title: 'Психолог КПТ',
  master_name: 'Alex Mindful',
  scheduled_at: '2026-07-16T19:00:00Z',
  duration_minutes: 45,
}

describe('DiaryThreadCardAlt -- booking line', () => {
  it('is inert status content with the two lines of the classic card, in the Caption role', () => {
    mountCard(feedItem('booking_confirmed', PRACTICE))
    const line = q('.tg--banner')
    expect(line?.tagName).toBe('DIV')
    expect(Array.from(line?.querySelectorAll('p') ?? []).map((p) => p.textContent?.trim())).toEqual(
      ['Вы записались на', '[Психолог КПТ с Alex Mindful]'],
    )
    expect(line?.querySelectorAll('.velo-type-caption')).toHaveLength(2)
  })

  it('the other banner kinds are the same outlined line', () => {
    mountCard(feedItem('booking_cancelled_by_user', PRACTICE))
    expect(q('.tg--banner')).not.toBeNull()
    expect(q('.tg--banner p')?.textContent?.trim()).toBe('Вы отменили запись')
  })
})

describe('DiaryThreadCardAlt -- check-in and feedback bubbles', () => {
  it('check-in: a button; the kind label is lowercase text-wise, the preview is the comment', () => {
    mountCard(feedItem('checkin', { mood: 6, comment_preview: 'пройшов тиждень' }))
    expect(q('.tg--checkin')?.tagName).toBe('BUTTON')
    expect(q('.tg--checkin .tg__kind')).not.toBeNull()
    expect(q('.tg--checkin .tg__line--sub')?.textContent?.trim()).toBe('пройшов тиждень')
    expect(q('.tg--checkin .velo-type-action-small')).not.toBeNull()
  })

  it('feedback: the same bubble mirrored; no comment falls back to the rating label', () => {
    mountCard(feedItem('feedback', { rating: 9 }))
    expect(q('.tg--feedback')).not.toBeNull()
    expect(q('.tg--feedback .tg__line--sub')?.textContent?.trim()).not.toBe('')
  })

  it('a tap hands the item over, not editable', () => {
    const item = feedItem('checkin', { mood: 6 })
    mountCard(item)
    q('.tg--checkin')?.click()
    expect(taps).toEqual([{ item, editable: false }])
  })
})

describe('DiaryThreadCardAlt -- practice card', () => {
  it('the verified mark follows the master name, only for a verified master', () => {
    mountCard(feedItem('practice_outcome', { ...PRACTICE, master_verified: true }))
    const row = q('.tg__master')
    // avatar, name, then the mark: the 5 px between the last two is the row's gap (CSS test below).
    expect(
      Array.from(row?.children ?? []).map((el) => el.className.toString().split(' ')[0]),
    ).toEqual(['tg__avatar', 'velo-type-caption', 'tg__verified'])
    expect(row?.children[1]?.textContent?.trim()).toBe('Alex Mindful')
  })

  it.each([
    ['false', { master_verified: false }],
    ['absent', {}],
    ['a string', { master_verified: 'true' }],
  ])('no mark when the snapshot says %s', (_, extra) => {
    mountCard(feedItem('practice_outcome', { ...PRACTICE, ...extra }))
    expect(q('.tg__verified')).toBeNull()
    expect(q('.tg__master-name')?.textContent?.trim()).toBe('Alex Mindful')
  })

  it('no master name, no master row', () => {
    mountCard(
      feedItem('practice_outcome', { practice_title: 'Йога', scheduled_at: PRACTICE.scheduled_at }),
    )
    expect(q('.tg__master')).toBeNull()
  })

  it('the meta row: time, duration, and the outcome tag with its check when attended', () => {
    mountCard(feedItem('practice_outcome', { ...PRACTICE, outcome_status: 'attended' }))
    const cells = Array.from(host?.querySelectorAll('.tg__cell') ?? []).map((c) =>
      c.textContent?.trim(),
    )
    expect(cells).toEqual(['19:00', '45 мин'])
    expect(q('.tg__status--attended svg')).not.toBeNull()
    expect(q('.tg__status--attended')?.textContent?.trim()).toBe('Вы пришли')
  })

  it('a miss: its own label, no check, the neutral tag', () => {
    mountCard(feedItem('practice_outcome', { ...PRACTICE, outcome_status: 'no_show' }))
    expect(q('.tg__status--no_show')).not.toBeNull()
    expect(q('.tg__status--no_show svg')).toBeNull()
    expect(q('.tg__status--attended')).toBeNull()
  })

  it('the practice title keeps its own case: it is not a kind label', () => {
    mountCard(feedItem('practice_outcome', PRACTICE))
    expect(q('.tg__prac-head .tg__line')?.textContent?.trim()).toBe('Психолог КПТ')
    expect(q('.tg__prac-head .tg__kind')).toBeNull()
  })
})

describe('DiaryThreadCardAlt -- note, dream and activity', () => {
  it('a note: the journal artwork in the tile, editable on tap', () => {
    const item = feedItem('note', { content_preview: 'сьогодні на роботі' })
    mountCard(item)
    expect(q('.tg__tile-art')).not.toBeNull()
    expect(q('.tg__entry-body .tg__line--sub')?.textContent?.trim()).toBe('сьогодні на роботі')
    q('.tg--entry')?.click()
    expect(taps).toEqual([{ item, editable: true }])
  })

  it('a dream keeps its own glyph, not the journal artwork', () => {
    mountCard(feedItem('dream', { content_preview: 'снилось море' }))
    expect(q('.tg__tile-art')).toBeNull()
    expect(q('.tg__tile svg')).not.toBeNull()
  })

  it('an activity: an inert card with the day, the time and the thoughts line', () => {
    mountCard(
      feedItem('external_activity', {
        activity_type: 'meditation',
        thoughts_preview: 'Я сходив до Сергія',
      }),
    )
    const card = q('.tg--activity')
    expect(card?.tagName).toBe('DIV')
    expect(
      Array.from(card?.querySelectorAll('.tg__cell') ?? []).map((c) => c.textContent?.trim()),
    ).toEqual(['16.07', '10:30'])
    expect(q('.tg__act-note')?.textContent?.trim()).toBe('Я сходив до Сергія')
    expect(q('.tg__act-title.tg__kind')).not.toBeNull()
  })

  it('no thoughts, no note line; a custom name keeps the case the user typed', () => {
    mountCard(
      feedItem('external_activity', { activity_type: 'custom', custom_activity_name: 'Баня' }),
    )
    expect(q('.tg__act-note')).toBeNull()
    expect(q('.tg__act-title')?.textContent?.trim()).toBe('Баня')
    expect(q('.tg__act-title.tg__kind')).toBeNull()
  })

  it('an unknown kind is the inert fallback chip, never a known card', () => {
    mountCard(feedItem('thread_started', { master_name: 'Alex' }))
    expect(q('.tg--fallback')).not.toBeNull()
    expect(q('button')).toBeNull()
  })
})

// -- the numbers the task names, locked on the stylesheet --------------------------------------

const SFC = readFileSync(
  join(process.cwd(), 'src/components/shared/DiaryThreadCardAlt.vue'),
  'utf8',
)
const CSS = /<style scoped>([\s\S]*?)<\/style>/.exec(SFC)?.[1] ?? ''
const TOKENS = readFileSync(join(process.cwd(), 'src/styles/variables.css'), 'utf8')
const token = (name: string): string =>
  new RegExp(`${name}:\\s*([^;]+);`).exec(TOKENS)?.[1]?.trim() ?? ''

describe('DiaryThreadCardAlt -- the spacing of the practice card (FE-303)', () => {
  it('5 px between the master name and the verified mark (and the avatar)', () => {
    expect(declarationsOf(CSS, '.tg__master')['gap']).toBe('var(--velo-gap-5)')
    expect(token('--velo-gap-5')).toBe('5px')
    expect(declarationsOf(CSS, '.tg__master')['display']).toBe('flex')
  })

  it('6 px at both sides of the outcome tag, its items centred', () => {
    const tag = declarationsOf(CSS, '.tg__status')
    expect(tag['padding']).toBe('0 var(--velo-gap-6)')
    expect(token('--velo-gap-6')).toBe('6px')
    expect(tag['align-items']).toBe('center')
  })

  it('the tag sits centred on the row of the time and the duration', () => {
    expect(declarationsOf(CSS, '.tg__prac-meta')['align-items']).toBe('center')
    expect(declarationsOf(CSS, '.tg__prac-meta')['display']).toBe('flex')
  })
})
