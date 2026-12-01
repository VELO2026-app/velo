// =============================================================================
// VELO Frontend -- the web stub or the sign-in screen (FE-293)
// =============================================================================
//
// A browser outside Telegram, no session: which screen App.vue shows.
//
//   - The web stub (WebStubView) while there is no web version for people
//     (owner 30.11, option a): `/` and every user address.
//   - The sign-in screen (TelegramLoginView), as before, for the web console:
//     the address the sign-in would land on is under /admin. The address is
//     the sign-in destination (useAuth.ts, loginDestination), not the bar:
//     the router sends a signed-out /admin to /user/dashboard (roleGuard)
//     while the destination keeps /admin -- also on the return from Telegram
//     (/auth/telegram/return), where the mark brings it back.
//   - The sign-in screen while it has something to say about the last
//     attempt (useAuth.ts, loginNotice): a return from Telegram this browser
//     holds no mark for (`foreign`) carries no destination either, and the
//     person must read why they are not in.
//   - The sign-in screen everywhere while the instance turns login_email on
//     (owner 1.12): an account made by e-mail has no other way in from a
//     browser. Read from /config.json like every option: no request of its own.
// =============================================================================

import type { LoginNotice } from '@/composables/useAuth'
import { isOptionEnabled } from '@/platform/instance'
import { CONSOLE_BASE } from '@/utils/console/modules'

/** Whether a path (query and hash allowed) is the web console's. */
function isConsoleAddress(address: string): boolean {
  const pathname = address.split(/[?#]/, 1)[0] ?? ''
  return pathname === CONSOLE_BASE || pathname.startsWith(`${CONSOLE_BASE}/`)
}

/**
 * Whether a signed-out browser visitor gets the web stub instead of the
 * sign-in screen.
 *
 * @param destination - where a sign-in would land (loginDestination); null
 *   for the root and the sign-in return
 * @param notice - why the last attempt did not get in (loginNotice), or null
 * @returns false for the console's sign-in, with a notice to show, and
 *   while login_email is on
 */
export function showsWebStub(destination: string | null, notice: LoginNotice | null): boolean {
  if (isOptionEnabled('login_email')) return false
  if (notice !== null) return false
  return destination === null || !isConsoleAddress(destination)
}
