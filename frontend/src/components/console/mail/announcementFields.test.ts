// =============================================================================
// VELO Frontend -- a button's link (FE-367)
// =============================================================================

import { describe, expect, it } from 'vitest'
import { isButtonUrl } from '@/components/console/mail/announcementFields'

describe('isButtonUrl', () => {
  it.each(['/', '/master/finance', '/open/p_abc?tab=1', 'https://example.com/a?b=c'])(
    'takes %s',
    (url) => {
      expect(isButtonUrl(url)).toBe(true)
    },
  )

  it.each([
    'master/finance',
    '//example.com',
    '/\\example.com',
    'http://example.com',
    'https://',
    'https:///path',
    'javascript:alert(1)',
    '/a b',
  ])('refuses %s', (url) => {
    expect(isButtonUrl(url)).toBe(false)
  })
})
