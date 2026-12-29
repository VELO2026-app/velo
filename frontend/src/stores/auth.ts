// =============================================================================
// VELO Frontend -- Auth Store (Phase F1.3, fixed 10.2, QW-4, W-1)
// =============================================================================
//
// FIX 10.2: registers onUnauthorized callback with API client.
// QW-4: role returns null (not 'user') for unauthenticated users.
// W-1 / FE-157: the end of a session (_clearSession -- logout, a 401 for the
// current token, a refused restore) resets EVERY other store through the
// account scope (platform/session.ts), so no account's data outlives it.
//
// Standalone phase 3: the session token is kept where the PLATFORM says
// (platform/session-token.ts -- localStorage outside Telegram, sessionStorage
// inside). Outside Telegram the person signs in with "Log In With Telegram":
// startBrowserLogin() leaves for Telegram's page, completeBrowserLogin() runs
// on the return (composables/useAuth.ts, initAuth). FE-282: with the instance
// option login_email on, loginViaEmail() signs in with an address and a
// password, and startEmailRegistration() / completeEmailRegistration() open
// an account with a code from a letter; like the Telegram sign-in each ENDS
// on a fresh page load. startPasswordReset() / completePasswordReset() set a
// new password with a code; no session comes of it -- the person signs in.
// FE-283: with the same option on, a Telegram the instance does not know is
// not signed up silently: the doors refuse it (409 telegram_unknown), the
// store keeps it as `heldTelegram`, and the person chooses -- "I am new"
// (signInAsNewTelegram) or "I have an account by email" (startTelegramLink,
// then completeTelegramLink with the code from the letter). Both ways end on
// a fresh page load, like the email sign-in.
// FE-281: a signed-in account links Telegram with startAccountTelegramLink()
// (the same Telegram sign-in, its record marked `link`) and
// completeAccountTelegramLink() on the return (composables/useAuth.ts); both
// and unlinkTelegram() put the account the server answers with into the store.
// (Not FE-283's startTelegramLink / completeTelegramLink above: those link a
// HELD Telegram, signed out, by an email code.)
//
// FE-281: the doors of the signed-in account that answer with the account
// (confirmEmail, removeEmail) put that answer into the store, as updateProfile
// does: the answer of a change is the account as it now is, no second read.
//
// Profile reads/writes go through api/users.ts wrappers (getMe / updateMe)
// instead of inline api.get/patch calls, so the endpoint path lives in one
// place. updateProfile() is used by the profile screen and by the welcome
// onboarding flow to persist { timezone, onboarding_completed }.
// =============================================================================

import { defineStore, getActivePinia } from 'pinia'
import { replaceEqualDeep } from '@/utils/structuralShare'
import { ref, computed } from 'vue'
import {
  api,
  setAuthToken,
  setOnUnauthorized,
  ApiNetworkError,
  ApiResponseError,
  ApiTimeoutError,
} from '@/api/client'
import { acceptLegalDocuments, type LegalConsentsRequest } from '@/api/legal'
import { heldTelegramFrom, type HeldTelegram } from '@/api/telegramPending'
import {
  completeEmail as apiCompleteEmail,
  completeAccountTelegramLink as apiCompleteAccountTelegramLink,
  getMe,
  removeEmail as apiRemoveEmail,
  startAccountTelegramLink as apiStartAccountTelegramLink,
  switchRole as apiSwitchRole,
  TELEGRAM_COMPLETE_TIMEOUT_MS,
  unlinkTelegram as apiUnlinkTelegram,
  updateMe,
} from '@/api/users'
import { platform } from '@/platform'
import { clearPersisted, setPersistOwner } from '@/composables/persistedCache'
import { forgetDiaryMemory, setDiaryOwner } from '@/composables/diaryDeviceMemory'
import { host } from '@/platform/host'
import { carryBotHint, newMark, rememberLoginMark } from '@/platform/browser-login'
import { notifySessionEnd, resetAccountScope, type SessionEndReason } from '@/platform/session'
import type {
  AuthResponse,
  BrowserLoginResponse,
  BrowserLoginStartResponse,
  EmailCodeRequest,
  EmailLoginRequest,
  EmailRegisterStartRequest,
  EmailResetCompleteRequest,
  EmailResetStartRequest,
  EmailStartResponse,
  MasterApplicationInfo,
  TelegramPendingLinkStartRequest,
  TelegramPendingRequest,
  UserResponse,
  UserRole,
  UserUpdate,
} from '@/api/types'

