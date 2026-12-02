// =============================================================================
// VELO Frontend -- DiaryTimeline unit tests (FE-157 s1: per-row work)
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import DiaryTimeline from '@/components/shared/DiaryTimeline.vue'
import { IconDecor, IconDiaryMoon } from '@/components/icons'
import { declarationsOf } from '@/styles/declarationsOf.test.fixture'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DiaryFeedItem } from '@/api/types'

// The skin's layouts (contract 2.6): the one thing the alt tests turn. The core build has none.
const skin = vi.hoisted(() => ({ layouts: {} as Record<string, string> }))
vi.mock('virtual:skin-brand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('virtual:skin-brand')>()
  return {
    ...actual,
    get SKIN_LAYOUTS() {
      return skin.layouts
    },
  }
})

beforeEach(() => {
  skin.layouts = {}
})

const stubs = { DiaryThreadCard: { template: '<div class="card-stub" />' } }

function item(id: string, occurredAt: string): DiaryFeedItem {
  return { id, occurred_at: occurredAt } as unknown as DiaryFeedItem
}
// Newest-first, as the feed arrives: two on 2026-03-02, one on 2026-03-01.
const items = [
  item('c', '2026-03-02T12:00:00Z'),
  item('b', '2026-03-02T09:00:00Z'),
  item('a', '2026-03-01T09:00:00Z'),
]

const ids = (w: { findAll: (s: string) => { attributes: (n: string) => string | undefined }[] }) =>
  w.findAll('[data-entry-id]').map((e) => e.attributes('data-entry-id'))

describe('DiaryTimeline', () => {
  it('renders days chronologically, oldest first, one date node per day', () => {
    const w = mount(DiaryTimeline, { props: { items, timezone: 'UTC' }, global: { stubs } })
    expect(w.findAll('.timeline__date-node')).toHaveLength(2)
    expect(ids(w)).toEqual(['a', 'b', 'c'])
  })

  it('resolves pendingState once per row and renders it', () => {
    const pendingState = vi.fn((i: DiaryFeedItem) =>
      i.id === 'c' ? ('failed' as const) : undefined,
    )
    const w = mount(DiaryTimeline, {
      props: { items, timezone: 'UTC', pendingState },
      global: { stubs },
    })
    expect(pendingState).toHaveBeenCalledTimes(items.length)
    const failed = w.find('[data-entry-id="c"]')
    expect(failed.attributes('data-state')).toBe('failed')
    expect(failed.classes()).toContain('timeline__row--failed')
    expect(failed.find('.timeline__not-sent').exists()).toBe(true)
    expect(w.find('[data-entry-id="a"]').find('.timeline__not-sent').exists()).toBe(false)
  })
})

describe('DiaryTimeline -- the layout the skin picks (FE-303)', () => {
  const stubsOf = {
    DiaryThreadCard: { template: '<div class="card-classic" />' },
    DiaryThreadCardAlt: { template: '<div class="card-alt" />' },
  }
  const mountTimeline = () =>
    mount(DiaryTimeline, { props: { items, timezone: 'UTC' }, global: { stubs: stubsOf } })

  it('classic (no field): ornaments, decor links, the scaled rows and the classic card', () => {
    const w = mountTimeline()
    expect(w.find('.timeline--alt').exists()).toBe(false)
    expect(w.findAll('.card-classic')).toHaveLength(3)
    expect(w.find('.card-alt').exists()).toBe(false)
    expect(w.find('.timeline__dash').exists()).toBe(false)
    expect(w.find('.timeline__squiggle').exists()).toBe(false)
    expect(w.findAll('.timeline__row').every((row) => row.classes('diary-entry-scale'))).toBe(true)
  })

  it('alt: half-moons at both sides of each date, the curled arrow, a dash between two cards', () => {
    skin.layouts = { diary: 'alt' }
    const w = mountTimeline()
    expect(w.find('.timeline--alt').exists()).toBe(true)
    expect(w.findAll('.card-alt')).toHaveLength(3)
    expect(w.find('.card-classic').exists()).toBe(false)
    // Two days: a moon at each side of each date, and none of the classic flourishes.
    expect(w.findAll('.timeline__date-node')).toHaveLength(2)
    expect(w.findAllComponents(IconDiaryMoon).map((m) => m.props('part'))).toEqual([
      'left',
      'right',
      'left',
      'right',
    ])
    expect(w.findAllComponents(IconDecor)).toHaveLength(0)
    // The arrow after each date and one more before the second date.
    expect(w.findAll('.timeline__squiggle')).toHaveLength(3)
    // Day 1 holds one card, day 2 holds two: exactly one dash, between those two.
    expect(w.findAll('.timeline__dash')).toHaveLength(1)
  })

  it('alt: the date label rule sets no size, weight or line height, so the role class decides', () => {
    // A scoped rule on the label (0,2,0) outweighs the global .velo-type-heading (0,1,0): the
    // classic font properties may sit only on a rule the alt layout does not match.
    const css = /<style scoped>([\s\S]*?)<\/style>/.exec(
      readFileSync(join(process.cwd(), 'src/components/shared/DiaryTimeline.vue'), 'utf8'),
    )?.[1]
    if (css === undefined) throw new Error('DiaryTimeline.vue has no scoped style')
    const label = declarationsOf(css, '.timeline__date-label')
    for (const property of ['font-size', 'font-weight', 'line-height'])
      expect(label).not.toHaveProperty(property)
    expect(declarationsOf(css, '.timeline:not(.timeline--alt) .timeline__date-label')).toEqual({
      'font-size': 'var(--velo-fs-18)',
      'font-weight': 'var(--velo-fw-bold)',
      'line-height': '1',
    })
  })

  it('alt: the date takes the Heading role and the rows leave the diary entry scale', () => {
    skin.layouts = { diary: 'alt' }
    const w = mountTimeline()
    expect(w.findAll('.timeline__date-label').every((l) => l.classes('velo-type-heading'))).toBe(
      true,
    )
    expect(w.findAll('.timeline__row').some((row) => row.classes('diary-entry-scale'))).toBe(false)
  })
})
