// =============================================================================
// VELO Frontend -- Browser sign-in: the mark and the return (Standalone F3)
// =============================================================================
//
// Outside Telegram the person signs in with "Log In With Telegram":
//   start    -> the backend hands out Telegram's URL and a `state`; this
//               browser keeps { state, mark } (the MARK is random, made
//               here) and goes to Telegram;
//   return   -> Telegram sends the browser back to RETURN_PATH with `code`
//               and `state` (or `error`); the app reads them ONCE, wipes them
//               from the address bar, and completes the sign-in only if this
//               browser holds a mark for that very state.
//
// WHY THE MARK (login CSRF): a return link made by someone else -- their own
// Telegram account, stopped at the return -- must not sign THIS browser into
// THEIR account. Such a link arrives in a browser with no mark (or a mark for
// another state) and is refused here, without a request; the backend checks
// the same mark again before it exchanges the code
// (backend/app/modules/auth/browser_login.py).
//
// WHERE THE MARK LIVES: localStorage. The person leaves for the Telegram app
// and comes back; a new tab or window of the same browser must still find it
// (sessionStorage is per tab). It is one-time: taken (read and removed) at
// the first return, whatever the outcome.
//
// LINKING TELEGRAM (FE-281, BE-270): a signed-in account that has no Telegram
// starts the same Telegram sign-in to LINK it. Telegram sends the browser back
// to the SAME RETURN_PATH (BotFather knows one address), so the return itself
// cannot say which it is: the record kept beside the mark does -- `kind:
// 'link'`. The browser decides by what IT started; the backend refuses a
// state of the other kind (a link's state is no sign-in, and the reverse).
//
// WHERE THE PERSON LANDS: the address they were on before the login screen
// (say /admin/support?ticket=...) travels with the mark as `destination`.
// The return itself comes to RETURN_PATH and the router's first navigation
// goes to `/`, so without it a sign-in always ended on the role's own zone
// home instead of the screen asked for. Only an in-app path is kept
// (safeLoginDestination).
//
// WHY THE ADDRESS IS WIPED: the code and state stay in the address bar and in
// history otherwise -- every reload would re-read an already used state, and
// the person would see "the link is out of date" on each open.
//
// THE BOT HINT (FE-283): a sign-in that ends in the browser on the return page
// raises the "the bot may not write to you" hint in memory (useAuth.ts,
// botAccessHint). A sign-in that ends on a FRESH PAGE LOAD -- the choice after
// an unknown Telegram -- would lose it with the page, so the fact rides across
// in a one-shot flag: set just before the page leaves, taken (read and
// removed) by the first start that follows. sessionStorage: it belongs to this
// tab's page loads and dies with the tab, so it cannot reach a later sign-in.
// =============================================================================

import { host } from './host'

/** Where Telegram sends the browser back. The same literal is RETURN_PATH in
 *  backend/app/modules/auth/browser_login.py and the Redirect URI registered
 *  in BotFather. */
export const RETURN_PATH = '/auth/telegram/return'

/** localStorage key of the started sign-in's mark. */
export const LOGIN_MARK_KEY = 'velo:login-mark'

/** What Telegram put on the return address. */
export interface LoginReturn {
  code: string | null
  state: string | null
  error: string | null
}

/** A started sign-in, as this browser remembers it. */
export interface LoginMark {
  state: string
  mark: string
  /** Where to land once signed in (safeLoginDestination). */
  destination?: string | undefined
  /**
   * `link`: started by a signed-in account to link Telegram to it, not to
   * sign in (FE-281). Absent: an ordinary sign-in -- every record written
   * before FE-281 reads so.
   */
  kind?: 'link' | undefined
}

/** Longest address kept as a destination; a longer one is dropped. */
const MAX_TARGET_LENGTH = 1024

// C0 control characters (U+0000..U+001F) and DEL: no address of this app has them.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

