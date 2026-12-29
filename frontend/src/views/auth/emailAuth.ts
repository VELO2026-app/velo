// =============================================================================
// VELO Frontend -- Sign-in and sign-up by email: rules and refusals (FE-282)
// =============================================================================
//
// The backend's email doors (BE-271, backend/app/modules/auth/email_router.py)
// refuse with a code; the screens show a phrase, never the code. The sign-in
// has one answer for every miss -- an unknown address and a wrong password
// are both 401 invalid_credentials, and the screen words them the same, so it
// never tells whether an account exists.
//
// The API client turns every 401 into code 'unauthorized' without reading the
// body (api/client.ts); on the sign-in door a 401 can only be
// invalid_credentials, so the status alone decides.
//
// The password rules mirror backend/app/modules/auth/password.py: 10 to 256
// characters, no composition rules, and not one of the most common passwords
// (that list lives on the server only). The backend counts characters as
// Python does -- code points -- so this file counts them the same way: an
// emoji is one character, not the two UTF-16 units of `String.length`.
// =============================================================================

import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import { t } from '@/locales'
import { EMAIL_MAX_CHARS } from '@/utils/inputRules'

/** Fewest characters of a password (password.py PASSWORD_MIN_CHARS). */
export const PASSWORD_MIN_CHARS = 10

/** Most characters of a password (password.py PASSWORD_MAX_CHARS). */
export const PASSWORD_MAX_CHARS = 256

/**
 * Longest address the backend takes: email_login.py ADDRESS_MAX_CHARS (a
 * longer one is address_invalid; the body schema itself allows 320).
 */
export const ADDRESS_MAX_CHARS = EMAIL_MAX_CHARS

/**
 * Longest password a request body carries (auth/schemas.py _PASSWORD_BODY_MAX):
 * the cap of a field that takes a password somebody already has. A new one is
 * held to PASSWORD_MAX_CHARS, with words.
 */
export const PASSWORD_BODY_MAX_CHARS = 1024

/** Longest first name the backend takes (schemas.py, `first_name` max_length). */
export const FIRST_NAME_MAX_CHARS = 100

/** Digits of the code from the letter (schemas.py, _CODE_PATTERN). */
export const CODE_DIGITS = 6

/** A password's length as the backend counts it: in code points. */
function passwordLength(password: string): number {
  return [...password].length
}

/**
 * Where a password stands against the length rule, before it is sent:
 * `short` under PASSWORD_MIN_CHARS (empty too), `long` over
 * PASSWORD_MAX_CHARS, `ok` between. Whether it is too common only the server
 * knows.
 */
export function passwordFit(password: string): 'short' | 'long' | 'ok' {
  const length = passwordLength(password)
  if (length < PASSWORD_MIN_CHARS) return 'short'
  if (length > PASSWORD_MAX_CHARS) return 'long'
  return 'ok'
}

/**
 * The refusals both email doors share:
 *   deactivated  -- the account is switched off;
 *   rate_limited -- too many attempts (the wait, when the server names one,
 *                   is waitMinutes());
 *   closed       -- the door is shut on this instance (login_email off: 404);
 *   unavailable  -- the server or the letter service cannot right now;
 *   network      -- no answer at all.
 */
export type CommonNotice = 'deactivated' | 'rate_limited' | 'closed' | 'unavailable' | 'network'

/** A failure that is not the server's refusal: no answer, or something else. */
export function transportNoticeFor(error: unknown): 'network' | 'unavailable' {
  return error instanceof ApiNetworkError || error instanceof ApiTimeoutError
    ? 'network'
    : 'unavailable'
}

/** The shared part of a refusal, or null when the door's own codes decide. */
export function commonNoticeFor(error: ApiResponseError): CommonNotice | null {
  switch (error.status) {
    case 403:
      return 'deactivated'
    case 404:
      return 'closed'
    case 429:
      return 'rate_limited'
    default:
      return error.status >= 500 ? 'unavailable' : null
  }
}

/**
 * Why an email sign-in did not get in: the shared refusals, and
 *   invalid_credentials -- the address or the password is wrong (one answer);
 *   address_invalid     -- not an address the backend takes.
 */
export type EmailLoginNotice = CommonNotice | 'invalid_credentials' | 'address_invalid'

/** Word an error of POST /api/v1/auth/email/login as an EmailLoginNotice. */
export function emailLoginNoticeFor(error: unknown): EmailLoginNotice {
  if (!(error instanceof ApiResponseError)) return transportNoticeFor(error)
  // Any other refusal of this door (401, the body's own 422 validation of an
  // over-long password) is a wrong password, worded as one.
  return (
    commonNoticeFor(error) ??
    (error.code === 'address_invalid' ? 'address_invalid' : 'invalid_credentials')
  )
}

