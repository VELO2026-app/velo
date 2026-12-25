// =============================================================================
// VELO Frontend -- errorMessages.ts: refusals worded only by the brands (FE-536)
// =============================================================================
// The codes of BE-424 (a taken slot) and BE-428 (a rename in the catalog). The
// core holds no words for them: they are brand keys (brand-keys.json, BE-409),
// and the phrase comes with the instance's texts package. The suite's catalogs
// are the core's, so the package is stood in for by an overlay.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiResponseError } from '@/api/client'
import { ERROR_CODES } from '@/api/errorMessages'
import { extractApiError } from '@/composables/useApiError'
import { applyInstanceOverrides } from '@/locales'
import brandKeys from '@/locales/brand-keys.json'

const CODES = [
  'practice_slot_taken',
  'series_slot_taken',
  'taxonomy_label_taken',
  'taxonomy_label_separator',
]

describe('a refusal worded by the brands', () => {
  it.each(CODES)('%s is a catalog code whose key is a brand key', (code) => {
    expect(ERROR_CODES).toContain(code)
    expect(brandKeys.keys).toContain(`errors.${code}`)
  })

  it("reads as the package's phrase instead of the screen's fallback", () => {
    applyInstanceOverrides({ ru: { errors: { series_slot_taken: 'Brand words' } } })

    const refusal = new ApiResponseError(409, 'raw detail', 'series_slot_taken')

    expect(extractApiError(refusal, 'fallback')).toBe('Brand words')
  })
})
