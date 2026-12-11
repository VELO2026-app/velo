// =============================================================================
// VELO Frontend -- what only the web stub needs (FE-293)
// =============================================================================
//
// Apart from webStub.ts so that it loads with the stub, not at startup.
//
// FE-297: the stub does not lose a link. A visitor on `/open/<value>` (the "Open"
// button of a notification e-mail, FE-287) is led to the bot with
// `?startapp=<value>` -- the button, the name and the QR code -- so the Mini App
// opens on the screen the letter meant (stubBotUrl).
// =============================================================================

import { defineAsyncComponent } from 'vue'
import { isOpenValue } from '@/router/deepLinks'

/** FE-411: what a signed-in visitor can do from the stub; null with VITE_MASTER_WEB=false. */
export const WEB_STUB_ACCOUNT = __MASTER_WEB__
  ? defineAsyncComponent(() => import('./WebStubAccount.vue'))
  : null

/**
 * The address of an e-mail's "Open" button: `/open/<one segment>`, as the router matches it
 * (router/routes/public.ts, `/open/:value`: case-insensitive, a slash at the end allowed).
 */
const OPEN_ADDRESS = /^\/open\/([^/]+)\/?$/i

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
