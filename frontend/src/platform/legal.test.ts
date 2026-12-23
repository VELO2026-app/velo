// =============================================================================
// VELO Frontend -- the brand's legal documents, the reads (FE-194)
// =============================================================================
//
// "There are no documents" and "the documents could not be read" are two
// answers: the second has a retry. Neither lets a person past a consent.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLegalDocuments, getLegalText, LegalTextMissingError } from '@/platform/legal'
import { ApiNetworkError, ApiResponseError } from '@/api/client'

const TERMS = {
  id: 'terms',
  set: 'user',
  version: '1.0',
  effective_from: '2026-12-01',
  title: { ru: 'T-ru', uk: 'T-uk', en: 'T-en' },
}

const fetchMock = vi.fn<typeof fetch>()

function answer(body: string, type = 'application/json', status = 200): void {
  fetchMock.mockResolvedValue(new Response(body, { status, headers: { 'content-type': type } }))
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getLegalDocuments', () => {
  it('gives the documents in the order of the brand', async () => {
    const offer = { ...TERMS, id: 'master-agreement', set: 'master' }
    answer(JSON.stringify({ documents: [offer, TERMS] }))

    expect((await getLegalDocuments()).map((doc) => doc.id)).toEqual(['master-agreement', 'terms'])
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/texts/legal/index.json')
  })

  it('is empty when the package has no legal documents', async () => {
    answer('', 'text/plain', 404)
    await expect(getLegalDocuments()).resolves.toEqual([])
  })

  it.each([
    ['a page in place of the file', '<!doctype html>', 'text/html; charset=utf-8', 200],
    ['a file that is not JSON', '{"documents": [', 'application/json', 200],
    ['an index without a list', '{}', 'application/json', 200],
    [
      'a document without its version',
      JSON.stringify({ documents: [TERMS, { ...TERMS, version: undefined }] }),
      'application/json',
      200,
    ],
    ['a server error', '', 'text/plain', 502],
  ])('%s is a failed read, not an empty list', async (_, body, type, status) => {
    answer(body, type, status)
    await expect(getLegalDocuments()).rejects.toBeInstanceOf(ApiResponseError)
  })

  it('a lost connection is a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getLegalDocuments()).rejects.toBeInstanceOf(ApiNetworkError)
  })
})

describe('getLegalText', () => {
  it('reads the text of that version in that language', async () => {
    answer('# T-uk\n\nText.', 'text/markdown')
    await expect(getLegalText('terms', '1.0', 'uk')).resolves.toBe('# T-uk\n\nText.')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/texts/legal/terms/1.0/uk.md')
  })

  it.each([
    ['no such file', '', 404],
    ['an empty file', ' \n', 200],
  ])('%s: the text is missing', async (_, body, status) => {
    answer(body, 'text/markdown', status)
    await expect(getLegalText('terms', '1.0', 'uk')).rejects.toBeInstanceOf(LegalTextMissingError)
  })

  it('a page in place of the text is a failed read, not the text', async () => {
    answer('<!doctype html>', 'text/html')
    await expect(getLegalText('terms', '1.0', 'uk')).rejects.toBeInstanceOf(ApiResponseError)
  })

  it('works where AbortSignal.timeout does not exist (older iOS webviews)', async () => {
    const own = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout')
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: undefined })
    try {
      answer('Text', 'text/markdown')
      await expect(getLegalText('terms', '1.0', 'uk')).resolves.toBe('Text')
    } finally {
      if (own) Object.defineProperty(AbortSignal, 'timeout', own)
    }
  })

  describe('the time a read may take', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    /** Rejects when the reader gives up. */
    const given = (init?: RequestInit) =>
      new Promise<never>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })

    it.each([
      ['no answer', (init?: RequestInit) => given(init)],
      [
        'an answer whose body stalls',
        async (init?: RequestInit) => Object.assign(new Response(''), { text: () => given(init) }),
      ],
    ])('%s ends as a network error', async (_, stalled) => {
      fetchMock.mockImplementation((_url, init) => stalled(init))
      const read = getLegalText('terms', '1.0', 'uk')
      const failed = expect(read).rejects.toBeInstanceOf(ApiNetworkError)
      await vi.advanceTimersByTimeAsync(15_000)
      await failed
    })

    it('leaves no timer behind', async () => {
      answer('Text', 'text/markdown')
      await getLegalText('terms', '1.0', 'uk')
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
