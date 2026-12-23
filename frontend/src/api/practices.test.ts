// =============================================================================
// VELO Frontend -- api/practices.ts getPractices query string (FE-482)
// =============================================================================
//
// The calendar's facets travel as repeated query params. The screens' tests
// mock getPractices whole, so a facet dropped from the wrapper's query is
// invisible to them: this file mocks the HTTP seam (@/api/client) and calls
// the real wrapper.
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelPractice, getPractices } from '@/api/practices'
import { api } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } }
})

function requestedQuery(): URLSearchParams {
  const url = String(vi.mocked(api.get).mock.calls[0]?.[0])
  return new URLSearchParams(url.split('?')[1] ?? '')
}

beforeEach(() => {
  vi.mocked(api.post).mockReset()
  vi.mocked(api.get).mockReset().mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
})

describe('getPractices -- the topic facet (FE-383)', () => {
  it('sends each topic id as its own repeated key', async () => {
    await getPractices({ topic: ['t1', 't2'] })

    expect(requestedQuery().getAll('topic')).toEqual(['t1', 't2'])
  })

  it('sends no topic key for an unset facet', async () => {
    await getPractices({ topic: undefined })
    expect(requestedQuery().has('topic')).toBe(false)
  })
})

describe('getPractices -- the language facet', () => {
  it('sends each language as its own repeated key, the stored endonym encoded', async () => {
    await getPractices({ language: ['English', 'Українська'] })

    expect(requestedQuery().getAll('language')).toEqual(['English', 'Українська'])
    expect(String(vi.mocked(api.get).mock.calls[0]?.[0])).toContain('language=English&language=')
  })

  it('sends no language key for an unset or empty facet: the whole feed', async () => {
    await getPractices({ language: undefined })
    expect(requestedQuery().has('language')).toBe(false)

    vi.mocked(api.get).mockClear()
    await getPractices({ language: [] })
    expect(requestedQuery().has('language')).toBe(false)
  })
})

describe('getPractices -- the gender facet', () => {
  it('sends the chosen gender, and no gender key when the facet is unset', async () => {
    await getPractices({ gender: 'female' })
    expect(requestedQuery().getAll('gender')).toEqual(['female'])

    vi.mocked(api.get).mockClear()
    await getPractices({ gender: undefined })
    expect(requestedQuery().has('gender')).toBe(false)
  })
})

describe('cancelPractice -- the word for a late cancellation (FE-385)', () => {
  const word = { agreed_with_client: true, reason: 'Ill' }

  it.each([
    ['the scope alone, with no key for a word that is not needed', undefined, { scope: 'this' }],
    ['the scope and the word', word, { scope: 'this', late_change: word }],
  ])('sends %s', async (_name, lateChange, body) => {
    await cancelPractice('p1', 'this', lateChange)

    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/practices/p1/cancel', body)
  })
})
