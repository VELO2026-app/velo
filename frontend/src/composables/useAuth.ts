// =============================================================================
// VELO Frontend -- useAuth Composable (Phase F1.3, fixed 10.4, BUG-role-redirect, TD-F01)
// =============================================================================
//
// FIX 10.4: isReady and the other flags are reactive refs inside composable scope,
// but shared via module-level refs (Vue pattern for singleton composables).
// Testable: reset by calling initAuth() in test setup.
//
// BUG-role-redirect: Vue Router is created and begins its first navigation
// before App.vue mounts and calls initAuth(). This means roleRedirect fires
// while auth.role is still null, and every user is sent to /user/dashboard.
// Fix: export waitUntilReady() so roleRedirect can await auth completion
// before reading auth.role.
//
// WARNING-3: waitUntilReady() now returns { ok, timedOut } so callers can
// distinguish a clean ready from a timeout and act accordingly (e.g. redirect
// to /auth-error instead of reading a null role).
//
// TD-F01: Deep link handling.
// After auth, read platform.getStartParam() and store the RAW start parameter
// in pendingStartParam; roleRedirect parses it (router/deepLinks.ts) once auth
// knows the role (Links: a notification button carries no viewer) and clears
// it after first use to prevent stale redirects.
//
// Standalone phase 3 -- outside Telegram the person signs in with "Log In
// With Telegram". The sign-in always ENDS on a fresh page load: Telegram
// sends the browser back to RETURN_PATH, and initAuth() completes it here,
// before isReady -- so the router's first navigation and the App.vue stage
// already see the signed-in user. A failed or refused return leaves a
// LoginNotice for the login screen to word. The address the person was on
// before the login screen rides along with the sign-in (loginDestination) and
// roleRedirect lands there once signed in.
//
// FE-281: the same return also finishes LINKING Telegram to an account that is
// already signed in (security screen, BE-270). Telegram sends both back to one
// address, so the record kept beside the mark says which this browser began
// (platform/browser-login.ts, LINKING TELEGRAM). A link's return restores the
// saved session FIRST (the link belongs to that account), then completes the
// link; the outcome waits in telegramLinkResult for the security screen the
// person lands on (the destination rides with the mark as it does for a
// sign-in).
//
// FE-283: with the instance option login_email on, a Telegram the instance
// does not know -- through the Mini App's initData or through the browser's
// return -- is neither signed in nor refused: the store holds it
// (authStore.heldTelegram) and App.vue asks the person who they are
// (TelegramPendingView). Neither the login screen's notice nor the "open via
// Telegram" stub is the answer to that, so no LoginNotice is set for it.
// =============================================================================

import { ref, computed, watch } from 'vue'
import { platform } from '@/platform'
import {
  safeLoginDestination,
  takeBotHint,
  takeLoginMark,
  takeLoginReturn,
  type LoginMark,
  type LoginReturn,
} from '@/platform/browser-login'
import { host } from '@/platform/host'
import { onSessionEnd } from '@/platform/session'
import { useAuthStore } from '@/stores/auth'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import { heldTelegramFrom } from '@/api/telegramPending'
import { isSchoolInviteParam, isSchoolInvitePath } from '@/router/deepLinks'

/** Whether auth initialization has completed. */
const isReady = ref(false)

/**
 * Why the login screen is up (outside Telegram), worded by TelegramLoginView:
 *   cancelled       -- the person declined on Telegram's page;
 *   foreign         -- the return came to a browser that did not start this
 *                      sign-in (no mark, or a mark for another state);
 *   expired         -- the backend no longer holds the state (taken, late);
 *   telegram_failed -- Telegram did not prove a user;
 *   deactivated     -- the account is switched off;
 *   rate_limited    -- too many attempts;
 *   unavailable     -- the server answered that it cannot right now;
 *   network         -- no answer at all.
 */
export type LoginNotice =
  | 'cancelled'
  | 'foreign'
  | 'expired'
  | 'telegram_failed'
  | 'deactivated'
  | 'rate_limited'
  | 'unavailable'
  | 'network'

/** The notice for the login screen, or null. */
export const loginNotice = ref<LoginNotice | null>(null)

/**
 * How linking Telegram ended (FE-281), worded by the security screen:
 *   linked          -- Telegram is now a way into the account;
 *   cancelled       -- the person declined on Telegram's page;
 *   foreign         -- the return came to a browser whose link this was not;
 *   expired         -- the backend no longer holds the link (taken, late);
 *   telegram_failed -- Telegram did not prove a user;
 *   taken           -- that Telegram is another account's (409 telegram_taken;
 *                      nothing is said about whose);
 *   already_linked  -- the account has a Telegram already (409 telegram_set);
 *   closed          -- the instance option login_email went off while the
 *                      person was at Telegram (the door answers 404 not_found);
 *   deactivated / rate_limited / unavailable / network -- as for a sign-in.
 */