/**
 * How restoring a saved session ended (Standalone phase 3, gate item R6).
 *   restored    -- the token is good, the user is loaded;
 *   none        -- nothing was saved;
 *   rejected    -- the server refused the token (401) or the account
 *                  (403): the token is removed;
 *   unreachable -- no answer (network, timeout, 5xx): the token is KEPT.
 *                  A launch of the installed app without network must not
 *                  throw away a 30-day sign-in.
 */
export type RestoreOutcome = 'restored' | 'none' | 'rejected' | 'unreachable'

/**
 * How a Mini App sign-in with initData ended (FE-474).
 *   signed-in   -- the session is set;
 *   held        -- the instance does not know this Telegram (FE-283), it is in
 *                  `heldTelegram`;
 *   refused     -- the server answered no: the session is cleared;
 *   unreachable -- no answer (network, timeout, 5xx, 408, 429), or a refusal
 *                  while a saved session is still unchecked: nothing is
 *                  cleared, another attempt may sign in.
 */
export type TelegramSignInOutcome = 'signed-in' | 'held' | 'refused' | 'unreachable'

/** Whether the failure says nothing about the person: ask again later. */
function isNoAnswer(error: unknown): boolean {
  if (error instanceof ApiNetworkError || error instanceof ApiTimeoutError) return true
  if (!(error instanceof ApiResponseError)) return false
  return error.status >= 500 || error.status === 408 || error.status === 429
}

/** Id of the session owner store: the account-scope reset skips it, `_clearSession` clears it. */
const AUTH_STORE_ID = 'auth'

/** How long a sign-up by email waits for its consent to be recorded (_recordConsent). */
export const CONSENT_TIMEOUT_MS = 4_000

