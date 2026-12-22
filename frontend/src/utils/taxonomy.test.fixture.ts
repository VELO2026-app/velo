// =============================================================================
// VELO Frontend -- a catalog for tests, as GET /taxonomy answers it (FE-374)
// =============================================================================
// Test-only: imported by *.test.ts, never by the app (the app lists no
// direction and no style of its own).
// =============================================================================

import type { TaxonomyListResponse } from '@/api/taxonomy'

/** `[value, label]` of one catalog style. */
type StyleRow = readonly [value: string, label: string]

/** `[value, label, styles]` of one catalog direction. */
export type DirectionRow = readonly [value: string, label: string, styles?: readonly StyleRow[]]

/** An active catalog holding the rows, in the order given. */
export function catalogOf(...rows: DirectionRow[]): TaxonomyListResponse {
  return {
    directions: rows.map(([value, label, styles = []], order) => ({
      id: `direction-${value}`,
      value,
      label,
      description: '',
      display_order: order,
      is_active: true,
      source: 'seed',
      styles: styles.map(([styleValue, styleLabel], styleOrder) => ({
        id: `style-${value}-${styleValue}`,
        direction_id: `direction-${value}`,
        value: styleValue,
        label: styleLabel,
        display_order: styleOrder,
        is_active: true,
        source: 'seed',
      })),
    })),
  }
}

/** Meditation and yoga with two styles each, breathwork with none. */
export const TEST_CATALOG: TaxonomyListResponse = catalogOf(
  [
    'meditation',
    'Медитация',
    [
      ['silence', 'Медитация молчания'],
      ['presence', 'Медитация присутствия'],
    ],
  ],
  [
    'yoga',
    'Йога',
    [
      ['hatha', 'Хатха-йога'],
      ['kundalini', 'Кундалини-йога'],
    ],
  ],
  ['breathwork', 'Дыхательные практики'],
)