export type TelegramLinkResult =
  | 'linked'
  | 'cancelled'
  | 'foreign'
  | 'expired'
  | 'telegram_failed'
  | 'taken'
  | 'already_linked'
  | 'closed'
  | 'deactivated'
  | 'rate_limited'
  | 'unavailable'
  | 'network'

/** The outcome of the link this page finished, until the security screen reads it. */
export const telegramLinkResult = ref<TelegramLinkResult | null>(null)

/** The link outcome, cleared as it is read: the screen shows it once. */
export function takeTelegramLinkResult(): TelegramLinkResult | null {
  const result = telegramLinkResult.value
  telegramLinkResult.value = null
  return result
}

/**
 * A link's return read before the session is restored: finished once the
 * session is back (finishLink). Module state, like the notices above.
 */
let pendingLink: { back: LoginReturn; started: LoginMark } | null = null

/**
 * The sign-in that just finished did NOT give the bot the right to write to
 * the person. Shown once after this sign-in (BotAccessHint) and kept nowhere
 * else -- the next launch does not show it again.
 */
export const botAccessHint = ref(false)

/**
 * The start could not complete: the saved session or the Mini App's initData
 * sign-in got no answer from the server (a saved token is still saved), or the
 * bootstrap threw (platform.init() or the first-screen gate, FE-157). App.vue
 * shows the "try again" screen instead of the login screen, the Telegram stub
 * or an endless splash.
 */
export const restoreUnreachable = ref(false)

/** Word an error of the browser sign-in endpoints as a LoginNotice. */
export function loginNoticeFor(error: unknown): LoginNotice {
  if (error instanceof ApiNetworkError || error instanceof ApiTimeoutError) return 'network'
  if (!(error instanceof ApiResponseError)) return 'telegram_failed'
  switch (error.status) {
    case 403:
      return 'deactivated'
    case 429:
      return 'rate_limited'
    case 400:
      if (error.code === 'login_expired') return 'expired'
      if (error.code === 'login_foreign') return 'foreign'
      return 'telegram_failed'
    case 422:
      return 'telegram_failed'
    default:
      return 'unavailable'
  }
}

/** Word an error of POST /users/me/telegram/complete as a TelegramLinkResult. */
export function telegramLinkResultFor(error: unknown): TelegramLinkResult {
  if (error instanceof ApiResponseError) {
    if (error.status === 409) return error.code === 'telegram_taken' ? 'taken' : 'already_linked'
    // The option's own door (core/options.py): 404 not_found. The sign-in has
    // no such outcome -- its endpoints are always open.
    if (error.status === 404 && error.code === 'not_found') return 'closed'
  }
  return loginNoticeFor(error)
}

/**
 * Whether a logout is in progress (Telegram only).
 *
 * Set the instant logout() starts clearing the session and kept true until
 * the Mini App actually closes. The App.vue gate shows LoadingView while this
 * is true, so the brief window between `_clearSession() (isAuthenticated -> false)`
 * and platform.close() never falls through to TelegramStubView. Without it,
 * a reactive tick could flash the "Open via Telegram" stub before the app closes.
 */
const isLoggingOut = ref(false)

/** Begin the logout transition: gate shows LoadingView, not the stub. */
export function beginLogout(): void {
  isLoggingOut.value = true
}

// In Telegram, signing out closes the Mini App, so the gate is armed the
// moment stores/auth.ts announces a LOGOUT (not a dropped session: a 401
// goes back to sign-in). Subscribing here, instead of auth.ts importing this
// module on demand, is what keeps auth -> useAuth -> auth out of the graph.
onSessionEnd((reason) => {
  if (reason === 'logout' && platform.name === 'telegram') beginLogout()
  // A link's outcome belongs to the account that began it: it does not wait
  // for the screen across a session that ended (the link's own 401, a logout).
  telegramLinkResult.value = null
  // Outside Telegram the login screen comes up over the page a DROPPED
  // session ended on (expired, revoked): the next sign-in lands there. Not
  // after a logout -- the next sign-in may be another account, and the page
  // of the one who left is no place to put it. An address not worth it (the
  // root, the wiped return) keeps what is set.
  if (reason === 'dropped' && platform.name === 'standalone') {
    loginDestination.value = currentLoginDestination() ?? loginDestination.value
  }
})

