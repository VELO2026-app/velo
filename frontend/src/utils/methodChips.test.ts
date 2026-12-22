// =============================================================================
// VELO Frontend -- methodChips unit tests (FE-61/62/63/64)
// =============================================================================
// Boundary cases of the stored-string -> chip mapping: the FE-64 dedup pairs
// the product named ("Meditation/of silence", "Yoga/Kundalini"), a style without
// the direction word, a bare direction, the degenerate style==direction, and
// the honest fallbacks (custom text, legacy bare style string). Icon identity
// is asserted by component reference — the same barrel imports the view uses.
// The strings are recognized by the server catalog (FE-374), applied below.
// =============================================================================

import { describe, it, expect, beforeAll } from 'vitest'
import { methodChipFor, shortStyleLabel } from '@/utils/methodChips'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'
import { catalogOf } from '@/utils/taxonomy.test.fixture'
import {
  IconBreathwork,
  IconCircles,
  IconDirectionDefault,
  IconMeditation,
  IconYoga,
} from '@/components/icons'

beforeAll(() => {
  applyTaxonomyCatalog(
    catalogOf(
      ['meditation', 'Медитация', [['silence', 'Медитация молчания']]],
      [
        'yoga',
        'Йога',
        [
          ['kundalini', 'Кундалини-йога'],
          ['vinyasa', 'Виньяса'],
        ],
      ],
      ['breathwork', 'Дыхательные практики'],
      ['circles', 'Круги', [['womens', 'Женский круг']]],
    ),
  )
})

describe('methodChipFor -- stored string -> icon + short label', () => {
  it('a stored catalog value reads as its row, icon included (FE-192)', () => {
    expect(methodChipFor('meditation — silence')).toEqual({
      icon: IconMeditation,
      label: 'Молчания',
    })
    expect(methodChipFor('breathwork')).toEqual({
      icon: IconBreathwork,
      label: 'Дыхательные практики',
    })
  })

  it('«Медитация — Медитация молчания»: direction word stripped from the style', () => {
    const chip = methodChipFor('Медитация — Медитация молчания')
    expect(chip.icon).toBe(IconMeditation)
    expect(chip.label).toBe('Молчания')
  })

  it('«Йога — Кундалини-йога»: dash-embedded word stripped too', () => {
    const chip = methodChipFor('Йога — Кундалини-йога')
    expect(chip.icon).toBe(IconYoga)
    expect(chip.label).toBe('Кундалини')
  })

  it('«Йога — Виньяса»: a style without the direction word passes through', () => {
    const chip = methodChipFor('Йога — Виньяса')
    expect(chip.icon).toBe(IconYoga)
    expect(chip.label).toBe('Виньяса')
  })

  it('bare direction: direction label, no stripping', () => {
    const chip = methodChipFor('Дыхательные практики')
    expect(chip.icon).toBe(IconBreathwork)
    expect(chip.label).toBe('Дыхательные практики')
  })

  it('«Медитация — Медитация» is not a producible pair: the parser surfaces it verbatim under the default direction icon', () => {
    // parseMethods maps a "Direction — Style" string only when BOTH halves
    // resolve — the direction label "Meditation" is not a known style under
    // meditation, so the whole string is custom text. The wizard cannot emit
    // such a pair; the style==direction collapse lives in shortStyleLabel
    // (tested above) for catalog-provided styles whose label repeats the
    // direction.
    const chip = methodChipFor('Медитация — Медитация')
    expect(chip.icon).toBe(IconDirectionDefault)
    expect(chip.label).toBe('Медитация — Медитация')
  })

  it('«Круги — Женский круг»: word stem is NOT stripped (full label only)', () => {
    const chip = methodChipFor('Круги — Женский круг')
    expect(chip.icon).toBe(IconCircles)
    expect(chip.label).toBe('Женский круг')
  })

  it('custom / unknown string: default direction icon (FE-216), verbatim label', () => {
    const chip = methodChipFor('Мой уникальный метод')
    expect(chip.icon).toBe(IconDirectionDefault)
    expect(chip.label).toBe('Мой уникальный метод')
  })

  it('legacy bare style string: unknown to the direction parser, verbatim', () => {
    const chip = methodChipFor('Йога-нидра')
    expect(chip.icon).toBe(IconDirectionDefault)
    expect(chip.label).toBe('Йога-нидра')
  })
})

describe('shortStyleLabel -- the FE-64 dedup rule', () => {
  it('is case-insensitive on the direction word', () => {
    expect(shortStyleLabel('медитация', 'медитация молчания')).toBe('Молчания')
  })

  it('trims separator residue after the strip', () => {
    expect(shortStyleLabel('Йога', 'Хатха-йога')).toBe('Хатха')
    expect(shortStyleLabel('Йога', 'Йога-нидра')).toBe('Нидра')
  })

  it('collapses a style that is exactly the direction back to the direction', () => {
    expect(shortStyleLabel('Медитация', 'Медитация')).toBe('Медитация')
  })

  it('leaves unrelated labels untouched', () => {
    expect(shortStyleLabel('Медитация', 'Звуковая медитация')).toBe('Звуковая')
    expect(shortStyleLabel('Круги', 'Круг шеринга')).toBe('Круг шеринга')
  })
})
