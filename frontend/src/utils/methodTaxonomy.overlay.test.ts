// =============================================================================
// VELO Frontend -- stored method strings vs re-worded direction labels (FE-261)
// =============================================================================
// A stored `methods` string is the ru storage canon (the catalog label of the
// direction), whatever language the screen shows. The words on screen change:
// a texts package re-words them (Goodo says "sessions" for "practices"), a
// non-ru UI shows its own. The stored string must still resolve against the
// catalog, and a save must write the catalog label, not the screen's word.
// The overlay lives for the whole file: keep the cases independent of order.
// =============================================================================

import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { applyInstanceOverrides, setLocale } from '@/locales'
import {
  applyTaxonomyCatalog,
  directionLabel,
  flattenMethods,
  parseMethods,
} from '@/utils/methodTaxonomy'
import { catalogOf } from '@/utils/taxonomy.test.fixture'

beforeAll(() => {
  applyTaxonomyCatalog(
    catalogOf(['breathwork', 'Дыхательные практики'], ['yoga', 'Йога', [['hatha', 'Хатха-йога']]]),
  )
})

describe('a texts package re-words a direction', () => {
  beforeAll(() => {
    applyInstanceOverrides({ ru: { display: { direction: { breathwork: 'Дыхательные сессии' } } } })
  })

  it('the stored string still resolves, shown under the package wording', () => {
    const parsed = parseMethods(['Дыхательные практики', 'терапия'])

    expect(parsed.directions).toEqual(['breathwork'])
    expect(parsed.custom).toEqual(['терапия'])
    expect(directionLabel('breathwork')).toBe('Дыхательные сессии')
  })

  it('saving the parsed selection again writes the ru storage string, not the package wording', () => {
    const stored = ['Дыхательные практики', 'Йога — Хатха-йога']

    expect(flattenMethods(parseMethods(stored))).toEqual(stored)
  })
})

describe('a non-ru UI', () => {
  afterEach(async () => {
    await setLocale('ru')
  })

  it.each([
    ['en', 'Breathwork'],
    ['uk', 'Дихальні практики'],
  ])('%s: a stored ru string resolves to the direction and style', async (locale, dirLabel) => {
    await setLocale(locale)

    const parsed = parseMethods(['Дыхательные практики', 'Йога — Хатха-йога'])

    expect(parsed.directions).toEqual(['breathwork', 'yoga'])
    expect(parsed.styles).toEqual({ yoga: ['hatha'] })
    expect(parsed.customEnabled).toBe(false)
    expect(directionLabel('breathwork')).toBe(dirLabel)
  })

  it.each(['en', 'uk'])(
    '%s: saving the parsed selection again writes the ru storage string',
    async (locale) => {
      await setLocale(locale)
      const stored = ['Дыхательные практики', 'Йога — Хатха-йога']

      expect(flattenMethods(parseMethods(stored))).toEqual(stored)
    },
  )
})