/**
 * Why a step of a flow with a code from a letter -- the sign-up or the
 * password reset -- did not go through: the shared refusals, and
 *   address_invalid      -- not an address the backend takes;
 *   password_too_short / password_too_long / password_too_common -- the
 *                           password rules (password.py);
 *   timezone_invalid     -- the server does not know the device's zone
 *                           (sign-up);
 *   code_limit           -- too many codes asked for: the 429 of a START
 *                           (the backend lets an address start four an hour,
 *                           email_login.py, and names no wait the browser can
 *                           read, BE-279), so the phrase gives the longest it
 *                           can last; the wait, when the server names one, is
 *                           waitMinutes(). The 429 of any other request is
 *                           rate_limited, as everywhere;
 *   code_wrong           -- the code is not right (attemptsLeft());
 *   expired              -- the code ran out of time, or the flow is over
 *                           (the reset: the account changed meanwhile):
 *                           start again (410 login_expired);
 *   code_exhausted       -- the tries ran out: start again;
 *   email_taken          -- the address got an account between the start and
 *                           the code (409, sign-up);
 *   invalid              -- the body's own 422 validation (a field over its
 *                           size) -- the form keeps fields within it.
 */
export type EmailCodeFlowNotice =
  | CommonNotice
  | 'address_invalid'
  | 'password_too_short'
  | 'password_too_long'
  | 'password_too_common'
  | 'timezone_invalid'
  | 'code_limit'
  | 'code_wrong'
  | 'expired'
  | 'code_exhausted'
  | 'email_taken'
  | 'invalid'

const NAMED_CODES: ReadonlySet<EmailCodeFlowNotice> = new Set<EmailCodeFlowNotice>([
  'address_invalid',
  'password_too_short',
  'password_too_long',
  'password_too_common',
  'timezone_invalid',
  'code_wrong',
  'code_exhausted',
  'email_taken',
])

/**
 * The request of a flow with a code from a letter that was refused: the
 * `start` (it sends a letter) or any other (`complete`, the sign-in of the
 * choice after an unknown Telegram: no letter goes).
 */
export type EmailFlowRequest = 'start' | 'complete'

/**
 * Word an error of POST /api/v1/auth/email/register/* or
 * /api/v1/auth/email/reset/* as an EmailCodeFlowNotice.
 *
 * @param request - Which request was refused: only a start has its 429 worded
 *   as the limit of codes (code_limit).
 */
export function emailCodeFlowNoticeFor(
  error: unknown,
  request: EmailFlowRequest,
): EmailCodeFlowNotice {
  if (!(error instanceof ApiResponseError)) return transportNoticeFor(error)
  const common = commonNoticeFor(error)
  // A start limits letters: the wait of its 429 is the wait for a letter.
  if (common === 'rate_limited' && request === 'start') return 'code_limit'
  if (common) return common
  if (isNamedCode(error.code)) return error.code
  if (error.status === 410) return 'expired'
  if (error.status === 409) return 'email_taken'
  return 'invalid'
}

/** Whether a refusal code is one the screens word by its own name. */
function isNamedCode(code: string): code is EmailCodeFlowNotice {
  return (NAMED_CODES as ReadonlySet<string>).has(code)
}

/**
 * The wait a 429 names, in whole minutes rounded up, or null when it named
 * none (or the header was not readable from this origin).
 */
export function waitMinutes(error: unknown): number | null {
  if (!(error instanceof ApiResponseError) || error.retryAfterSeconds === null) return null
  return Math.max(1, Math.ceil(error.retryAfterSeconds / 60))
}

/** The tries left after a wrong code, or null when the server named none. */
export function attemptsLeft(error: unknown): number | null {
  if (!(error instanceof ApiResponseError)) return null
  const left = error.extra.attempts_left
  return typeof left === 'number' && Number.isInteger(left) && left >= 0 ? left : null
}

/**
 * The phrase for a refusal of either email door (tz-i18n: auth.email.notice.*
 * and the shared auth.notice.*). `error` supplies the wait of a 429 and the
 * tries left after a wrong code, when the server named them.
 */
export function emailNoticePhrase(
  notice: EmailLoginNotice | EmailCodeFlowNotice,
  error: unknown = null,
): string {
  switch (notice) {
    case 'deactivated':
    case 'unavailable':
    case 'network':
      return t(`auth.notice.${notice}`)
    case 'rate_limited': {
      const minutes = waitMinutes(error)
      return minutes === null
        ? t('auth.email.notice.rate_limited')
        : t('auth.email.notice.rate_limited_in', { minutes })
    }
    case 'code_limit': {
      const minutes = waitMinutes(error)
      return minutes === null
        ? t('auth.email.notice.code_limit')
        : t('auth.email.notice.rate_limited_in', { minutes })
    }
    case 'code_wrong': {
      const left = attemptsLeft(error)
      return left === null
        ? t('auth.email.notice.code_wrong')
        : t('auth.email.notice.code_wrong_left', { left })
    }
    case 'password_too_short':
      return t('auth.email.notice.password_too_short', { min: PASSWORD_MIN_CHARS })
    case 'password_too_long':
      return t('auth.email.notice.password_too_long', { max: PASSWORD_MAX_CHARS })
    case 'timezone_invalid':
      return t('auth.email.notice.invalid')
    case 'invalid_credentials':
    case 'address_invalid':
    case 'password_too_common':
    case 'closed':
    case 'expired':
    case 'code_exhausted':
    case 'email_taken':
    case 'invalid':
      return t(`auth.email.notice.${notice}`)
  }
}
