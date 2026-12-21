// =============================================================================
// VELO Frontend -- utils/console/taxonomySlug.ts Unit Tests (FE-262, FE-255)
// =============================================================================
//
// "One input, one slug" is pure: tested directly with an injected slug source.
// What the catalog screens do with it is ConsoleCatalogView.test.ts.
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { createCatalogAdd, newTaxonomySlug } from '@/utils/console/taxonomySlug'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'

interface Item {
  id: string
  value: string
}

function adder() {
  let n = 0
  const mint = vi.fn(() => `custom_s${++n}`)
  return { add: createCatalogAdd(mint), mint }
}

const refused = (): ApiResponseError => new ApiResponseError(400, 'already exists')
const nothing = async (): Promise<Item[]> => []

describe('newTaxonomySlug', () => {
  it('is a slug the admin API accepts', () => {
    expect(newTaxonomySlug()).toMatch(/^[a-z][a-z0-9_]{1,49}$/)
  })
})

describe('createCatalogAdd -- one input, one slug', () => {
  it('a landed add answers with the item; the next add takes a new slug', async () => {
    const { add } = adder()
    const create = vi.fn(async (value: string) => ({ id: value, value }))

    await add({ parts: ['A'], create, list: nothing })
    await add({ parts: ['A'], create, list: nothing })

    expect(create.mock.calls.map(([v]) => v)).toEqual(['custom_s1', 'custom_s2'])
  })

  it('a retry of the same parts after a lost answer sends the same slug', async () => {
    const { add } = adder()
    const create = vi.fn(async (_value: string): Promise<Item> => {
      throw new ApiTimeoutError()
    })

    await expect(add({ parts: ['A'], create, list: nothing })).rejects.toThrow(ApiTimeoutError)
    await expect(add({ parts: ['A'], create, list: nothing })).rejects.toThrow(ApiTimeoutError)

    expect(create.mock.calls.map(([v]) => v)).toEqual(['custom_s1', 'custom_s1'])
  })

  it('changed parts take a new slug', async () => {
    const { add } = adder()
    const create = vi.fn(async (_value: string): Promise<Item> => {
      throw new ApiNetworkError()
    })

    await expect(add({ parts: ['A', 'false'], create, list: nothing })).rejects.toThrow()
    await expect(add({ parts: ['A', 'true'], create, list: nothing })).rejects.toThrow()

    expect(create.mock.calls.map(([v]) => v)).toEqual(['custom_s1', 'custom_s2'])
  })

  it('a 400 to a re-sent slug that the catalog holds is the earlier add: its item is the answer', async () => {
    const { add } = adder()
    const landed: Item = { id: 'i_1', value: 'custom_s1' }
    const create = vi
      .fn<(value: string) => Promise<Item>>()
      .mockRejectedValueOnce(new ApiTimeoutError())
      .mockRejectedValueOnce(refused())
    const list = vi.fn(async () => [{ id: 'i_0', value: 'other' }, landed])

    await expect(add({ parts: ['A'], create, list })).rejects.toThrow(ApiTimeoutError)
    await expect(add({ parts: ['A'], create, list })).resolves.toBe(landed)

    // The first failure was no 400: the catalog was read once, after the retry.
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('a 400 to the first send of a slug is a refusal: no lookup, and the slug is dropped', async () => {
    const { add } = adder()
    const create = vi.fn(async (_value: string): Promise<Item> => {
      throw refused()
    })
    const list = vi.fn(nothing)

    await expect(add({ parts: ['A'], create, list })).rejects.toBeInstanceOf(ApiResponseError)
    await expect(add({ parts: ['A'], create, list })).rejects.toBeInstanceOf(ApiResponseError)

    expect(list).not.toHaveBeenCalled()
    expect(create.mock.calls.map(([v]) => v)).toEqual(['custom_s1', 'custom_s2'])
  })

  it('a 400 to a re-sent slug the catalog lacks, or a failed read, keeps the error and the slug', async () => {
    const { add } = adder()
    const create = vi
      .fn<(value: string) => Promise<Item>>()
      .mockRejectedValueOnce(new ApiTimeoutError())
      .mockRejectedValueOnce(refused())
      .mockRejectedValueOnce(refused())
      .mockRejectedValueOnce(new ApiTimeoutError())
    const list = vi
      .fn<() => Promise<Item[]>>()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new ApiNetworkError())

    await expect(add({ parts: ['A'], create, list })).rejects.toThrow(ApiTimeoutError)
    await expect(add({ parts: ['A'], create, list })).rejects.toBeInstanceOf(ApiResponseError)
    await expect(add({ parts: ['A'], create, list })).rejects.toBeInstanceOf(ApiResponseError)
    await expect(add({ parts: ['A'], create, list })).rejects.toThrow(ApiTimeoutError)

    expect(new Set(create.mock.calls.map(([v]) => v))).toEqual(new Set(['custom_s1']))
  })
})