/**
 * An address worth landing on after the sign-in, or null.
 *
 * @remarks Only a path of this app: it starts with one `/` (not `//` or
 *  `/\`, which a browser reads as another host), carries no control
 *  character, and is neither the root (roleRedirect already decides that) nor
 *  the return path itself.
 */
export function safeLoginDestination(path: unknown): string | null {
  if (typeof path !== 'string' || path.length > MAX_TARGET_LENGTH) return null
  if (CONTROL_CHARACTERS.test(path)) return null
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return null
  const pathname = path.split(/[?#]/, 1)[0]
  if (pathname === '/' || pathname === RETURN_PATH) return null
  return path
}

/** 32 random bytes, base64url -- 43 characters, within the backend's bounds. */
export function newMark(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Remember the sign-in this browser is about to start. */
export function rememberLoginMark(
  mark: LoginMark,
  storage: () => Storage = () => host.localStorage,
): void {
  try {
    storage().setItem(LOGIN_MARK_KEY, JSON.stringify(mark))
  } catch {
    // Unwritable storage: the return will find no mark and be refused --
    // the safe direction.
  }
}

/** The remembered sign-in, removed as it is read. Garbage reads as none. */
export function takeLoginMark(storage: () => Storage = () => host.localStorage): LoginMark | null {
  let raw: string | null
  try {
    raw = storage().getItem(LOGIN_MARK_KEY)
    storage().removeItem(LOGIN_MARK_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (
      value !== null &&
      typeof value === 'object' &&
      typeof (value as LoginMark).state === 'string' &&
      typeof (value as LoginMark).mark === 'string' &&
      (value as LoginMark).state &&
      (value as LoginMark).mark
    ) {
      return {
        state: (value as LoginMark).state,
        mark: (value as LoginMark).mark,
        destination: safeLoginDestination((value as LoginMark).destination) ?? undefined,
        kind: (value as LoginMark).kind === 'link' ? 'link' : undefined,
      }
    }
  } catch {
    // Not JSON: no mark.
  }
  return null
}

/**
 * Read the return from Telegram, if this page IS one, and wipe it from the
 * address bar (history.replaceState -- no reload, no new history entry).
 *
 * @returns Null when the page is not RETURN_PATH or carries none of
 *  code / state / error.
 */
export function takeLoginReturn(win: Window = host): LoginReturn | null {
  const { pathname, search } = win.location
  if (pathname !== RETURN_PATH) return null
  const params = new URLSearchParams(search)
  const found: LoginReturn = {
    code: params.get('code') || null,
    state: params.get('state') || null,
    error: params.get('error') || null,
  }
  if (!found.code && !found.state && !found.error) return null
  // The router owns history.state; keep it, change only the address.
  win.history.replaceState(win.history.state, '', '/')
  return found
}

/** sessionStorage key of the one-shot bot-hint flag. */
export const BOT_HINT_KEY = 'velo:bot-hint'

/**
 * Carry the bot hint across the page load the sign-in ends on, or clear a
 * flag an earlier sign-in left (every sign-in that ends on a fresh page says
 * what it carries, so a stale flag never outlives the next one).
 *
 * @param show - Whether the page the sign-in lands on shows the hint.
 */
export function carryBotHint(
  show: boolean,
  storage: () => Storage = () => host.sessionStorage,
): void {
  try {
    if (show) storage().setItem(BOT_HINT_KEY, '1')
    else storage().removeItem(BOT_HINT_KEY)
  } catch {
    // Unwritable storage: the hint is simply not shown after the reload.
  }
}

/**
 * Whether the page load that just began should raise the bot hint. The flag is
 * removed as it is read: the hint serves one landing.
 */
export function takeBotHint(storage: () => Storage = () => host.sessionStorage): boolean {
  try {
    const carried = storage().getItem(BOT_HINT_KEY) === '1'
    storage().removeItem(BOT_HINT_KEY)
    return carried
  } catch {
    return false
  }
}
