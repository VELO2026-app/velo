// =============================================================================
// VELO Frontend -- emailAuth.ts (FE-282): the email sign-in's refusals
// =============================================================================
// Each refusal of POST /api/v1/auth/email/login (BE-271, email_router.py)
// maps to one notice. The one that matters most: every 401 is the same
// invalid_credentials, whatever the miss was.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import {
  attemptsLeft,
  emailLoginNoticeFor,
  emailNoticePhrase,
  emailCodeFlowNoticeFor,
  passwordFit,
  waitMinutes,
} from './emailAuth'

describe('emailLoginNoticeFor', () => {
  it.each([
    [401, 'unauthorized', 'invalid_credentials'],
    [403, 'account_deactivated', 'deactivated'],
    [422, 'address_invalid', 'address_invalid'],
    [422, 'validation_error', 'invalid_credentials'],
    [429, 'too_many_requests', 'rate_limited'],
    [502, 'service_unavailable', 'unavailable'],
    [404, 'unknown', 'closed'],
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

describe('the password rules, counted as the backend counts them', () => {
  it('counts code points, not UTF-16 units: an emoji is one character', () => {
    expect('🔑'.length).toBe(2)
    // Ten emoji: 20 UTF-16 units, ten characters -- exactly the minimum.
    expect(passwordFit('🔑'.repeat(10))).toBe('ok')
    expect(passwordFit('пароль1234')).toBe('ok')
  })

  it('10 to 256 characters fit', () => {
    expect(passwordFit('')).toBe('short')
    expect(passwordFit('a'.repeat(9))).toBe('short')
    expect(passwordFit('a'.repeat(10))).toBe('ok')
    expect(passwordFit('a'.repeat(256))).toBe('ok')
    expect(passwordFit('a'.repeat(257))).toBe('long')
  })

  it('nine emoji are nine characters: short, though .length says 18', () => {
    expect(passwordFit('🔑'.repeat(9))).toBe('short')
    // 200 emoji: 400 UTF-16 units, yet 200 characters -- within the rule.
    expect(passwordFit('🔑'.repeat(200))).toBe('ok')
  })
})

describe('emailCodeFlowNoticeFor', () => {
  it.each([
    [422, 'address_invalid', 'address_invalid'],
    [422, 'password_too_short', 'password_too_short'],
    [422, 'password_too_long', 'password_too_long'],
    [422, 'password_too_common', 'password_too_common'],
    [422, 'timezone_invalid', 'timezone_invalid'],
    [422, 'code_wrong', 'code_wrong'],
    [422, 'validation_error', 'invalid'],
    [410, 'login_expired', 'expired'],
    [410, 'code_exhausted', 'code_exhausted'],
    [409, 'email_taken', 'email_taken'],
    [403, 'account_deactivated', 'deactivated'],
    [404, 'unknown', 'closed'],
    [502, 'service_unavailable', 'unavailable'],
  ] as const)('%i %s -> %s, whichever request it was', (status, code, notice) => {
    for (const request of ['start', 'complete'] as const) {
      expect(emailCodeFlowNoticeFor(new ApiResponseError(status, 'x', code), request)).toBe(notice)
    }
  })

  // The limit of codes is the start's: a letter is what it limits. The 429 of
  // any other request is the plain "too many attempts".
  it('429 on the start is the limit of codes, on any other request the plain one', () => {
    const limit = new ApiResponseError(429, 'x', 'too_many_requests')
    expect(emailCodeFlowNoticeFor(limit, 'start')).toBe('code_limit')
    expect(emailCodeFlowNoticeFor(limit, 'complete')).toBe('rate_limited')
  })

  it('no answer is the network', () => {
    for (const request of ['start', 'complete'] as const) {
      expect(emailCodeFlowNoticeFor(new ApiNetworkError(), request)).toBe('network')
    }
  })
})

describe('the wait and the tries the server names', () => {
  function refusal(fields: Partial<ApiResponseError>): ApiResponseError {
    return Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), fields)
  }

  it('the wait is whole minutes, rounded up, at least one', () => {
    expect(waitMinutes(refusal({ retryAfterSeconds: 3600 }))).toBe(60)
    expect(waitMinutes(refusal({ retryAfterSeconds: 61 }))).toBe(2)
    expect(waitMinutes(refusal({ retryAfterSeconds: 5 }))).toBe(1)
    expect(waitMinutes(refusal({}))).toBeNull()
    expect(waitMinutes(new Error('x'))).toBeNull()
  })

  it('the tries left are a whole number or nothing', () => {
    expect(attemptsLeft(refusal({ extra: { attempts_left: 2 } }))).toBe(2)
    expect(attemptsLeft(refusal({ extra: { attempts_left: null } }))).toBeNull()
    expect(attemptsLeft(refusal({ extra: { attempts_left: '2' } }))).toBeNull()
    expect(attemptsLeft(refusal({}))).toBeNull()
  })

  it('the phrases say them', () => {
    expect(emailNoticePhrase('rate_limited', refusal({ retryAfterSeconds: 600 }))).toBe(
      'Слишком много попыток. Попробуйте через 10 мин.',
    )
    // The limit of codes: the wait when the server names it, else the longest it lasts.
    expect(emailNoticePhrase('code_limit', refusal({ retryAfterSeconds: 600 }))).toBe(
      'Слишком много попыток. Попробуйте через 10 мин.',
    )
    expect(emailNoticePhrase('code_limit', refusal({}))).toBe(
      'Слишком много запросов кода. Попробуйте позже: ограничение действует до часа.',
    )
    expect(emailNoticePhrase('rate_limited', refusal({}))).toBe(
      'Слишком много попыток. Попробуйте позже.',
    )
    expect(emailNoticePhrase('code_wrong', refusal({ extra: { attempts_left: 3 } }))).toBe(
      'Неверный код. Осталось попыток: 3.',
    )
    expect(emailNoticePhrase('code_wrong')).toBe('Неверный код.')
    expect(emailNoticePhrase('password_too_short')).toBe('Пароль короче 10 знаков.')
  })
})