/**
 * Where to land after the browser sign-in (safeLoginDestination), or null.
 *
 * @remarks Set when the login screen comes up: at start, the address the
 * person opened (the router has not moved yet -- its first navigation waits
 * for isReady); later, the page a dropped session ended on (onSessionEnd
 * below; a logout leaves none).
 * TelegramLoginView hands it to startBrowserLogin, which keeps it with the
 * mark; the return sets it back from the mark, and roleRedirect takes it
 * once signed in (takeLoginDestination). A failed return keeps it for the
 * retry.
 */
export const loginDestination = ref<string | null>(null)

/** The address in the bar, if it is worth landing on after a sign-in. */
function currentLoginDestination(): string | null {
  return safeLoginDestination(host.location.pathname + host.location.search)
}

/** The sign-in destination, cleared as it is read: it serves one landing. */
export function takeLoginDestination(): string | null {
  const destination = loginDestination.value
  loginDestination.value = null
  return destination
}

/**
 * The raw startapp parameter of this launch, pending its deep link (TD-F01).
 * roleRedirect parses it with the session role (parseStartParam,
 * router/deepLinks.ts) once, then clears it.
 */
export const pendingStartParam = ref<string | null>(null)

/** Timeout for waitUntilReady() in milliseconds (P-3). */
const READY_TIMEOUT_MS = 10_000

/**
 * FE-296: the sign-in this page is the return of began on a school
 * invitation's address (isSchoolInvitePath), per the destination its mark
 * carried. Module state like the notices above, reset by resetAuthState().
 *
 * Its own flag, not a read of loginDestination: roleRedirect takes that
 * destination (takeLoginDestination) in the same breath as the entry gate
 * decides its stage, and the gate would find it gone.
 */
let returnedFromInvite = false

/**
 * FE-81: did the app open on a school invitation -- the startapp
 * `school__<token>` of a Telegram launch, or, outside Telegram, the address
 * `/schools/join/<token>` (FE-289), or the return from the Telegram sign-in
 * that began on that address (FE-296)?
 *
 * The entry gate (App.vue) defers the new-user Welcome for exactly this one
 * kind of launch: the router has already resolved the link to the standalone
 * invitation screen, so the gate opens the RouterView around it, and the join
 * view runs the onboarding carousel after a successful join (FE-83).
 *
 * @remarks The address is the browser's only sign of an invitation. It is
 * where a sign-in or a sign-up by email ends -- on a fresh page load at the
 * address the person came from (stores/auth.ts, _finishOnFreshPage). The
 * Telegram sign-in ends on its own page load, at RETURN_PATH, so there the
 * address comes back with the mark (completeFromReturn) and
 * roleRedirect lands on it.
 *
 * Reads the platform and the address live instead of pendingStartParam:
 * roleRedirect may already have consumed and cleared the pending copy by the
 * time the gate decides its initial stage -- both run right after initAuth()
 * resolves. The router's own state is no better a source for the same
 * reason: its first navigation may not have settled yet.
 */
export function opensOnSchoolInvite(): boolean {
  return (
    isSchoolInviteParam(platform.getStartParam()) ||
    isSchoolInvitePath(host.location.pathname) ||
    returnedFromInvite
  )
}

/**
 * Reset auth state (for testing).
 */
export function resetAuthState(): void {
  isReady.value = false
  isLoggingOut.value = false
  pendingStartParam.value = null
  loginDestination.value = null
  returnedFromInvite = false
  loginNotice.value = null
  telegramLinkResult.value = null
  pendingLink = null
  botAccessHint.value = false
  restoreUnreachable.value = false
}

/**
 * TEST-ONLY. Force `isReady` without running the real initAuth() bootstrap
 * (network/platform.init()/auth store calls). Router-guard tests need to
 * control waitUntilReady()'s resolution synchronously; this is the only
 * seam for that. Never call from production code -- there is no legitimate
 * production reason to set readiness without actually being ready.
 */
export function __setReadyForTest(ready: boolean): void {
  isReady.value = ready
}

/** Result returned by waitUntilReady(). */
export interface ReadyResult {
  /** True if auth completed normally before the timeout. */
  ok: boolean
  /** True if the 10s timeout fired before initAuth() finished. */
  timedOut: boolean
}

/**
 * Returns a Promise that resolves once isReady becomes true.
 *
 * Used by roleRedirect guard, applyGuard, and router beforeEach.
 * Safe to call multiple times -- each call gets its own Promise.
 *
 * @returns A Promise that resolves immediately with
 *   `{ ok: true, timedOut: false }` when isReady is already true; races a 10s
 *   timeout (WARNING-3) and returns `{ ok, timedOut }` so callers can
 *   distinguish a clean ready from a network-stall timeout. On timeout,
 *   auth.role may still be null -- callers must handle that case (e.g.
 *   redirect to /auth-error) instead of falling through to role-based
 *   routing with a null role.
 */
