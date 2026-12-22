// =============================================================================
// VELO Frontend -- methodTaxonomy.ts Unit Tests
// =============================================================================
// R3/R4 regression (PROMPT №391): parseMethods used to DROP any string that
// didn't match the taxonomy (Q3=B); it now SURFACES it as the custom variant
// (Q3=A) so a master's own-variant entry (i18n:methodPicker.custom; e.g. the
// "therapy" custom-text fixtures pinned below) shows up in the picker instead
// of silently vanishing after submit / after admin approval.
//
// FE-374: the server catalog is the only thing a stored string is matched
// against.
//
// The applied catalog is MODULE state, so the file is ORDER-DEPENDENT by
// design: the cold-catalog block must run before anything applies one.
// Declaration order = execution order (no shuffle configured).
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  applyTaxonomyCatalog,
  directionLabel,
  ensureTaxonomyKnown,
  flattenMethods,
  methodDisplayLabel,
  newDirectionCandidates,
  parseMethods,
  primeMethodTaxonomyCatalog,
  resolveStyleLabel,
  taxonomyCatalogVersion,
} from '@/utils/methodTaxonomy'
import { getActiveTaxonomy } from '@/api/taxonomy'
import { TEST_CATALOG, catalogOf } from '@/utils/taxonomy.test.fixture'

vi.mock('@/api/taxonomy')

describe('before any catalog has been applied', () => {
  it('recognizes nothing -- no direction is known by the app itself', () => {
    const parsed = parseMethods(['Йога', 'Йога — Хатха-йога'])
    expect(parsed.directions).toEqual([])
    expect(parsed.custom).toEqual(['Йога', 'Йога — Хатха-йога'])
  })

  it('still shows a stored string as it is', () => {
    expect(methodDisplayLabel('Йога — Хатха-йога')).toBe('Йога — Хатха-йога')
  })

  it('writes a selection back unchanged, entry by entry', () => {
    const original = ['Йога', 'Йога — Хатха-йога']
    expect(flattenMethods(parseMethods(original))).toEqual(original)
  })

  it('ensureTaxonomyKnown says no when the catalog cannot be read', async () => {
    vi.mocked(getActiveTaxonomy).mockRejectedValueOnce(new Error('offline'))
    await expect(ensureTaxonomyKnown()).resolves.toBe(false)
  })

  it('ensureTaxonomyKnown reads the catalog and says yes', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValueOnce(TEST_CATALOG)
    await expect(ensureTaxonomyKnown()).resolves.toBe(true)
    expect(parseMethods(['Йога']).directions).toEqual(['yoga'])
  })

  it('ensureTaxonomyKnown asks for nothing once one is applied', async () => {
    vi.mocked(getActiveTaxonomy).mockClear()
    await expect(ensureTaxonomyKnown()).resolves.toBe(true)
    expect(getActiveTaxonomy).not.toHaveBeenCalled()
  })
})

describe('parseMethods', () => {
  beforeEach(() => applyTaxonomyCatalog(TEST_CATALOG))

  it('matches a bare direction label', () => {
    const parsed = parseMethods(['Йога'])
    expect(parsed.directions).toEqual(['yoga'])
    expect(parsed.styles).toEqual({})
    expect(parsed.customEnabled).toBe(false)
    expect(parsed.customText).toBe('')
  })

  it('matches a «Направление — Вид» pair', () => {
    const parsed = parseMethods(['Йога — Хатха-йога'])
    expect(parsed.directions).toEqual(['yoga'])
    expect(parsed.styles).toEqual({ yoga: ['hatha'] })
  })

  it('surfaces a single unmatched string as the custom variant (R3/R4)', () => {
    const parsed = parseMethods(['терапия'])
    expect(parsed.directions).toEqual([])
    expect(parsed.customEnabled).toBe(true)
    expect(parsed.customText).toBe('терапия')
  })

  it('surfaces a custom variant ALONGSIDE matched directions', () => {
    const parsed = parseMethods(['Йога', 'терапия'])
    expect(parsed.directions).toEqual(['yoga'])
    expect(parsed.customText).toBe('терапия')
  })

  it('surfaces an unmatched «Направление — Вид»-shaped string verbatim (not silently dropped)', () => {
    const parsed = parseMethods(['Йога — Несуществующий вид'])
    expect(parsed.directions).toEqual([])
    expect(parsed.customText).toBe('Йога — Несуществующий вид')
  })

  it('joins multiple unmatched strings for the one input and keeps them apart too', () => {
    const parsed = parseMethods(['терапия', 'пилатес'])
    expect(parsed.customText).toBe('терапия, пилатес')
    // FE-89: admin approval scopes or promotes each as its own direction.
    expect(parsed.custom).toEqual(['терапия', 'пилатес'])
  })

  it('ignores blank entries', () => {
    const parsed = parseMethods(['Йога', '', '   '])
    expect(parsed.directions).toEqual(['yoga'])
    expect(parsed.customEnabled).toBe(false)
  })

  it('does not find an inherited object key', () => {
    expect(parseMethods(['constructor']).directions).toEqual([])
  })

  it('reads catalog values only when asked to', () => {
    expect(parseMethods(['yoga — hatha', 'breathwork']).directions).toEqual([])

    const parsed = parseMethods(['yoga — hatha', 'breathwork'], { acceptValues: true })
    expect(parsed.directions).toEqual(['yoga', 'breathwork'])
    expect(parsed.styles).toEqual({ yoga: ['hatha'] })
    expect(parsed.custom).toEqual([])
  })

  it('does not confirm a value the catalog does not list, even when asked to read values', () => {
    const parsed = parseMethods(['tantra', 'yoga — nidra'], { acceptValues: true })
    expect(parsed.directions).toEqual([])
    expect(parsed.custom).toEqual(['tantra', 'yoga — nidra'])
  })
})

