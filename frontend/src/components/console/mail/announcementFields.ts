// =============================================================================
// VELO Frontend -- what the two announcement forms share (FE-268, FE-367)
// =============================================================================
//
// The form of a normal build (AnnouncementForm) and the fuller one of a demo
// build (AnnouncementDemoForm) keep the same limits and say the same about a
// send that failed.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'

/** The limits of `AnnouncementRequest` on the server (`min_length=1`, `max_length`). */
export const TITLE_MAX = 200
export const BODY_MAX = 2000

/**
 * Whether a button's link is one the app can follow: a screen of the app
 * (`/...`, not `//...`) or an `https://` page. A backslash is refused: a
 * browser reads it as a slash.
 */
export function isButtonUrl(value: string): boolean {
  return /^\/(?!\/)[^\s\\]*$/.test(value) || /^https:\/\/[^\s/\\]+[^\s\\]*$/.test(value)
}

/**
 * The words about a send that failed. A refusal (4xx) says nothing went out.
 * A 5xx -- a gateway that gave up after the request reached the server -- and
 * no answer at all (a timeout, no network) leave it open: it may have gone.
 *
 * @param error - what the request threw
 * @param refused - what a refusal says when the API names no reason
 * @param maybeSent - what an unknown outcome says
 */
export function sendFailureText(error: unknown, refused: string, maybeSent: string): string {
  return error instanceof ApiResponseError && error.status < 500
    ? extractApiError(error, refused)
    : maybeSent
}