/** Session state: the signed-in user, the platform-owned token, login/restore and profile writes. */
export const useAuthStore = defineStore(AUTH_STORE_ID, () => {
  // The Pinia this store lives in: its account scope is what _clearSession
  // resets. Set for the whole of setup (Pinia activates it before calling it).
  const pinia = getActivePinia()

  const user = ref<UserResponse | null>(null)
  const token = ref<string | null>(null)
  const loading = ref(false)
  // FE-283: the Telegram a door held instead of making an account for it
  // (api/telegramPending.ts). Set by the door's refusal, read by the choice
  // screen; kept in memory only -- it is a 10-minute handle, and a reload
  // simply asks the door again.
  const heldTelegram = ref<HeldTelegram | null>(null)

  const isAuthenticated = computed(() => !!token.value && !!user.value)

  // QW-4: null for unauthenticated users, not 'user'. Prevents false
  // positives in v-if="role === 'user'" guards for anonymous visitors.
  const role = computed(() => user.value?.role ?? null)

  // Self role-switch: the roles this account may switch into, surfaced by the
  // backend in UserResponse.role_switch (capability-derived since №256: null
  // for plain users, [user, master] for verified masters, all three for
  // admins — no feature flag). The settings UI shows a switch button per
  // allowed role except the current one.
  const allowedRoles = computed<UserRole[]>(() => user.value?.role_switch?.allowed_roles ?? [])

  // T5: the user's master-application state (status + rejection reason), so a
  // rejected/pending role='user' applicant can see the verdict without the
  // master-only /masters/me endpoint.
  const masterApplication = computed<MasterApplicationInfo | null>(
    () => user.value?.master_application ?? null,
  )

  // The token this page last read from storage or put there. It outlives the
  // session: one end can run twice (a logout answered 401).
  let heldToken: string | null = null

  /**
   * Set the session's token, or drop it (null). In the browser the tabs share
   * the carrier (platform/session-token.ts): a token there that is not this
   * page's own is another tab's newer sign-in and stays. A page that has held
   * none (a refused initData sign-in) removes whatever is saved.
   */
  function _setToken(newToken: string | null): void {
    token.value = newToken
    setAuthToken(newToken)
    if (newToken) {
      heldToken = newToken
      platform.writeSessionToken(newToken)
    } else if (heldToken === null || platform.readSessionToken() === heldToken) {
      platform.writeSessionToken(null)
    }
  }

  function _setUser(newUser: UserResponse | null): void {
    // Structural sharing: a /me poll answering the same user re-renders nothing.
    user.value = replaceEqualDeep(user.value, newUser)
    // Persisted screen data is per account: another account's copy goes.
    if (newUser) setPersistOwner(newUser.id)
    // The diary's draft and recent searches are per account too (FE-473).
    setDiaryOwner(newUser?.id ?? null)
  }

  /**
   * End the session: tell the `onSessionEnd` subscribers (composables with
   * module state), clear the token and user, the cached screen data, and
   * every other store (used by the 401 handler, logout and failed sign-ins).
   *
   * @param reason - `logout` when the person signed out, `dropped` otherwise.
   */
  function _clearSession(reason: SessionEndReason = 'dropped'): void {
    // First, before anything is cleared: the Telegram logout gate (useAuth)
    // and the role-freshness poll (useRoleFreshness) hook in here.
    notifySessionEnd(reason)
    _setToken(null)
    _setUser(null)
    // Cached screen data belongs to the account that fetched it: the copy
    // that survives reloads goes here, the Colada caches with the account
    // scope below (composables/queries/setup.ts, useQueryScopeStore).
    clearPersisted()
    setPersistOwner(null)
    // W-1 / FE-157: every other store goes back to its initial state, and
    // answers still in flight for this account land nowhere. Synchronous:
    // on a 401 it runs before the failing request's own catch.
    if (pinia) resetAccountScope(pinia, AUTH_STORE_ID)
  }

  // FIX 10.2: register callback so API client delegates 401 handling here.
  setOnUnauthorized(() => _clearSession())

  /**
   * Sign in with the Mini App's initData.
   *
   * @param savedTokenUnchecked - Whether this run holds a saved session the
   *   server did not answer about (`restoreSession` said `unreachable`). Such a
   *   session is not thrown away for a refusal here: initData is accepted for
   *   300 s only, the session outlives it, and the next attempt may restore it.
   */
  async function loginViaTelegram(
    initData: string,
    savedTokenUnchecked = false,
  ): Promise<TelegramSignInOutcome> {
    loading.value = true
    try {
      const response = await api.post<AuthResponse>('/api/v1/auth/telegram', {
        init_data: initData,
      })
      _setToken(response.session_token)
      _setUser(response.user)
      heldTelegram.value = null
      return 'signed-in'
    } catch (error) {
      // NEW-8: no console.error -- auth failure is a normal flow in production
      // (expired initData, banned user). Caller gets the outcome and handles it.
      // FE-283: a Telegram the instance does not know is not a failure to
      // word: the person is asked who they are (heldTelegram).
      const held = heldTelegramFrom(error)
      // FE-474: no answer is not a refusal. Nothing is cleared, a saved token
      // least of all: App.vue offers "try again".
      if (!held && (savedTokenUnchecked || isNoAnswer(error))) return 'unreachable'
      _clearSession()
      heldTelegram.value = held
      return held ? 'held' : 'refused'
    } finally {
      loading.value = false
    }
  }

  async function restoreSession(): Promise<RestoreOutcome> {
    const savedToken = platform.readSessionToken()
    if (!savedToken) return 'none'

    _setToken(savedToken)
    loading.value = true
    try {
      const me = await getMe()
      _setUser(me)
      return 'restored'
    } catch (error) {
      if (error instanceof ApiResponseError && (error.status === 401 || error.status === 403)) {
        _clearSession()
        return 'rejected'
      }
      // No answer about the token: keep it saved for the next attempt, but
      // this page is not signed in.
      token.value = null
      setAuthToken(null)
      _setUser(null)
      return 'unreachable'
    } finally {
      loading.value = false
    }
  }

  /**
   * Close `staleToken`'s session on the server, best-effort. The ONE place a
   * session this page is abandoning gets revoked (completeBrowserLogin,
   * discardSession): left alone it would stay live in Redis for the rest of
   * its 30 days with nobody holding it. A 401 (already gone) or no answer is
   * fine -- either way it is not this page's session any more. A 401 here
   * also fires the client's `onUnauthorized -> _clearSession`; the callers set
   * or clear the session themselves right after.
   */
  async function _revokeOnServer(staleToken: string): Promise<void> {
    setAuthToken(staleToken)
    try {
      await api.post('/api/v1/auth/logout')
    } catch {
      // Already gone (401) or unreachable -- it expires on its own.
    }
  }

  /**
   * Drop the session this page holds -- revoked on the server, forgotten
   * here -- WITHOUT logout()'s side effects (logout() closes the Mini App in
   * Telegram). Used when a restored session turns out not to belong to the
   * person who opened the app (useAuth.ts, initAuth).
   */
  async function discardSession(): Promise<void> {
    const current = token.value
    if (current) {
      await _revokeOnServer(current)
    }
    _clearSession()
  }

  /**
   * Browser sign-in, step 1: ask the backend for Telegram's URL, remember
   * `{ state, mark, destination }` in this browser (platform/browser-login.ts)
   * and leave for Telegram.
   *
   * @param destination - Where to land once signed in (useAuth.ts,
   *   loginDestination); null lands on the role's zone.
   * @throws The API error for the login screen to word.
   */
  async function startBrowserLogin(destination: string | null = null): Promise<void> {
    const mark = newMark()
    const started = await api.post<BrowserLoginStartResponse>(
      '/api/v1/auth/telegram/browser/start',
      { mark },
    )
    rememberLoginMark({ state: started.state, mark, destination: destination ?? undefined })
    host.location.assign(started.url)
  }

  /**
   * Browser sign-in, step 2 (on the return, after the mark matched): trade
   * Telegram's code for a session. A session already saved in this browser
   * -- the same account or another one -- is closed on the server first, so
   * it does not linger in Redis for the rest of its 30 days.
   *
   * @returns Whether THIS sign-in gave the bot the right to write.
   *
   * @throws The API error for the login screen to word; the saved session is
   *   then left as it was. For a Telegram the instance does not know it is the
   *   door's 409 and `heldTelegram` is set: the caller asks the person
   *   instead of wording it.
   */
  async function completeBrowserLogin(code: string, state: string, mark: string): Promise<boolean> {
    loading.value = true
    try {
      const response = await api.request<BrowserLoginResponse>(
        'POST',
        '/api/v1/auth/telegram/browser/complete',
        {
          body: { code, state, mark, language: host.navigator.language || null },
          timeoutMs: TELEGRAM_COMPLETE_TIMEOUT_MS,
        },
      )
      const previous = platform.readSessionToken()
      if (previous && previous !== response.session_token) {
        await _revokeOnServer(previous)
      }
      _setToken(response.session_token)
      _setUser(response.user)
      heldTelegram.value = null
      return response.bot_access_granted
    } catch (error) {
      heldTelegram.value = heldTelegramFrom(error)
      throw error
    } finally {
      loading.value = false
    }
  }

  /**
   * Keep a fresh session from a sign-in that happened on this page and load
   * `destination` anew. A session already saved in this browser -- the same
   * account or another one -- is closed on the server first.
   *
   * WHY A FRESH PAGE LOAD: every way in ends on one (the Telegram sign-in
   * comes back on a new page). initAuth then restores the session, the entry
   * stage (App.vue) is decided for this account, the router's first
   * navigation runs its guards with this role, and the person's language is
   * applied -- none of which a sign-in in the middle of a page redoes. The
   * session goes into storage only (no user in this store yet), so the login
   * screen stays up until the page leaves.
   *
   * @param destination - Where to land (useAuth.ts, loginDestination); null
   *   lands on `/`, where roleRedirect picks the role's zone.
   * @param botHint - Whether the page this lands on raises the bot hint
   *   (platform/browser-login.ts, THE BOT HINT). Always written, so a flag an
   *   earlier sign-in left does not outlive this one.
   */
  async function _finishOnFreshPage(
    sessionToken: string,
    destination: string | null,
    botHint: boolean = false,
  ): Promise<void> {
    const previous = platform.readSessionToken()
    if (previous && previous !== sessionToken) {
      await _revokeOnServer(previous)
      setAuthToken(null)
    }
    platform.writeSessionToken(sessionToken)
    carryBotHint(botHint)
    host.location.replace(destination ?? '/')
  }

  /**
   * Whether the page a sign-in of the held-Telegram choice lands on raises the
   * bot hint: only in the browser (in the Mini App the backend always answers
   * false and the bot is the app's own entry), and only when this sign-in did
   * not give the bot the right to write.
   */
  function _botHintFor(response: BrowserLoginResponse): boolean {
    return platform.name !== 'telegram' && !response.bot_access_granted
  }

  /**
   * Sign in with an address and a password (FE-282; backend BE-271, open
   * while the instance option login_email is on). Nothing of the password
   * is kept or logged here: it goes into the request body and nowhere else.
   *
   * @param destination - Where to land once signed in (loginDestination).
   * @throws The API error for the login screen to word
   *   (views/auth/emailAuth.ts); nothing is saved then.
   */
  async function loginViaEmail(
    credentials: EmailLoginRequest,
    destination: string | null = null,
  ): Promise<void> {
    const response = await api.post<AuthResponse>('/api/v1/auth/email/login', credentials)
    await _finishOnFreshPage(response.session_token, destination)
  }

  /**
   * Sign-up by email, step 1 (FE-282; BE-271): the details and the password
   * go to the server, a letter goes to the address. The answer is the same
   * whether or not the address already has an account (that one gets a
   * "you already have an account" letter instead of a code), so nothing here
   * tells which. No session yet.
   *
   * @returns The flow's handle (`attempt`) for step 2.
   * @throws The API error for the sign-up screen to word.
   */
  async function startEmailRegistration(
    body: EmailRegisterStartRequest,
  ): Promise<EmailStartResponse> {
    return await api.post<EmailStartResponse>('/api/v1/auth/email/register/start', body)
  }

  /**
   * Sign-up by email, step 2: the code from the letter makes the account
   * and a session in it, kept as a sign-in keeps it (_finishOnFreshPage).
   *
   * @param destination - Where to land once signed up (loginDestination).
   * @param consent - The legal documents the person accepted before the code
   *   (FE-195), recorded as soon as there is an account to record them on.
   * @throws The API error for the sign-up screen to word; nothing is saved.
   */
  async function completeEmailRegistration(
    body: EmailCodeRequest,
    destination: string | null = null,
    consent: LegalConsentsRequest | null = null,
  ): Promise<void> {
    const response = await api.post<AuthResponse>('/api/v1/auth/email/register/complete', body)
    if (consent) await _recordConsent(response.session_token, consent)
    await _finishOnFreshPage(response.session_token, destination)
  }

  /**
   * Record a consent on the account a sign-up has just made, best-effort: the
   * code is spent, so a failure here cannot send the person back to it. The
   * onboarding the page lands on asks what is recorded and shows the step to
   * whoever has nothing there (OnboardingView). It waits CONSENT_TIMEOUT_MS at
   * most: the session is not kept until it ends. The token is the client's for
   * this one request: the session is kept by _finishOnFreshPage.
   */
  async function _recordConsent(
    sessionToken: string,
    consent: LegalConsentsRequest,
  ): Promise<void> {
    setAuthToken(sessionToken)
    try {
      await acceptLegalDocuments(consent, CONSENT_TIMEOUT_MS)
    } catch {
      // Asked again in the onboarding.
    } finally {
      setAuthToken(null)
    }
  }

  /**
   * Password reset, step 1 (FE-282; BE-271): a code to the address. The
   * answer is the same for any address -- only an active account's gets a
   * letter (an account without a password too: the reset is how it gets
   * one) -- so nothing here tells which.
   *
   * @returns The flow's handle (`attempt`) for step 2.
   * @throws The API error for the reset screen to word.
   */
  async function startPasswordReset(body: EmailResetStartRequest): Promise<EmailStartResponse> {
    return await api.post<EmailStartResponse>('/api/v1/auth/email/reset/start', body)
  }

  /**
   * Password reset, step 2: the code and the new password. The server
   * closes every session of the account and opens none: this browser keeps
   * nothing, and the person signs in with the new password.
   *
   * @throws The API error for the reset screen to word.
   */
  async function completePasswordReset(body: EmailResetCompleteRequest): Promise<void> {
    await api.post<void>('/api/v1/auth/email/reset/complete', body)
  }

  /**
   * "I am new" (FE-283; BE-272): the held Telegram becomes an account, as the
   * door would have made it, and the session is kept as a sign-in keeps it
   * (_finishOnFreshPage). The server spends the held Telegram first, so a
   * refusal here is final for it: expired, or the account is deactivated.
   *
   * @param body - The held Telegram's token (`pending`, HeldTelegram.token).
   * @param destination - Where to land once signed in (loginDestination).
   * @throws The API error for the choice screen to word; nothing is saved.
   */
  async function signInAsNewTelegram(
    body: TelegramPendingRequest,
    destination: string | null = null,
  ): Promise<void> {
    const response = await api.post<BrowserLoginResponse>('/api/v1/auth/telegram/pending/new', body)
    await _finishOnFreshPage(response.session_token, destination, _botHintFor(response))
  }

  /**
   * "I have an account by email", step 1 (FE-283; BE-272): a code goes to the
   * address -- if an active account has it; the answer is the same for any
   * address, so nothing here tells which. The letter names the Telegram that
   * would be linked. Holds the held Telegram longer, as long as the code
   * lives.
   *
   * @param body - The held Telegram's token (`pending`, HeldTelegram.token) and
   *   the account's address.
   * @returns The flow's handle (`attempt`) for step 2.
   * @throws The API error for the choice screen to word.
   */
  async function startTelegramLink(
    body: TelegramPendingLinkStartRequest,
  ): Promise<EmailStartResponse> {
    return await api.post<EmailStartResponse>('/api/v1/auth/telegram/pending/link/start', body)
  }

  /**
   * "I have an account by email", step 2: the code proves the mailbox, the
   * held Telegram is written into that account, and the session is the
   * account's, kept as a sign-in keeps it (_finishOnFreshPage). The reloaded
   * page then finds the account carrying this Telegram's id, which is what
   * the Mini App's restored-session check compares (useAuth.ts, initAuth).
   *
   * @param destination - Where to land once signed in (loginDestination).
   * @throws The API error for the choice screen to word; nothing is saved.
   *   telegram_set and telegram_taken leave the held Telegram for "I am new".
   */
  async function completeTelegramLink(
    body: EmailCodeRequest,
    destination: string | null = null,
  ): Promise<void> {
    const response = await api.post<BrowserLoginResponse>(
      '/api/v1/auth/telegram/pending/link/complete',
      body,
    )
    await _finishOnFreshPage(response.session_token, destination, _botHintFor(response))
  }

  /** Forget the held Telegram: the choice is over (or no longer wanted). */
  function dropHeldTelegram(): void {
    heldTelegram.value = null
  }

  /**
   * Link Telegram, step 1 (FE-281; BE-270, open while the instance option
   * login_email is on): ask the backend for Telegram's URL for THIS account,
   * remember `{ state, mark, destination, kind: 'link' }` in this browser and
   * leave for Telegram. Telegram sends the browser back to the sign-in's
   * return address; useAuth.ts reads `kind` and finishes the link, not a
   * sign-in.
   *
   * @param destination - The page to come back to (the security screen).
   * @throws The API error for the screen to word (409 telegram_set, 429, 503).
   */
  async function startAccountTelegramLink(destination: string): Promise<void> {
    const mark = newMark()
    const started = await apiStartAccountTelegramLink(mark)
    rememberLoginMark({ state: started.state, mark, destination, kind: 'link' })
    host.location.assign(started.url)
  }

  /**
   * Link Telegram, step 2 (on the return, after the mark matched and the
   * session was restored): trade Telegram's code for the link. The account
   * the server answers with goes into the store.
   *
   * @throws The API error for the screen to word (400 login_expired /
   *   login_foreign / telegram_failed, 409 telegram_taken / telegram_set).
   */
  async function completeAccountTelegramLink(
    code: string,
    state: string,
    mark: string,
  ): Promise<UserResponse> {
    const updated = await apiCompleteAccountTelegramLink({ code, state, mark })
    _setUser(updated)
    return updated
  }

  /**
   * Unlink Telegram from the account (FE-281). The backend allows it only
   * while the account has a confirmed address and a password.
   *
   * @throws The API error for the screen to word (409 last_sign_in_method).
   */
  async function unlinkTelegram(): Promise<UserResponse> {
    const updated = await apiUnlinkTelegram()
    _setUser(updated)
    return updated
  }

  /**
   * Refetch /users/me and write the result into the store -- UNLESS the
   * session this call started under is no longer the current one by the
   * time it resolves (PROMPT №550, closing a PROMPT №549 adversarial finding).
   *
   * Pre-existing gap, only reachable in practice since T21-4/T21-5: before
   * useRoleFreshness.ts (PROMPT №546) started calling this on every
   * navigation and every 30s while foregrounded, fetchMe() ran rarely enough
   * (app boot, one screen mounting) that a call landing after logout was a
   * near-impossible timing coincidence. Promoting it to a routine background
   * call is what makes the race actually reachable: logout() stops FUTURE
   * poll ticks (stopRoleFreshnessPoll) but cannot cancel a request already
   * in flight, and this function used to check the token only at entry --
   * an in-flight call that resolved after `_clearSession()` ran would still
   * unconditionally `_setUser(me)`, resurrecting a stale user (and the role/
   * masterApplication computeds derived from it) into a session that had
   * already logged out or moved on.
   *
   * @returns Whether the attempt REACHED A DEFINITIVE OUTCOME (B2, PROMPT
   *   №724): no token / a successful fetch / a discarded-by-race fetch / a 401
   *   all resolve `true` -- each is a real answer, not something worth retrying
   *   sooner. Only a genuine transport failure (network blip, 5xx, anything
   *   this function does not recognise) resolves `false`. useRoleFreshness.ts
   *   uses this to decide whether the debounce/poll window may advance --
   *   before this, the window advanced unconditionally and a single failed
   *   attempt silently ate the whole staleness window with no retry.
   */
  async function fetchMe(): Promise<boolean> {
    if (!token.value) return true
    const requestToken = token.value
    try {
      const me = await getMe()
      // The token changed (cleared by logout, or a new session started)
      // while this request was in flight -- the session it was fetched for
      // is gone. Discard the result instead of writing it into whatever
      // session is current now. The round trip itself succeeded, so this
      // still counts as a definitive outcome, not a failure to retry.
      if (token.value !== requestToken) return true
      _setUser(me)
      return true
    } catch (error) {
      if (error instanceof ApiResponseError && error.status === 401) {
        // A 401 for a token that is no longer current says nothing about the
        // session the page holds now (the client skips it the same way).
        if (token.value === requestToken) _clearSession()
        return true
      }
      // Transport failure (network/5xx/unrecognised) -- no definitive answer
      // was reached. Caller should not treat this as a fresh fetch.
      return false
    }
  }

  /**
   * Update the current user's profile and store the fresh result.
   *
   * @returns The updated user on success.
   *
   * @throws On failure, so callers (e.g. the onboarding finish handler) can
   *   keep the user on the screen and show an error instead of advancing as
   *   if it saved.
   */
  async function updateProfile(body: UserUpdate): Promise<UserResponse> {
    const updated = await updateMe(body)
    _setUser(updated)
    return updated
  }

  /**
   * Confirm the account's address with the code from the letter (FE-281;
   * BE-270): the address is the account's, added or in place of the old one.
   * The account the server answers with goes into the store.
   *
   * @throws The API error for the screen to word (422 code_wrong, 410
   *   login_expired / code_exhausted, 409 email_taken, 429).
   */
  async function confirmEmail(body: EmailCodeRequest): Promise<UserResponse> {
    const updated = await apiCompleteEmail(body)
    _setUser(updated)
    return updated
  }

  /**
   * Remove the account's address and its password (FE-281; BE-270). The
   * account the server answers with goes into the store.
   *
   * @throws The API error for the screen to word (409 last_sign_in_method,
   *   404 no_email).
   */
  async function removeEmail(): Promise<UserResponse> {
    const updated = await apiRemoveEmail()
    _setUser(updated)
    return updated
  }

  /**
   * Switch the current account's role (TEST-ONLY tester tool) and store the
   * fresh profile. Navigation to the new role's dashboard is the caller's
   * job.
   *
   * @throws On failure, so the caller can show an error and stay put.
   */
  async function switchRole(target: UserRole): Promise<UserResponse> {
    const updated = await apiSwitchRole(target)
    _setUser(updated)
    return updated
  }

  /**
   * Sign out: revoke the session on the server (best-effort), then end it
   * here -- `_clearSession` resets every store (W-1). In Telegram this also
   * closes the Mini App.
   */
  async function logout(): Promise<void> {
    // In Telegram, "logout" closes the Mini App (product decision): on the
    // next open it starts fresh -> LoadingView -> auto re-login via initData.
    // Arm the logging-out gate FIRST so the App.vue gate shows LoadingView
    // during the brief window between _clearSession() (isAuthenticated -> false)
    // and the Mini App actually closing -- otherwise it would flash the
    // TelegramStubView ("Open via Telegram"). Outside Telegram there is
    // nothing to close: the cleared session puts the login screen up, and
    // the token is gone from storage (_setToken). useAuth arms the gate and
    // useRoleFreshness stops its poll (T21-4/T21-5) through onSessionEnd when
    // _clearSession('logout') announces the end -- before anything is cleared.
    const inTelegram = platform.name === 'telegram'
    // Read before the request: a 401 answer ends the session first
    // (api/client.ts), and the store then holds no user.
    const leaving = user.value?.id ?? null

    try {
      await api.post('/api/v1/auth/logout')
    } catch {
      // Ignore -- logging out anyway.
    } finally {
      _clearSession('logout')
      // The diary's device memory (draft, recent searches; FE-473): a sign-out
      // removes this account's, the next person on this device may be someone
      // else. A dropped session keeps it for the same person.
      forgetDiaryMemory(leaving)
      if (inTelegram) {
        // close() returns the user to the chat. Wrapped in try/catch so a
        // missing SDK (getWebApp throws) degrades to the previous behaviour
        // instead of breaking logout. Standalone close() is a no-op, so we
        // only call it in Telegram.
        try {
          platform.close()
        } catch {
          // SDK unavailable -- fall back silently; gate handles the rest.
        }
      }
    }
  }

  return {
    user,
    token,
    loading,
    heldTelegram,
    isAuthenticated,
    role,
    allowedRoles,
    masterApplication,
    loginViaTelegram,
    restoreSession,
    startBrowserLogin,
    completeBrowserLogin,
    loginViaEmail,
    startEmailRegistration,
    completeEmailRegistration,
    startPasswordReset,
    completePasswordReset,
    signInAsNewTelegram,
    startTelegramLink,
    completeTelegramLink,
    dropHeldTelegram,
    startAccountTelegramLink,
    completeAccountTelegramLink,
    unlinkTelegram,
    discardSession,
    fetchMe,
    updateProfile,
    confirmEmail,
    removeEmail,
    switchRole,
    logout,
  }
})
