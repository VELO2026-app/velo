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
//     the master's workplace there.
//
// At a computer the stub also meets a SIGNED-IN visitor who is not a master
// (composables/useMastersOnlyStub.ts) and carries WEB_STUB_ACCOUNT. Both are
// in every build but one with VITE_MASTER_WEB=false (FE-425).
//
// FE-297: the stub does not lose a link. A visitor on `/open/<value>` (the
// "Open" button of a notification e-mail, FE-287) is led to the bot with
// `?startapp=<value>` -- the button, the name and the QR code -- so the Mini App
// opens on the screen the letter meant (stubBotUrl).
// =============================================================================

import { defineAsyncComponent } from 'vue'
import type { LoginNotice } from '@/composables/useAuth'
import { isOptionEnabled } from '@/platform/instance'
import { isOpenValue } from '@/router/deepLinks'
import { CONSOLE_BASE } from '@/utils/console/modules'
import { isComputerWindow } from '@/utils/masterWeb'

/** FE-411: what a signed-in visitor can do from the stub; null with VITE_MASTER_WEB=false. */
export const WEB_STUB_ACCOUNT = __MASTER_WEB__
  ? defineAsyncComponent(() => import('./WebStubAccount.vue'))
  : null

/**
 * The address of an e-mail's "Open" button: `/open/<one segment>`, as the router matches it
 * (router/routes/public.ts, `/open/:value`: case-insensitive, a slash at the end allowed).
 */
const OPEN_ADDRESS = /^\/open\/([^/]+)\/?$/i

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
 * The `<value>` of an `/open/<value>` address, or null.
 *
 * @param destination - where a sign-in would land (loginDestination); the
 *   path may carry a query or a hash
 * @returns the value as the router reads it (decoded), when it has the form of
 *   a startapp value (isOpenValue); null for any other address, a value that
 *   does not decode, and one with characters or a length Telegram does not carry
 */
function openLinkValue(destination: string | null): string | null {
  const pathname = destination?.split(/[?#]/, 1)[0] ?? ''
  const segment = OPEN_ADDRESS.exec(pathname)?.[1]
  if (segment === undefined) return null
  let value: string
  try {
    value = decodeURIComponent(segment)
  } catch {
    return null
  }
  return isOpenValue(value) ? value : null
}

/**
 * The link the stub leads to: the instance's bot, with the link of an
 * `/open/<value>` address handed on as `?startapp=<value>`.
 *
 * @param botUrl - the instance's TELEGRAM_BOT_URL
 * @param destination - where a sign-in would land (loginDestination)
 * @returns `botUrl` as it is for every other address, and for a bot link that
 *   is no URL; otherwise `botUrl` with `startapp` set to the value (any other
 *   query of the bot link stays, a `startapp` of its own is replaced)
 */
export function stubBotUrl(botUrl: string, destination: string | null): string {
  const value = openLinkValue(destination)
  if (value === null) return botUrl
  let url: URL
  try {
    url = new URL(botUrl)
  } catch {
    return botUrl
  }
  url.searchParams.set('startapp', value)
  return url.toString()
}
