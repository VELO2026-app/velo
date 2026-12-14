// =============================================================================
// VELO Frontend -- Users API
// =============================================================================
//
// Typed wrappers over api.get/patch for the current-user profile endpoints.
//
// Backend endpoints:
//   GET    /api/v1/users/me  -- current user profile
//   PATCH  /api/v1/users/me  -- partial profile update
//   DELETE /api/v1/users/me  -- delete account (MVP: resets onboarding)
//   GET    /api/v1/users/timezones -- time zone catalog for the picker (BE-157)
//
// FE-281 (BE-270, open while the instance option login_email is on): the ways
// into the signed-in account.
//   POST   /api/v1/users/me/email/start     -- a code to the address (202)
//   POST   /api/v1/users/me/email/complete  -- the code proves it: add or change
//   DELETE /api/v1/users/me/email           -- the address and its password go
//   PUT    /api/v1/users/me/password        -- the first password (204)
//   POST   /api/v1/users/me/password/change -- the current one, then the new one
//   POST   /api/v1/users/me/telegram/start  -- Telegram's URL to link it (comms)
//   POST   /api/v1/users/me/telegram/complete -- what Telegram sent back: linked
//   DELETE /api/v1/users/me/telegram        -- unlink it (address and password stay)
//
// UserResponse / UserUpdate are generated from the backend OpenAPI schema
// (see api/generated.ts, held to the backend by CI's drift-check).
// onboarding_completed is part of both: it lives in the credentials JSONB
// on the backend but is surfaced as a plain bool on UserResponse and is
// settable via UserUpdate. phone / bio follow the same JSONB pattern and are
// likewise surfaced on UserResponse and settable via UserUpdate.
// =============================================================================

import { api } from '@/api/client'
import type {
  BrowserLoginStartResponse,
  EmailAddressRequest,
  EmailCodeRequest,
  EmailStartResponse,
  PasswordChangeRequest,
  PasswordChangedResponse,
  PasswordSetRequest,
  TelegramLinkCompleteRequest,
  TimezoneCatalogResponse,
  UserResponse,
  UserUpdate,
  UserRole,
} from '@/api/types'

/**
 * Fetch the authenticated user's profile.
 */
export function getMe(): Promise<UserResponse> {
  return api.get<UserResponse>('/api/v1/users/me')
}

/**
 * Every time zone name the profile accepts, with the other spellings it
 * accepts and Russian CLDR captions -- what the timezone picker is built from
 * (composables/useTimezoneCatalog.ts).
 */
export function getTimezoneCatalog(): Promise<TimezoneCatalogResponse> {
  return api.get<TimezoneCatalogResponse>('/api/v1/users/timezones')
}

/**
 * Partially update the authenticated user's profile.
 * Only the fields present in `body` are changed.
 *
 * Used by the profile screen and by the welcome onboarding flow
 * (which sends `{ timezone, onboarding_completed: true }` on completion).
 */
export function updateMe(body: UserUpdate): Promise<UserResponse> {
  return api.patch<UserResponse>('/api/v1/users/me', body)
}

/**
 * Delete the authenticated user's account.
 *
 * MVP semantics (backend): this resets the onboarding flag rather than
 * erasing data or deactivating the account, so the next login sends the user
 * back through the welcome flow with their old data intact. It also revokes
 * every live MCP token of the user (BE-138). The caller should
 * log the user out afterwards. Returns 204 (no body).
 *
 * No screen calls it: it does not erase the account, so the delete button of
 * EditProfileView stays a stub until the backend has a real erase.
 *
 * @internal
 */
export function deleteMe(): Promise<void> {
  return api.delete('/api/v1/users/me')
}

/**
 * Switch the authenticated user's own role (capability-derived, A1=B).
 *
 * Backend: POST /api/v1/users/me/role — always on (the ROLE_SWITCH_ENABLED
 * flag is gone, №256). The allowed target set is derived server-side from
 * the caller's role + master capability (verified master ↔ user; admin —
 * all three via the home_role round-trip marker); targets outside the
 * derived set → 403 role_not_allowed. Returns the updated profile.
 */
export function switchRole(role: UserRole): Promise<UserResponse> {
  return api.post<UserResponse>('/api/v1/users/me/role', { role })
}

/**
 * Send a code to `address` for the signed-in account (FE-281): a first
 * address or a new one in place of the old -- one path. The answer says
 * nothing about the address; the code from the letter proves it
 * (completeEmail).
 */
export function startEmail(body: EmailAddressRequest): Promise<EmailStartResponse> {
  return api.post<EmailStartResponse>('/api/v1/users/me/email/start', body)
}

/**
 * The code proved the mailbox: the address is the account's (FE-281).
 * Answers with the account as it now is.
 */
export function completeEmail(body: EmailCodeRequest): Promise<UserResponse> {
  return api.post<UserResponse>('/api/v1/users/me/email/complete', body)
}

/**
 * Remove the account's address and, with it, its password (FE-281). The
 * backend refuses when no Telegram would stay (409 last_sign_in_method).
 */
export function removeEmail(): Promise<UserResponse> {
  return api.request<UserResponse>('DELETE', '/api/v1/users/me/email')
}

/** Set the first password, beside a confirmed address (FE-281). 204, no body. */
export function setPassword(body: PasswordSetRequest): Promise<void> {
  return api.put<void>('/api/v1/users/me/password', body)
}

/**
 * Change the password: the current one, then the new one (FE-281). The
 * backend closes every OTHER session of the account; `closed` is how many.
 */
export function changePassword(body: PasswordChangeRequest): Promise<PasswordChangedResponse> {
  return api.post<PasswordChangedResponse>('/api/v1/users/me/password/change', body)
}

/**
 * Start linking Telegram to the signed-in account (FE-281): Telegram's URL to
 * send the browser to, and the `state` to keep beside `mark`. 409 telegram_set
 * when the account already has a Telegram.
 */
export function startAccountTelegramLink(mark: string): Promise<BrowserLoginStartResponse> {
  return api.post<BrowserLoginStartResponse>('/api/v1/users/me/telegram/start', { mark })
}

/**
 * How long the browser waits for the end of a Telegram sign-in or link
 * (POST /auth/telegram/browser/complete, /users/me/telegram/complete; BE-284).
 * The backend asks comms, which asks Telegram twice, and waits 30 s for it
 * (backend auth/comms_telegram.py); the default 15 s would give up first and
 * leave the person with "no network" for a sign-in that went through.
 */
export const TELEGRAM_COMPLETE_TIMEOUT_MS = 40_000

/**
 * Finish linking: what Telegram put on the return address, with this
 * browser's mark. Answers with the account as it now is; 409 telegram_taken
 * when that Telegram is another account's (nothing is said about whose).
 */
export function completeAccountTelegramLink(
  body: TelegramLinkCompleteRequest,
): Promise<UserResponse> {
  return api.request<UserResponse>('POST', '/api/v1/users/me/telegram/complete', {
    body,
    timeoutMs: TELEGRAM_COMPLETE_TIMEOUT_MS,
  })
}

/**
 * Unlink Telegram (FE-281). The backend allows it only while the account has
 * a confirmed address and a password (409 last_sign_in_method otherwise).
 */
export function unlinkTelegram(): Promise<UserResponse> {
  return api.request<UserResponse>('DELETE', '/api/v1/users/me/telegram')
}
