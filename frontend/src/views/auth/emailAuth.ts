// =============================================================================
// VELO Frontend -- Sign-in by email: refusals as phrases (FE-282)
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
// =============================================================================

import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'

/**
 * Why an email sign-in did not get in:
 *   invalid_credentials -- the address or the password is wrong (one answer);
 *   address_invalid     -- not an address the backend takes;
 *   deactivated         -- the account is switched off (after the right
 *                          password only);
 *   rate_limited        -- too many attempts;
 *   unavailable         -- the server cannot right now, or the door is shut
 *                          on it (login_email off: 404);
 *   network             -- no answer at all.
 */
export type EmailLoginNotice =
  | 'invalid_credentials'
  | 'address_invalid'
  | 'deactivated'
  | 'rate_limited'
  | 'unavailable'
  | 'network'

/** Word an error of POST /api/v1/auth/email/login as an EmailLoginNotice. */
export function emailLoginNoticeFor(error: unknown): EmailLoginNotice {
  if (error instanceof ApiNetworkError || error instanceof ApiTimeoutError) return 'network'
  if (!(error instanceof ApiResponseError)) return 'unavailable'
  switch (error.status) {
    case 401:
      return 'invalid_credentials'
    case 403:
      return 'deactivated'
    case 429:
      return 'rate_limited'
    case 422:
      // The other 422 is the body's own validation (a password longer than
      // the body allows): a wrong password, worded as one.
      return error.code === 'address_invalid' ? 'address_invalid' : 'invalid_credentials'
    default:
      return 'unavailable'
  }
}
