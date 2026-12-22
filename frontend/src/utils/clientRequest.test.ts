// hasClientRequest (FE-483): a request is worth a block only with a topic or the own words.
import { describe, expect, it } from 'vitest'
import { hasClientRequest } from '@/utils/clientRequest'

const SLEEP = { id: 'sleep', label: 'Sleep' }

describe('hasClientRequest', () => {
  it('is false without a request', () => {
    expect(hasClientRequest(null)).toBe(false)
    expect(hasClientRequest(undefined)).toBe(false)
  })

  it('is false for a request with no topic and no words', () => {
    expect(hasClientRequest({ topics: [], text: null })).toBe(false)
    expect(hasClientRequest({ topics: [], text: '' })).toBe(false)
  })

  it('is true with a topic or with the own words', () => {
    expect(hasClientRequest({ topics: [SLEEP], text: null })).toBe(true)
    expect(hasClientRequest({ topics: [], text: 'Sleep badly' })).toBe(true)
  })
})
