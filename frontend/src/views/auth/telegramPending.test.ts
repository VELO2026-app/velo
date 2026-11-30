// =============================================================================
// VELO Frontend -- views/auth/telegramPending.ts Unit Tests (FE-283)
// =============================================================================
//
// The refusals of the choice after an unknown Telegram -- each one is a
// phrase, never the code -- and the name the screen gives the held Telegram.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import {
  pendingNoticeFor,
  pendingNoticePhrase,
  telegramLabel,
  type PendingNotice,
} from '@/views/auth/telegramPending'

function refusal(status: number, code: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new ApiResponseError(status, 'x', code), { extra })
}

describe('pendingNoticeFor -- the codes of the routes (pending_router.py)', () => {
  it.each<[string, unknown, PendingNotice]>([
    ['410 login_expired: the held Telegram is gone', refusal(410, 'login_expired'), 'expired'],
    ['403 account_deactivated', refusal(403, 'account_deactivated'), 'deactivated'],
    ['409 telegram_set', refusal(409, 'telegram_set'), 'telegram_set'],
    ['409 telegram_taken', refusal(409, 'telegram_taken'), 'telegram_taken'],
    ['422 address_invalid', refusal(422, 'address_invalid'), 'address_invalid'],
    ['422 code_wrong', refusal(422, 'code_wrong', { attempts_left: 2 }), 'code_wrong'],
    [
      '410 code_exhausted: not the same as the held Telegram gone',
      refusal(410, 'code_exhausted'),
      'code_exhausted',
    ],
    ['429 too_many_requests', refusal(429, 'too_many_requests'), 'rate_limited'],
    ['502 service_unavailable', refusal(502, 'service_unavailable'), 'unavailable'],
    ['404: login_email is off on this instance', refusal(404, 'not_found'), 'closed'],
    ['no answer', new ApiNetworkError(), 'network'],
    ['no answer in time', new ApiTimeoutError(), 'network'],
    [
      "a 409 the choice does not name is the server's trouble",
      refusal(409, 'something_else'),
      'unavailable',
    ],
    [
      'a code the sign-up uses never reaches the choice',
      refusal(422, 'password_too_short'),
      'invalid',
    ],
    ["the body's own 422 validation", refusal(422, 'validation_error'), 'invalid'],
  ])('%s', (_name, error, expected) => {
    expect(pendingNoticeFor(error)).toBe(expected)
  })
})

describe('pendingNoticePhrase', () => {
  const ALL: PendingNotice[] = [
    'deactivated',
    'rate_limited',
    'closed',
    'unavailable',
    'network',
    'address_invalid',
    'code_wrong',
    'code_exhausted',
    'expired',
    'invalid',
    'telegram_set',
    'telegram_taken',
  ]

  it('every notice is a phrase with a sentence in it, never the code', () => {
    for (const notice of ALL) {
      const phrase = pendingNoticePhrase(notice)
      expect(phrase.length).toBeGreaterThan(10)
      expect(phrase).not.toContain(notice)
      expect(phrase).not.toMatch(/[a-z]+_[a-z]+/)
    }
  })

  it('every notice has its own phrase', () => {
    expect(new Set(ALL.map((notice) => pendingNoticePhrase(notice))).size).toBe(ALL.length)
  })

  it('a held Telegram that is gone says to start again, not to send the code again', () => {
    expect(pendingNoticePhrase('expired')).toBe('Вход устарел. Начните заново.')
    expect(pendingNoticePhrase('expired')).not.toBe(pendingNoticePhrase('code_exhausted'))
  })

  it('a wrong code says how many tries are left, when the server named them', () => {
    expect(
      pendingNoticePhrase('code_wrong', refusal(422, 'code_wrong', { attempts_left: 2 })),
    ).toBe('Неверный код. Осталось попыток: 2.')
    expect(pendingNoticePhrase('code_wrong')).toBe('Неверный код.')
  })

  it('too many attempts says how long to wait, when the server named it', () => {
    const error = Object.assign(refusal(429, 'too_many_requests'), { retryAfterSeconds: 600 })
    expect(pendingNoticePhrase('rate_limited', error)).toBe(
      'Слишком много попыток. Попробуйте через 10 мин.',
    )
  })
})

describe('telegramLabel', () => {
  it.each([
    [{ firstName: 'Anna', username: 'anna' }, 'Anna (@anna)'],
    [{ firstName: 'Anna', username: null }, 'Anna'],
    [{ firstName: null, username: 'anna' }, '@anna'],
    [{ firstName: null, username: null }, null],
  ])('%j -> %j', (held, expected) => {
    expect(telegramLabel(held)).toBe(expected)
  })
})