describe('parseMethods -> flattenMethods round-trip', () => {
  beforeEach(() => applyTaxonomyCatalog(TEST_CATALOG))

  it.each([
    [['Йога — Хатха-йога']],
    [['терапия']],
    [['Йога', 'терапия']],
    [['терапия', 'пилатес']],
  ])('is lossless for %j', (original) => {
    expect(flattenMethods(parseMethods(original))).toEqual(original)
  })

  it('emits the custom text as one entry once it has been edited', () => {
    const selection = parseMethods(['терапия', 'пилатес'])
    selection.customText = 'терапия, пилатес и дыхание'
    expect(flattenMethods(selection)).toEqual(['терапия, пилатес и дыхание'])
  })
})

describe('a catalog-only direction and style', () => {
  beforeEach(() => {
    applyTaxonomyCatalog(
      catalogOf(['custom_abc123', 'Гвоздестояние', [['custom_l40lb6fj', 'Продвинутый']]]),
    )
  })

  it('is matched, not custom (bug 2)', () => {
    expect(parseMethods(['Гвоздестояние — Продвинутый']).styles).toEqual({
      custom_abc123: ['custom_l40lb6fj'],
    })
  })

  it('flattens to the labels, not the slugs (bug 5 leak 2)', () => {
    const selection = parseMethods(['Гвоздестояние — Продвинутый'])
    expect(flattenMethods(selection)).toEqual(['Гвоздестояние — Продвинутый'])
  })

  it('is named by the catalog', () => {
    expect(directionLabel('custom_abc123')).toBe('Гвоздестояние')
    expect(resolveStyleLabel('custom_abc123', 'custom_l40lb6fj')).toBe('Продвинутый')
  })
})

describe('display of a value the catalog does not list', () => {
  beforeEach(() => applyTaxonomyCatalog(TEST_CATALOG))

  it('keeps the app wording of a seeded value', () => {
    expect(directionLabel('tantra')).toBe('Тантра')
    expect(resolveStyleLabel('yoga', 'nidra')).toBe('Йога-нидра')
  })

  it('never shows a raw slug', () => {
    expect(directionLabel('custom_gone0001')).toBe('Другое направление')
    expect(resolveStyleLabel('yoga', 'custom_gone0002')).toBe('Другой вид')
  })
})

// FE-192: a seed (goodo-brand seeds/demo.json) or a client of the API stores
// catalog values, not labels; on screen they read as the catalog's rows.
describe('display of a stored catalog value', () => {
  beforeEach(() => applyTaxonomyCatalog(TEST_CATALOG))

  it('reads a value pair and a bare value as their labels', () => {
    expect(methodDisplayLabel('meditation — presence')).toBe('Медитация — Медитация присутствия')
    expect(methodDisplayLabel('breathwork')).toBe('Дыхательные практики')
  })

  it('still reads a label pair, and keeps an unknown value verbatim', () => {
    expect(methodDisplayLabel('Йога — Хатха-йога')).toBe('Йога — Хатха-йога')
    expect(methodDisplayLabel('sound_healing')).toBe('sound_healing')
  })

  it('leaves storage on labels: the plain parse still surfaces a value as own text', () => {
    expect(parseMethods(['breathwork']).custom).toEqual(['breathwork'])
  })
})

describe('newDirectionCandidates', () => {
  beforeEach(() => applyTaxonomyCatalog(TEST_CATALOG))

  it('never offers a catalog value: its row exists (FE-192)', () => {
    expect(newDirectionCandidates(['breathwork', 'терапия'])).toEqual(['терапия'])
  })

  it('offers the bare strings the catalog does not list', () => {
    expect(newDirectionCandidates(['Йога', 'терапия', 'пилатес'])).toEqual(['терапия', 'пилатес'])
  })

  it('never offers a «Направление — Вид» pair: it is a switched-off or renamed row', () => {
    expect(newDirectionCandidates(['Тантра — Белая', 'Йога — Инь-йога'])).toEqual([])
  })
})

describe('applyTaxonomyCatalog', () => {
  it('bumps the version only when the rows change', () => {
    applyTaxonomyCatalog(TEST_CATALOG)
    const version = taxonomyCatalogVersion.value

    applyTaxonomyCatalog(structuredClone(TEST_CATALOG))
    expect(taxonomyCatalogVersion.value).toBe(version)

    applyTaxonomyCatalog(catalogOf(['yoga', 'Йога']))
    expect(taxonomyCatalogVersion.value).toBe(version + 1)
  })

  it('keeps the applied catalog when a later read fails', async () => {
    applyTaxonomyCatalog(TEST_CATALOG)
    vi.mocked(getActiveTaxonomy).mockRejectedValueOnce(new Error('offline'))

    await primeMethodTaxonomyCatalog()

    expect(parseMethods(['Йога']).directions).toEqual(['yoga'])
  })
})
