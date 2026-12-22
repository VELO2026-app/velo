// =============================================================================
// VELO Frontend -- practiceOptions.ts Unit Tests (catalog options, FE-374)
// =============================================================================
//
// catalogDirectionOptions / catalogStylesForDirection turn the server catalog
// into the options a picker offers. There is no list of their own behind them:
// an unknown catalog offers nothing.
//
// Pure functions -- no fetching, no module-level state, no mocking needed.
// =============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import {
  catalogDirectionOptions,
  catalogStylesForDirection,
  directionDisplayLabel,
  styleDisplayLabel,
  audienceOptions,
  formatUtcOffset,
} from '@/utils/practiceOptions'
import { setLocale } from '@/locales'
import type { TaxonomyListResponse } from '@/api/taxonomy'

const CATALOG_WITH_CUSTOM_DIRECTION: TaxonomyListResponse = {
  directions: [
    {
      id: 'd1',
      value: 'yoga',
      label: 'Йога',
      description: '',
      display_order: 0,
      is_active: true,
      source: 'seed',
      styles: [
        {
          id: 's1',
          direction_id: 'd1',
          value: 'hatha',
          label: 'Хатха-йога',
          display_order: 0,
          is_active: true,
          source: 'seed',
        },
      ],
    },
    {
      id: 'd2',
      value: 'therapy',
      label: 'Терапия',
      description: '',
      display_order: 1,
      is_active: true,
      source: 'custom',
      styles: [
        {
          id: 's2',
          direction_id: 'd2',
          value: 'grounding',
          label: 'Заземление',
          display_order: 0,
          is_active: true,
          source: 'custom',
        },
      ],
    },
  ],
}

describe('catalogDirectionOptions', () => {
  it('offers nothing while the catalog is unknown', () => {
    expect(catalogDirectionOptions(null)).toEqual([])
  })

  it('offers exactly the catalog rows, in the order the server gives them', () => {
    expect(catalogDirectionOptions(CATALOG_WITH_CUSTOM_DIRECTION)).toEqual([
      { value: 'yoga', label: 'Йога' },
      { value: 'therapy', label: 'Терапия' },
    ])
  })

  it('offers nothing for an empty catalog', () => {
    expect(catalogDirectionOptions({ directions: [] })).toEqual([])
  })
})

describe('catalogStylesForDirection', () => {
  it('returns [] when no direction is selected', () => {
    expect(catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, undefined)).toEqual([])
    expect(catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, null)).toEqual([])
    expect(catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, '')).toEqual([])
  })

  it('offers nothing while the catalog is unknown', () => {
    expect(catalogStylesForDirection(null, 'yoga')).toEqual([])
  })

  it('offers a catalog-only style under its catalog-only direction', () => {
    const styles = catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, 'therapy')
    expect(styles).toEqual([{ value: 'grounding', label: 'Заземление' }])
  })

  it('offers only the styles the catalog lists, not the ones the app can name', () => {
    const styles = catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, 'yoga')
    expect(styles).toEqual([{ value: 'hatha', label: 'Хатха-йога' }])
  })

  it('returns [] for a direction the catalog does not list', () => {
    expect(catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, 'meditation')).toEqual([])
  })
})

// tz-i18n + BE-165 patch: the DB catalog serves ONE label per row (the ru
// storage canon). The display mapping renders KNOWN values through the
// live-locale seed label and keeps the server label only for catalog-only
// additions -- so the method picker/filter/form options follow the interface
// language without forking the stored vocabulary.
describe('catalog label display mapping (directionDisplayLabel/styleDisplayLabel)', () => {
  afterEach(async () => {
    await setLocale('ru')
  })

  it('a known direction renders the ACTIVE locale label, not the server one', async () => {
    await setLocale('en')
    // Server sends its ru canon label; the seed key wins for display.
    expect(directionDisplayLabel('yoga', 'Йога')).toBe('Yoga')
    // A catalog-only addition no seed key names -- the server label stands.
    expect(directionDisplayLabel('custom_a1b2c3d4', 'Исцеление')).toBe('Исцеление')
  })

  it('a catalog-only direction with a RANDOM slug takes the live wording when its ru label is a seed one', async () => {
    // An own method the admin approved into the catalog: the slug is generated
    // (`custom_<8 hex>`), only the label ties it to the seed key
    // (i18n:display.direction.therapy).
    const stored = 'Терапия'
    await setLocale('en')
    expect(directionDisplayLabel('custom_n8xq7g2q', stored)).toBe('Therapy')
    await setLocale('uk')
    expect(directionDisplayLabel('custom_n8xq7g2q', stored)).toBe('Терапія')
    await setLocale('ru')
    expect(directionDisplayLabel('custom_n8xq7g2q', stored)).toBe(stored)
  })

  it('a known style renders the ACTIVE locale label, not the server one', async () => {
    await setLocale('en')
    expect(styleDisplayLabel('hatha', 'Хатха-йога')).toBe('Hatha yoga')
    expect(styleDisplayLabel('grounding', 'Заземление')).toBe('Заземление')
  })

  it('the option builders resolve labels through the same mapping', async () => {
    await setLocale('en')
    const directions = catalogDirectionOptions(CATALOG_WITH_CUSTOM_DIRECTION)
    expect(directions).toContainEqual({ value: 'yoga', label: 'Yoga' })
    expect(directions).toContainEqual({ value: 'therapy', label: 'Therapy' })
    const styles = catalogStylesForDirection(CATALOG_WITH_CUSTOM_DIRECTION, 'yoga')
    expect(styles).toEqual([{ value: 'hatha', label: 'Hatha yoga' }])
    // ...and back to ru the same builders render the canon labels again.
    await setLocale('ru')
    expect(catalogDirectionOptions(CATALOG_WITH_CUSTOM_DIRECTION)).toContainEqual({
      value: 'yoga',
      label: 'Йога',
    })
  })
})

describe('audienceOptions', () => {
  it('offers the three kinds without schools and adds «Школы» with them', () => {
    expect(audienceOptions(false).map((o) => o.value)).toEqual(['public', 'students', 'groups'])
    const withSchools = audienceOptions(true)
    expect(withSchools.map((o) => o.value)).toEqual(['public', 'students', 'groups', 'schools'])
    expect(withSchools.at(-1)?.label).toBe('Школы')
  })
})

describe('formatUtcOffset', () => {
  const winter = new Date('2026-01-15T12:00:00Z')

  it.each([
    ['UTC', 'UTC\u00B10'],
    ['Europe/Moscow', 'UTC+3'],
    ['America/New_York', 'UTC-5'],
    ['Asia/Kolkata', 'UTC+5:30'],
    ['Asia/Kathmandu', 'UTC+5:45'],
    ['Not/AZone', 'UTC'],
  ])('%s -> %s', (iana, label) => {
    expect(formatUtcOffset(iana, winter)).toBe(label)
  })
})
