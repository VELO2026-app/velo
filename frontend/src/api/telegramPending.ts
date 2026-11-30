// =============================================================================
// VELO Frontend -- A Telegram the instance does not know yet (FE-283)
// =============================================================================
//
// With the instance option login_email on, both Telegram doors (the Mini App,
// POST /api/v1/auth/telegram, and the browser return, POST
// /api/v1/auth/telegram/browser/complete; BE-272) refuse an unknown Telegram
// with 409 telegram_unknown instead of making a second, empty account for a
// person who may already have one by email:
//
//   409 { error: "telegram_unknown", message, pending: "<token>",
//         expires_at: "<iso>", telegram: { first_name, username } }
//
// The `pending` token is the held Telegram. It lives 10 minutes (more while a
// code is on its way), is spent once, and is the only handle on it: the
// client never names a telegram_id. The person then chooses
// (stores/auth.ts: signInAsNewTelegram, startTelegramLink,
// completeTelegramLink; views/auth/TelegramPendingView.vue).
// =============================================================================

import { ApiResponseError } from './client'

/** The code of the door's 409 refusal. */
const TELEGRAM_UNKNOWN = 'telegram_unknown'

/**
 * A Telegram a door held instead of making an account for it: the token that
 * stands for it, and who Telegram says it is (for the screen to name).
 */
export interface HeldTelegram {
  /** The `pending` token every step of the choice sends. */
  token: string
  /** Telegram's first name for the person; null when it sent none. */
  firstName: string | null
  /** Telegram's username, without the leading at-sign; null when the person has none. */
  username: string | null
}

/** A text of the 409 body worth showing: a non-empty string, else null. */
function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * The held Telegram a door's refusal carries, or null when the error is
 * anything else -- including a 409 telegram_unknown without a usable token,
 * which no screen could finish.
 */
export function heldTelegramFrom(error: unknown): HeldTelegram | null {
  if (!(error instanceof ApiResponseError)) return null
  if (error.status !== 409 || error.code !== TELEGRAM_UNKNOWN) return null
  const token = error.extra.pending
  if (typeof token !== 'string' || token === '') return null
  const telegram = error.extra.telegram
  const profile =
    telegram !== null && typeof telegram === 'object' ? (telegram as Record<string, unknown>) : {}
  return {
    token,
    firstName: textOrNull(profile.first_name),
    username: textOrNull(profile.username),
  }
}
