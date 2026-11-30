// =============================================================================
// VELO Frontend -- The choice after an unknown Telegram: refusals and names
// (FE-283)
// =============================================================================
//
// The routes of the choice (backend/app/modules/auth/pending_router.py,
// BE-272) refuse with a code; the screen shows a phrase, never the code. The
// code's own refusals are the email flows' (email_router.py), so they are
// worded by emailAuth.ts and only the two this choice adds live here:
//
//   409 telegram_set   -- the account at the address has ANOTHER Telegram;
//   409 telegram_taken -- this Telegram got an account meanwhile.
//
// After either, nothing was written and the held Telegram is still good for
// "I am new" -- the screen offers it. 410 login_expired is final: the held
// Telegram is gone (late, spent, or never held), start again.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import type { HeldTelegram } from '@/api/telegramPending'
import { t } from '@/locales'
import { emailCodeFlowNoticeFor, emailNoticePhrase, type EmailCodeFlowNotice } from './emailAuth'

/** Notices of the email flows that cannot come from the choice's routes. */
type EmailOnlyNotice =
  | 'password_too_short'
  | 'password_too_long'
  | 'password_too_common'
  | 'timezone_invalid'
  | 'email_taken'

/**
 * Why a step of the choice did not go through: the refusals the code flows
 * share (emailAuth.ts: deactivated, rate_limited, closed, unavailable,
 * network, address_invalid, code_wrong, code_exhausted, expired, invalid),
 * and the two of this choice.
 */
export type PendingNotice =
  Exclude<EmailCodeFlowNotice, EmailOnlyNotice> | 'telegram_set' | 'telegram_taken'

/** Whether a notice of the email flows is one the choice never gets. */
function isEmailOnly(notice: EmailCodeFlowNotice): notice is EmailOnlyNotice {
  return (
    notice === 'password_too_short' ||
    notice === 'password_too_long' ||
    notice === 'password_too_common' ||
    notice === 'timezone_invalid' ||
    notice === 'email_taken'
  )
}

/**
 * Word an error of POST /api/v1/auth/telegram/pending/* as a PendingNotice.
 * A 409 the choice does not name is the server's trouble, not a refusal of
 * the person's.
 */
export function pendingNoticeFor(error: unknown): PendingNotice {
  if (error instanceof ApiResponseError && error.status === 409) {
    return error.code === 'telegram_set' || error.code === 'telegram_taken'
      ? error.code
      : 'unavailable'
  }
  const notice = emailCodeFlowNoticeFor(error)
  return isEmailOnly(notice) ? 'invalid' : notice
}

/**
 * The phrase for a refusal of the choice (tz-i18n: auth.pending.notice.* and,
 * through emailNoticePhrase, auth.email.notice.* and auth.notice.*). `error`
 * supplies the wait of a 429 and the tries left after a wrong code, when the
 * server named them.
 */
export function pendingNoticePhrase(notice: PendingNotice, error: unknown = null): string {
  // The code's "expired" says "send the code again"; here the whole held
  // Telegram is gone, and the way out is a new sign-in.
  if (notice === 'telegram_set' || notice === 'telegram_taken' || notice === 'expired') {
    return t(`auth.pending.notice.${notice}`)
  }
  return emailNoticePhrase(notice, error)
}

/**
 * Who Telegram says the held Telegram is, for the screen to name: the first
 * name with the username in brackets, either alone, or null when it sent
 * neither.
 */
export function telegramLabel(held: Pick<HeldTelegram, 'firstName' | 'username'>): string | null {
  const handle = held.username ? `@${held.username}` : null
  if (held.firstName && handle) return `${held.firstName} (${handle})`
  return held.firstName ?? handle
}
