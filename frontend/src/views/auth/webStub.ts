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
//
//   - The sign-in screen on a computer (FE-411): the browser is a way in to
//     the master's workplace there. A client may be the one at that computer,
//     so the way to the bot stands beside the sign-in (FE-427,
//     showsSignInColumns: WebStubView).
//
// At a computer the stub also meets a SIGNED-IN visitor who is not a master
// (composables/useMastersOnlyStub.ts). Both are in every build but one with
// VITE_MASTER_WEB=false (FE-425).
//
// This module is in the startup bundle (App.vue decides with it): what only
// the stub itself needs lives with the stub (webStubParts.ts).
// =============================================================================

import type { LoginNotice } from '@/composables/useAuth'
import { INSTANCE, isOptionEnabled } from '@/platform/instance'
import { CONSOLE_BASE } from '@/utils/console/modules'
import { isComputerWindow } from '@/utils/masterWeb'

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
 * @returns false for the console's sign-in, with a notice to show, while
 *   login_email is on, and on a computer (unless VITE_MASTER_WEB=false)
 */
export function showsWebStub(destination: string | null, notice: LoginNotice | null): boolean {
  if (isOptionEnabled('login_email')) return false
  if (notice !== null) return false
  if (__MASTER_WEB__ && isComputerWindow()) return false
  return destination === null || !isConsoleAddress(destination)
}

/**
 * Whether the sign-in screen has the clients' way to the bot beside it
 * (FE-427): on a computer (unless VITE_MASTER_WEB=false), on an instance that
 * names its bot. Read once by App.vue: the sign-in must not be mounted anew
 * under a person who resized the window.
 */
export function showsSignInColumns(): boolean {
  return __MASTER_WEB__ && isComputerWindow() && INSTANCE.hasTelegramBot
}