export function waitUntilReady(): Promise<ReadyResult> {
  if (isReady.value) return Promise.resolve({ ok: true, timedOut: false })

  const waitPromise = new Promise<ReadyResult>((resolve) => {
    const stop = watch(isReady, (ready) => {
      if (ready) {
        stop()
        resolve({ ok: true, timedOut: false })
      }
    })
  })

  const timeoutPromise = new Promise<ReadyResult>((resolve) => {
    setTimeout(() => {
      resolve({ ok: false, timedOut: true })
    }, READY_TIMEOUT_MS)
  })

  return Promise.race([waitPromise, timeoutPromise])
}

/**
 * Run the full auth initialization flow.
 * Should be called once from App.vue on mount.
 *
 * Never rejects: an exception from the bootstrap (platform.init() or a
 * failure the flow does not handle itself) marks the run as unreachable and
 * ready, so App.vue shows the "try again" screen (LoadingErrorView) instead
 * of the splash forever.
 */
async function initAuth(): Promise<void> {
  try {
    await runInitAuth()
  } catch {
    restoreUnreachable.value = true
    isReady.value = true
  }
}

async function runInitAuth(): Promise<void> {
  const authStore = useAuthStore()

  // Reset in case of re-initialization.
  resetAuthState()

  await platform.init()

  // TD-F01: read startapp param before auth so it's available regardless
  // of whether we restore a session or do a fresh login.
  const startParam = platform.getStartParam()
  pendingStartParam.value = startParam

  if (platform.name === 'standalone') {
    await initStandalone(authStore)
    isReady.value = true
    return
  }

  // Telegram. Step 1: restore this run's session (a page reload inside the
  // Mini App -- initData older than the backend's 300 s window would be
  // refused, so a reload cannot simply sign in again).
  //
  // The restored session is used ONLY if it belongs to the person who opened
  // the app: its telegram_id must equal the user id in THIS initData.
  // Telegram Web keeps the iframe's sessionStorage across an account switch
  // in the same tab, so without this check account B would open account A.
  // The id is read from the unsigned initData string -- enough, because the
  // check can only DROP a session or keep one this tab already holds; every
  // new session still comes from the server, which verifies the signature.
  //
  // FE-283: the id compared is the one /users/me answers NOW, not one kept
  // from before. An account made by email has none until this Telegram is
  // linked to it (the choice screen, "I have an account by email"); the link
  // ends on a fresh page load, so this run reads the account WITH the id and
  // the session survives the check. A session whose account has no id (or
  // another) is still dropped, and initData decides.
  const restored = await authStore.restoreSession()
  if (restored === 'restored') {
    const ownerId = authStore.user?.telegram_id ?? null
    if (ownerId !== null && ownerId === initDataUserId(platform.getInitData())) {
      isReady.value = true
      return
    }
    // Someone else's session (or initData naming nobody): revoke it and
    // let initData decide.
    await authStore.discardSession()
  }

  // Step 2: sign in with initData. A refusal leaves the session cleared and
  // App.vue shows TelegramStubView; no answer (FE-474) shows "try again", with
  // a saved session kept for that attempt.
  const initData = platform.getInitData()
  if (initData) {
    const outcome = await authStore.loginViaTelegram(initData, restored === 'unreachable')
    restoreUnreachable.value = outcome === 'unreachable'
  }
  isReady.value = true
}

/**
 * The Telegram user id in an initData string. Unsigned -- see
 * initAuth for why that is enough for the one decision it feeds.
 *
 * @returns Null when there is none: no string, no `user` field, not JSON, or
 *   no integer `id`.
 */
export function initDataUserId(initData: string | null): number | null {
  if (!initData) return null
  const raw = new URLSearchParams(initData).get('user')
  if (!raw) return null
  try {
    const user: unknown = JSON.parse(raw)
    const id = user !== null && typeof user === 'object' ? (user as { id?: unknown }).id : undefined
    return typeof id === 'number' && Number.isSafeInteger(id) ? id : null
  } catch {
    return null
  }
}

/**
 * Outside Telegram: finish a sign-in this page is the return of, else
 * restore the saved session, else leave the login screen to App.vue.
 */
