// =============================================================================
// VELO Frontend -- the refusals of the account's doors (FE-281)
// =============================================================================
//
// What the backend refuses with (BE-270, account_router.py) and the phrase the
// person reads for it: the code decides, not the status, because a 404 can be
// a named refusal (`no_email`) or the door shut (no code).
// =============================================================================

import { describe, expect, it } from 'vitest'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import {
  isStaleState,
  securityNoticeFor,
  securityNoticePhrase,
  type SecurityNotice,
} from './securityNotice'

function refusal(status: number, code: string, extra: Record<string, unknown> = {}) {
  const error = new ApiResponseError(status, 'detail', code)
  error.extra = extra
  return error
}

describe('securityNoticeFor', () => {
  it.each<[number, string, SecurityNotice]>([
    [422, 'address_invalid', 'address_invalid'],
    [422, 'code_wrong', 'code_wrong'],
    [410, 'code_exhausted', 'code_exhausted'],
    [410, 'login_expired', 'expired'],
    [409, 'email_taken', 'email_taken'],
    [422, 'password_too_short', 'password_too_short'],
    [422, 'password_too_long', 'password_too_long'],
    [422, 'password_too_common', 'password_too_common'],
    [422, 'current_password_wrong', 'current_password_wrong'],
    [409, 'password_set', 'password_set'],
    [409, 'no_password', 'no_password'],
    [409, 'email_required', 'email_required'],
    [409, 'last_sign_in_method', 'last_sign_in_method'],
    [409, 'company_requires_email', 'company_requires_email'],
    [404, 'session_not_found', 'session_not_found'],
  ])('%i %s is worded %s', (status, code, notice) => {
    expect(securityNoticeFor(refusal(status, code))).toBe(notice)
  })

  it('a 404 with a code is that refusal, a 404 from the door itself is the door shut', () => {
    expect(securityNoticeFor(refusal(404, 'no_email'))).toBe('no_email')
    expect(securityNoticeFor(refusal(404, 'not_found'))).toBe('closed')
  })

  it('an account gone under a live session (404 user_not_found) is not "turned off"', () => {
    expect(securityNoticeFor(refusal(404, 'user_not_found'))).toBe('unavailable')
  })

  it('words the refusals every door shares', () => {
    expect(securityNoticeFor(refusal(403, 'account_deactivated'))).toBe('deactivated')
    expect(securityNoticeFor(refusal(429, 'too_many_requests'))).toBe('rate_limited')
    expect(securityNoticeFor(refusal(502, 'service_unavailable'))).toBe('unavailable')
  })

  it('a refusal it does not know is the generic one, and no answer is the network', () => {
    expect(securityNoticeFor(refusal(422, 'unknown'))).toBe('invalid')
    expect(securityNoticeFor(new ApiNetworkError())).toBe('network')
    expect(securityNoticeFor(new Error('boom'))).toBe('unavailable')
  })
})

describe('isStaleState', () => {
  it('is true for a refusal that says the account is not what the screen showed', () => {
    for (const notice of [
      'password_set',
      'no_password',
      'email_required',
      'no_email',
      'last_sign_in_method',
    ] as const) {
      expect(isStaleState(notice)).toBe(true)
    }
  })

  it('is false for a wrong code, a wrong password and a shared refusal', () => {
    for (const notice of [
      'code_wrong',
      'current_password_wrong',
      'email_taken',
      // The account is as the screen showed it: it just does not say that a
      // company keeps the address.
      'company_requires_email',
      'rate_limited',
    ] as const) {
      expect(isStaleState(notice)).toBe(false)
    }
  })
})

describe('securityNoticePhrase', () => {
  it('words the account’s own refusals', () => {
    expect(securityNoticePhrase('email_taken')).toBe(
      'Этот адрес уже привязан к другому аккаунту. Укажите другой.',
    )
    expect(securityNoticePhrase('current_password_wrong')).toBe('Текущий пароль неверный.')
    expect(securityNoticePhrase('last_sign_in_method')).toBe(
      'Это единственный способ входа, его нельзя удалить.',
    )
    // The way out is named by the dock tab and the button that do it, so an
    // instance that rewords them rewords this line with them.
    expect(securityNoticePhrase('company_requires_email')).toBe(
      'Эту почту нельзя удалить: пока вы участник, она обязательна. Можно заменить её на другую. Чтобы удалить, откройте в разделе «Школы» ту, где вы состоите, и нажмите вверху «Покинуть школу».',
    )
    expect(securityNoticePhrase('session_not_found')).toBe(
      'Этого входа уже нет: возможно, вы уже вышли на нём.',
    )
  })
})
