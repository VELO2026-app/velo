// =============================================================================
// VELO Frontend -- usePracticeTaxonomyOptions (FE-157, FE-374)
// =============================================================================
//
// keepConfirmedPick is the one rule behind CreatePracticeView's template copy
// and the re-filter of a pick: it survives only while the confirmed set allows
// it, otherwise the backend refuses it on submit (direction_not_confirmed /
// style_not_confirmed). catalogRefusalField reads the backend's catalog
// refusals, which carry no code of their own. The pickers themselves are
// pinned through the screen suites; what those cannot stage -- a catalog that
// has never answered in this session -- is here.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import { effectScope, nextTick, reactive, shallowRef } from 'vue'
import { ApiResponseError } from '@/api/client'
import type { TaxonomyListResponse } from '@/api/taxonomy'
import {
  catalogRefusalField,
  keepConfirmedPick,
  usePracticeTaxonomyOptions,
} from '@/composables/usePracticeTaxonomyOptions'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'
import { TEST_CATALOG } from '@/utils/taxonomy.test.fixture'

const catalog = shallowRef<TaxonomyListResponse | null>(null)
vi.mock('@/composables/queries/master', async () => {
  const { ref } = await import('vue')
  return { useMasterProfile: () => ({ loaded: ref(true) }) }
})
vi.mock('@/composables/queries/taxonomy', async () => {
  const { computed, ref } = await import('vue')
  return {
    useTaxonomyCatalog: () => ({
      catalog: computed(() => catalog.value),
      loading: ref(false),
      failed: ref(false),
      reload: async () => {},
    }),
  }
})

const confirmed = {
  directions: ['yoga', 'breathwork'],
  styles: { yoga: ['hatha'] },
}

describe('usePracticeTaxonomyOptions before the first catalog', () => {
  it('a pick made meanwhile (a restored draft) is judged by the catalog, not dropped before it', async () => {
    const form = reactive({ direction: '', style: '' })
    const scope = effectScope()
    scope.run(() => usePracticeTaxonomyOptions(form, () => ['Йога', 'Йога — Хатха-йога']))

    Object.assign(form, { direction: 'yoga', style: 'hatha' })
    await nextTick()
    expect(form).toEqual({ direction: 'yoga', style: 'hatha' })

    applyTaxonomyCatalog(TEST_CATALOG)
    catalog.value = TEST_CATALOG
    await nextTick()
    expect(form).toEqual({ direction: 'yoga', style: 'hatha' })
    scope.stop()
  })
})

describe('keepConfirmedPick', () => {
  it('keeps a confirmed direction and style', () => {
    expect(keepConfirmedPick(confirmed, 'yoga', 'hatha')).toEqual({
      direction: 'yoga',
      style: 'hatha',
    })
  })

  it('drops a style the direction does not confirm, keeps the direction', () => {
    expect(keepConfirmedPick(confirmed, 'yoga', 'vinyasa')).toEqual({
      direction: 'yoga',
      style: '',
    })
  })

  it('a direction confirmed WITHOUT styles offers none', () => {
    expect(keepConfirmedPick(confirmed, 'breathwork', 'hatha')).toEqual({
      direction: 'breathwork',
      style: '',
    })
  })

  it('an unconfirmed direction takes its style with it', () => {
    expect(keepConfirmedPick(confirmed, 'meditation', 'hatha')).toEqual({
      direction: '',
      style: '',
    })
  })

  it('an unknown confirmed set keeps nothing (fail closed)', () => {
    expect(keepConfirmedPick(null, 'yoga', 'hatha')).toEqual({ direction: '', style: '' })
  })
})

// The texts are the backend's own (practices/service.py), the suffix is the
// request id api/client.ts appends.
describe('catalogRefusalField', () => {
  const refusal = (detail: string, status = 400) =>
    new ApiResponseError(status, detail, 'bad_request')

  it.each([
    "direction 'tantra' is not an active direction of the catalog (GET /api/v1/taxonomy lists them)",
    "direction 'tantra' is no longer an active direction of the catalog; choose an active direction to set a style (code ab12cd)",
  ])('reads a direction refusal: %s', (detail) => {
    expect(catalogRefusalField(refusal(detail))).toBe('direction')
  })

  it.each([
    "style for direction 'yoga' must be one of ['hatha'], got 'yin'",
    "direction 'breathwork' does not admit a style; got 'box' (code ab12cd)",
  ])('reads a style refusal: %s', (detail) => {
    expect(catalogRefusalField(refusal(detail))).toBe('style')
  })

  it('leaves every other failure to the toast', () => {
    expect(catalogRefusalField(refusal('Cannot edit a deleted practice'))).toBeNull()
    expect(
      catalogRefusalField(refusal("direction 'x' does not admit a style; got 'y'", 409)),
    ).toBeNull()
    expect(catalogRefusalField(new Error("direction 'x' does not admit a style"))).toBeNull()
  })
})
