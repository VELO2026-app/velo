// =============================================================================
// VELO Frontend -- emailAuth.ts (FE-282): the email sign-in's refusals
// =============================================================================
// Each refusal of POST /api/v1/auth/email/login (BE-271, email_router.py)
// maps to one notice. The one that matters most: every 401 is the same
// invalid_credentials, whatever the miss was.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import { emailLoginNoticeFor } from './emailAuth'

describe('emailLoginNoticeFor', () => {
  it.each([
    [401, 'unauthorized', 'invalid_credentials'],
    [403, 'account_deactivated', 'deactivated'],
    [422, 'address_invalid', 'address_invalid'],
    [422, 'validation_error', 'invalid_credentials'],
    [429, 'too_many_requests', 'rate_limited'],
    [502, 'service_unavailable', 'unavailable'],
    [404, 'unknown', 'unavailable'],
    [500, 'internal_error', 'unavailable'],
  ] as const)('%i %s -> %s', (status, code, notice) => {
    expect(emailLoginNoticeFor(new ApiResponseError(status, 'x', code))).toBe(notice)
  })

  it('no answer is the network', () => {
    expect(emailLoginNoticeFor(new ApiNetworkError())).toBe('network')
    expect(emailLoginNoticeFor(new ApiTimeoutError())).toBe('network')
  })

  it('anything else is unavailable, never a code', () => {
    expect(emailLoginNoticeFor(new Error('boom'))).toBe('unavailable')
  })
})