async function initStandalone(authStore: ReturnType<typeof useAuthStore>): Promise<void> {
  // FE-283: the bot hint a sign-in of the held-Telegram choice carried across
  // its fresh page load (platform/browser-login.ts, THE BOT HINT). Taken first,
  // whatever follows: it serves this start only.
  const carriedHint = takeBotHint()
  if (await completeFromReturn(authStore)) return

  const outcome = await authStore.restoreSession()
  if (outcome === 'restored') {
    // Signed in already: a refused return (someone else's link) has nothing
    // to show on a screen this person will not see, and an unknown Telegram
    // it brought has nothing to ask.
    loginNotice.value = null
    authStore.dropHeldTelegram()
    botAccessHint.value = carriedHint
    await finishLink(authStore)
    return
  }
  // A link's return finds no session to link to: nothing can be done with
  // it, and the login screen says the link is out of date.
  if (pendingLink) {
    pendingLink = null
    if (outcome !== 'unreachable') loginNotice.value = 'expired'
  }
  restoreUnreachable.value = outcome === 'unreachable'
  // Not signed in: the login screen is next. A failed return has already
  // put back the destination its mark carried.
  loginDestination.value ??= currentLoginDestination()
}

/**
 * What a return from Telegram says before any request is made, for the
 * sign-in and for a link alike: the problem the person is told about, or the
 * three things the backend door takes. Refused WITHOUT a request: an error
 * from Telegram (the person declined), a return without code and state, and a
 * return this browser holds no mark for (another browser's link) or holds one
 * for another state (platform/browser-login.ts, WHY THE MARK).
 */
function checkReturn(
  back: LoginReturn,
  started: LoginMark | null,
):
  | { problem: 'cancelled' | 'telegram_failed' | 'foreign' }
  | { code: string; state: string; mark: string } {
  if (back.error) return { problem: 'cancelled' }
  if (!back.code || !back.state) return { problem: 'telegram_failed' }
  if (!started || started.state !== back.state) return { problem: 'foreign' }
  return { code: back.code, state: back.state, mark: started.mark }
}

/**
 * The return from Telegram, if this page is one. The address is wiped and
 * the mark taken FIRST, whatever happens next: a reload must not replay the
 * same state, and a mark serves one return only.
 *
 * What is refused WITHOUT a request is checkReturn's call.
 */
async function completeFromReturn(authStore: ReturnType<typeof useAuthStore>): Promise<boolean> {
  const back = takeLoginReturn()
  if (!back) return false
  const started = takeLoginMark()
  loginDestination.value = started?.destination ?? null
  // The destination is an address with its query and hash: the invitation is
  // told by the path alone, as the browser's own address is (opensOnSchoolInvite).
  returnedFromInvite = isSchoolInvitePath(started?.destination?.split(/[?#]/, 1)[0] ?? '')

  // FE-281: this browser began a LINK, not a sign-in. Its session comes
  // first (initStandalone restores it), then finishLink().
  if (started?.kind === 'link') {
    pendingLink = { back, started }
    return false
  }

  const checked = checkReturn(back, started)
  if ('problem' in checked) {
    loginNotice.value = checked.problem
    return false
  }

  try {
    const granted = await authStore.completeBrowserLogin(checked.code, checked.state, checked.mark)
    botAccessHint.value = !granted
    return true
  } catch (error) {
    // A Telegram the instance does not know is held by the store: the person
    // is asked (App.vue), there is no refusal to word.
    if (!heldTelegramFrom(error)) loginNotice.value = loginNoticeFor(error)
    return false
  }
}

/**
 * Finish the link a return began (FE-281), once the saved session is back:
 * the outcome lands in telegramLinkResult for the security screen (a return
 * checkReturn refuses makes no request).
 */
async function finishLink(authStore: ReturnType<typeof useAuthStore>): Promise<void> {
  const link = pendingLink
  pendingLink = null
  if (!link) return
  const checked = checkReturn(link.back, link.started)
  if ('problem' in checked) {
    telegramLinkResult.value = checked.problem
    return
  }
  try {
    await authStore.completeAccountTelegramLink(checked.code, checked.state, checked.mark)
    telegramLinkResult.value = 'linked'
  } catch (error) {
    telegramLinkResult.value = telegramLinkResultFor(error)
  }
}

/** Access the shared singleton auth state: readiness, login notices, init and the logout flag. */
export function useAuth() {
  const authStore = useAuthStore()

  return {
    isReady,
    isAuthenticated: computed(() => authStore.isAuthenticated),
    restoreUnreachable,
    loginNotice,
    botAccessHint,
    isLoggingOut,
    initAuth,
    /** Exposed for testing (10.4). */
    resetAuthState,
  }
}
