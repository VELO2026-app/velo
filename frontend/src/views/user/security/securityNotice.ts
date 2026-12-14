// =============================================================================
// VELO Frontend -- Sign-in and security: the refusals of the account's doors (FE-281)
// =============================================================================
//
// The doors of the signed-in account (BE-270, backend/app/modules/auth/
// account_router.py) refuse with a code; the screen shows a phrase, never the
// code. The code flow (address -> code from the letter) is the sign-up's, so its
// refusals and phrases are the sign-up's (views/auth/emailAuth.ts); this file
// adds what only the account's own doors say.
//
// Unlike the sign-in doors, a 404 here can be a named refusal (`no_email`), so
// the code is read BEFORE the status: a 404 without a code means the door is
// shut (the instance option login_email is off).
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { t } from '@/locales'
import type { TelegramLinkResult } from '@/composables/useAuth'
import {
  commonNoticeFor,
  emailNoticePhrase,
  transportNoticeFor,
  type CommonNotice,
} from '@/views/auth/emailAuth'

/**
 * Why a step of the security screen did not go through: the shared refusals
 * (deactivated, rate_limited, closed, unavailable, network) and
 *   address_invalid / code_wrong / expired / code_exhausted / email_taken --
 *                          the code flow's (a new address, or the code);
 *   password_too_short / password_too_long / password_too_common -- the
 *                          password rules (password.py);
 *   current_password_wrong -- the change asks for the current password (422);
 *   password_set / no_password / email_required / no_email / no_telegram /
 *   telegram_set           -- the screen showed a state the account has left
 *                          (another tab or device changed it): the screen
 *                          reloads the account and says so;
 *   last_sign_in_method    -- the way in that stays is the only one (the
 *                          screen does not offer it; a race can still ask);
 *   company_requires_email -- a company's student keeps the address (BE-316,
 *                          409): the account does not say so beforehand, so
 *                          the button is offered and the refusal explains;
 *   session_not_found      -- the session to close is already gone (BE-275,
 *                          404): not an account state, the sessions block
 *                          reloads its own list;
 *   invalid                -- the body's own 422 validation.
 */
export type SecurityNotice =
  | CommonNotice
  | 'address_invalid'
  | 'code_wrong'
  | 'expired'
  | 'code_exhausted'
  | 'email_taken'
  | 'password_too_short'
  | 'password_too_long'
  | 'password_too_common'
  | 'current_password_wrong'
  | 'password_set'
  | 'no_password'
  | 'email_required'
  | 'no_email'
  | 'no_telegram'
  | 'telegram_set'
  | 'last_sign_in_method'
  | 'company_requires_email'
  | 'session_not_found'
  | 'invalid'

/** The refusals the account's doors name by their code. */
const NAMED_CODES: ReadonlySet<SecurityNotice> = new Set<SecurityNotice>([
  'address_invalid',
  'code_wrong',
  'code_exhausted',
  'email_taken',
  'password_too_short',
  'password_too_long',
  'password_too_common',
  'current_password_wrong',
  'password_set',
  'no_password',
  'email_required',
  'no_email',
  'no_telegram',
  'telegram_set',
  'last_sign_in_method',
  'company_requires_email',
  'session_not_found',
])

/** Whether a refusal code is one the screen words by its own name. */
function isNamedCode(code: string): code is SecurityNotice {
  return (NAMED_CODES as ReadonlySet<string>).has(code)
}

/**
 * Word an error of /api/v1/users/me/email, /password or /password/change, or
 * of /api/v1/auth/sessions, as a SecurityNotice.
 *
 * @remarks A 410 is the code flow being over (login_expired: the code ran
 * out of time, or the flow is unknown), worded `expired`.
 */
export function securityNoticeFor(error: unknown): SecurityNotice {
  if (!(error instanceof ApiResponseError)) return transportNoticeFor(error)
  if (isNamedCode(error.code)) return error.code
  // The account is gone under a live session (users/service lock): not "this
  // is turned off", which is a 404 from the door itself (code not_found).
  if (error.status === 404 && error.code === 'user_not_found') return 'unavailable'
  const common = commonNoticeFor(error)
  if (common) return common
  if (error.status === 410) return 'expired'
  return 'invalid'
}

/**
 * Whether the screen state the person saw is out of date: the refusal says
 * the account is not what the screen showed, so the screen reloads it.
 */
export function isStaleState(notice: SecurityNotice): boolean {
  return (
    notice === 'password_set' ||
    notice === 'no_password' ||
    notice === 'email_required' ||
    notice === 'no_email' ||
    notice === 'no_telegram' ||
    notice === 'telegram_set' ||
    notice === 'last_sign_in_method'
  )
}

/**
 * The phrase for a refusal (user.screens.security.notice.* for the account's
 * own, the sign-up's phrases for the rest). `error` supplies the wait of a
 * 429 and the tries left after a wrong code, when the server named them.
 */
export function securityNoticePhrase(notice: SecurityNotice, error: unknown = null): string {
  switch (notice) {
    case 'closed':
    case 'email_taken':
    case 'current_password_wrong':
    case 'password_set':
    case 'no_password':
    case 'email_required':
    case 'no_email':
    case 'no_telegram':
    case 'telegram_set':
    case 'last_sign_in_method':
    case 'session_not_found':
      return t(`user.screens.security.notice.${notice}`)
    case 'company_requires_email':
      // The way out is named by the dock tab and the button that do it, read
      // here so an instance that rewords them (Goodo: groups) rewords this
      // line with them; the line itself needs no noun for the company.
      return t(`user.screens.security.notice.${notice}`, {
        tab: t('tabs.schools'),
        leave: t('user.screens.schoolPage.leaveCta'),
      })
    case 'deactivated':
    case 'rate_limited':
    case 'unavailable':
    case 'network':
    case 'address_invalid':
    case 'code_wrong':
    case 'expired':
    case 'code_exhausted':
    case 'password_too_short':
    case 'password_too_long':
    case 'password_too_common':
    case 'invalid':
      return emailNoticePhrase(notice, error)
  }
}

/**
 * The phrase for how linking Telegram ended (the return of Telegram's page,
 * composables/useAuth.ts). The outcomes a refused start can have too -- a
 * limit, the option switched off -- say what the start's refusal says; the
 * account switched off, the service down and no network are the sign-in's
 * phrases (auth.notice.*); `linked` is a status, not a refusal, and has no
 * phrase here.
 */
export function linkResultPhrase(result: Exclude<TelegramLinkResult, 'linked'>): string {
  switch (result) {
    case 'rate_limited':
    case 'closed':
      // The words of a refused start (securityNoticePhrase): one limit, one phrase.
      return securityNoticePhrase(result)
    case 'deactivated':
    case 'unavailable':
    case 'network':
      return t(`auth.notice.${result}`)
    case 'cancelled':
    case 'foreign':
    case 'expired':
    case 'telegram_failed':
    case 'taken':
    case 'already_linked':
      return t(`user.screens.security.telegram.result.${result}`)
  }
}
