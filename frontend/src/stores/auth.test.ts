// =============================================================================
// VELO Frontend -- stores/auth.ts Unit Tests (T1 stage 2 -- harness + stores)
// =============================================================================
//
// Covers loginViaTelegram, restoreSession, logout -- per the ranked T1 plan,
// sequenced after stores/bookings.ts since this store carries the most
// incidental complexity relative to its money-criticality: storage side
// effects and the session-end announcement (platform/session.ts).
//
// FE-157: the end of a session resets the other stores through the account
// scope (platform/session.ts), so the Pinia here is installed in an app with
// accountScopePlugin -- the way app.ts installs it -- and the resets are
// asserted on the REAL stores. Every store against the contract, over the
// real client's 401, lives in stores/session-reset.test.ts.
//
// Standalone phase 3: the token's carrier is the PLATFORM's call
// (platform/session-token.ts) -- sessionStorage in Telegram, localStorage
// outside. The @/platform mock below wires the REAL sessionTokenStore to
// each carrier by platformName, so these tests assert the actual storage a
// platform writes, not a stand-in.
//
// The composables that react to the session ending (the Telegram logout gate,
// the role-freshness poll) subscribe through onSessionEnd; their half is in
// composables/session-end.test.ts.
//
// loginViaTelegram calls `api.post` directly (no api/*.ts wrapper), so it is
// mocked at the @/api/client seam, same pattern as the stage-1 wrapper tests.
// restoreSession/fetchMe go through @/api/users -- mocked there instead.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { useMasterStore } from '@/stores/master'
import { useBookingsStore } from '@/stores/bookings'
import { BOT_HINT_KEY } from '@/platform/browser-login'
import { accountScopePlugin } from '@/platform/session'
import { flushPersisted, readPersisted, writePersisted } from '@/composables/persistedCache'
import { api, ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import * as usersApi from '@/api/users'
import type { AuthResponse, UserResponse } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  const post = vi.fn()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post,
      patch: vi.fn(),
      delete: vi.fn(),
      // BE-284: the browser return goes through api.request, for its own
      // timeout (pinned below); here it reaches `post`, so every call of
      // the sign-in is read in one place.
      request: vi.fn((_method: string, path: string, options?: { body?: unknown }) =>
        post(path, options?.body),
      ),
    },
  }
})

vi.mock('@/api/users')

const platformClose = vi.fn()
let platformName: 'telegram' | 'standalone' = 'standalone'
vi.mock('@/platform', async () => {
  const { sessionTokenStore } = await import('@/platform/session-token')
  const carriers = {
    telegram: sessionTokenStore(() => sessionStorage),
    standalone: sessionTokenStore(() => localStorage),
  }
  return {
    get platform() {
      return {
        name: platformName,
        close: platformClose,
        readSessionToken: () => carriers[platformName].read(),
        writeSessionToken: (token: string | null) => carriers[platformName].write(token),
      }
    },
  }
})

/** Put account data into the stores the old hand-kept reset lists covered. */
function fillAccountStores(): void {
  const master = useMasterStore()
  master.onboardingShownThisSession = true
  const bookings = useBookingsStore()
  bookings.dismissCheckin('practice_1')
}

/** The same stores are back to their initial state. */
function expectAccountStoresReset(): void {
  const master = useMasterStore()
  expect(master.onboardingShownThisSession).toBe(false)
  const bookings = useBookingsStore()
  expect(bookings.dismissedCheckins).toEqual([])
}

function fakeUser(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'user_1',
    role: 'user',
    first_name: 'Test',
    last_name: null,
    onboarding_completed: true,
    ...overrides,
  } as UserResponse
}

describe('useAuthStore', () => {
  beforeEach(() => {
    // Pinia runs plugins only once installed in an app (as in app.ts).
    const pinia = createPinia().use(accountScopePlugin)
    createApp({}).use(pinia)
    setActivePinia(pinia)
    sessionStorage.clear()
    localStorage.clear()
    vi.mocked(api.post).mockReset()
    vi.mocked(usersApi.getMe).mockReset()
    platformClose.mockReset()
    platformName = 'standalone'
  })

  // initData sign-in runs only inside Telegram, so these run on the telegram
  // platform. They ran on the default (standalone) before Standalone phase 3,
  // when one carrier (sessionStorage) served both platforms; the assertions
  // on sessionStorage were right then and are right now for Telegram.
  describe('loginViaTelegram', () => {
    beforeEach(() => {
      platformName = 'telegram'
    })

    it('on success: sets token + user, persists the token, says signed-in', async () => {
      const response: AuthResponse = { session_token: 'tok_1', user: fakeUser() }
      vi.mocked(api.post).mockResolvedValue(response)
      const store = useAuthStore()

      const result = await store.loginViaTelegram('init_data_payload')

      expect(result).toBe('signed-in')
      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/telegram', {
        init_data: 'init_data_payload',
      })
      expect(store.token).toBe('tok_1')
      expect(store.user).toEqual(fakeUser())
      expect(sessionStorage.getItem('velo_token')).toBe('tok_1')
      // Telegram never writes the persistent carrier (session-token.ts).
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(store.isAuthenticated).toBe(true)
    })

    it.each([
      ['an unknown failure', new Error('expired initData')],
      ['401', new ApiResponseError(401, 'x', 'unauthorized')],
      ['403', new ApiResponseError(403, 'x', 'forbidden')],
      ['422', new ApiResponseError(422, 'x', 'validation_error')],
    ])('refused (%s): the session is cleared, the saved token too', async (_name, error) => {
      sessionStorage.setItem('velo_token', 'tok_saved')
      vi.mocked(api.post).mockRejectedValue(error)
      const store = useAuthStore()

      const result = await store.loginViaTelegram('stale_init_data')

      expect(result).toBe('refused')
      expect(store.token).toBeNull()
      expect(store.user).toBeNull()
      expect(sessionStorage.getItem('velo_token')).toBeNull()
    })

    // FE-474: no answer says nothing about the person or their session.
    it.each([
      ['no network', new ApiNetworkError()],
      ['a timeout', new ApiTimeoutError()],
      ['500', new ApiResponseError(500, 'x')],
      ['503', new ApiResponseError(503, 'x')],
      ['408', new ApiResponseError(408, 'x')],
      ['429', new ApiResponseError(429, 'x', 'rate_limited')],
    ])('no answer (%s): unreachable, the saved token is kept', async (_name, error) => {
      sessionStorage.setItem('velo_token', 'tok_saved')
      vi.mocked(api.post).mockRejectedValue(error)
      const store = useAuthStore()

      const result = await store.loginViaTelegram('init_data_payload')

      expect(result).toBe('unreachable')
      expect(store.isAuthenticated).toBe(false)
      expect(sessionStorage.getItem('velo_token')).toBe('tok_saved')
    })

    it('a refusal while the saved session is unchecked: unreachable, the token is kept', async () => {
      sessionStorage.setItem('velo_token', 'tok_saved')
      vi.mocked(api.post).mockRejectedValue(new ApiResponseError(401, 'x', 'unauthorized'))
      const store = useAuthStore()

      const result = await store.loginViaTelegram('stale_init_data', true)

      expect(result).toBe('unreachable')
      expect(sessionStorage.getItem('velo_token')).toBe('tok_saved')
    })

    it('an unknown Telegram is held even while a saved session is unchecked', async () => {
      sessionStorage.setItem('velo_token', 'tok_saved')
      vi.mocked(api.post).mockRejectedValue(
        Object.assign(new ApiResponseError(409, 'x', 'telegram_unknown'), {
          extra: { pending: 'tok_pending', telegram: { first_name: 'Anna', username: null } },
        }),
      )
      const store = useAuthStore()

      const result = await store.loginViaTelegram('init_data_payload', true)

      expect(result).toBe('held')
      expect(store.heldTelegram?.token).toBe('tok_pending')
      expect(sessionStorage.getItem('velo_token')).toBeNull()
    })
  })

  // FE-283: a Telegram the instance does not know is held for the choice
  // (api/telegramPending.ts), at both doors -- and only until the next outcome.
  it('the browser return waits for comms longer than the default 15 seconds (BE-284)', async () => {
    vi.mocked(api.post).mockResolvedValue({
      session_token: 'tok_1',
      user: fakeUser(),
      bot_access_granted: true,
    })
    const store = useAuthStore()

    await store.completeBrowserLogin('C1', 'S1', 'M1')

    expect(api.request).toHaveBeenCalledWith(
      'POST',
      '/api/v1/auth/telegram/browser/complete',
      expect.objectContaining({ timeoutMs: 40_000 }),
    )
    expect(usersApi.TELEGRAM_COMPLETE_TIMEOUT_MS).toBe(40_000)
  })

  describe('a Telegram the instance does not know', () => {
    const door = Object.assign(
      new ApiResponseError(409, 'This Telegram has no account here yet.', 'telegram_unknown'),
      { extra: { pending: 'tok_pending', telegram: { first_name: 'Anna', username: 'anna' } } },
    )
    const held = { token: 'tok_pending', firstName: 'Anna', username: 'anna' }

    const DOORS: Array<[string, (store: ReturnType<typeof useAuthStore>) => Promise<unknown>]> = [
      ['the Mini App (initData)', (store) => store.loginViaTelegram('init_data_payload')],
      [
        'the browser return',
        (store) => store.completeBrowserLogin('C1', 'S1', 'M1').catch(() => {}),
      ],
    ]

    it.each(DOORS)('%s: held for the choice, no session', async (_name, signIn) => {
      vi.mocked(api.post).mockRejectedValue(door)
      const store = useAuthStore()

      await signIn(store)

      expect(store.heldTelegram).toEqual(held)
      expect(store.token).toBeNull()
      expect(store.isAuthenticated).toBe(false)
    })

    it.each(DOORS)(
      '%s: a later sign-in forgets it -- a logout never brings the old choice back',
      async (_name, signIn) => {
        vi.mocked(api.post).mockRejectedValueOnce(door)
        const store = useAuthStore()
        await signIn(store)
        expect(store.heldTelegram).toEqual(held)

        vi.mocked(api.post).mockResolvedValue({
          session_token: 'tok_1',
          user: fakeUser(),
          bot_access_granted: true,
        })
        await signIn(store)

        expect(store.isAuthenticated).toBe(true)
        expect(store.heldTelegram).toBeNull()
      },
    )

    it('the browser return still throws it, for the caller that must not word it as a failure', async () => {
      vi.mocked(api.post).mockRejectedValue(door)

      await expect(useAuthStore().completeBrowserLogin('C1', 'S1', 'M1')).rejects.toBe(door)
    })
  })

  // FE-283: the choice ends on a fresh page load, which would lose the "the bot
  // may not write to you" hint the browser sign-in raises in memory -- so the
  // fact crosses in a one-shot flag (platform/browser-login.ts, THE BOT HINT).
  describe('the choice after an unknown Telegram -- the bot hint across the fresh page', () => {
    const CHOICES: Array<[string, (store: ReturnType<typeof useAuthStore>) => Promise<void>]> = [
      ['"I am new"', (store) => store.signInAsNewTelegram({ pending: 'tok_pending' })],
      [
        'the code of the link',
        (store) => store.completeTelegramLink({ attempt: 'att_1', code: '123456' }),
      ],
    ]
    const signedIn = (granted: boolean) => ({
      session_token: 'tok_1',
      user: fakeUser(),
      bot_access_granted: granted,
    })
    let replace: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    })

    afterEach(() => {
      replace.mockRestore()
    })

    it.each(CHOICES)(
      '%s, the bot not given the right to write: the hint rides across',
      async (_name, choose) => {
        vi.mocked(api.post).mockResolvedValue(signedIn(false))

        await choose(useAuthStore())

        expect(sessionStorage.getItem(BOT_HINT_KEY)).toBe('1')
        expect(replace).toHaveBeenCalledTimes(1)
      },
    )

    it.each(CHOICES)(
      '%s, the bot given the right to write: nothing to say after the reload',
      async (_name, choose) => {
        sessionStorage.setItem(BOT_HINT_KEY, '1')
        vi.mocked(api.post).mockResolvedValue(signedIn(true))

        await choose(useAuthStore())

        expect(sessionStorage.getItem(BOT_HINT_KEY)).toBeNull()
      },
    )

    it.each(CHOICES)(
      '%s inside the Mini App: never -- the backend always answers false there',
      async (_name, choose) => {
        platformName = 'telegram'
        vi.mocked(api.post).mockResolvedValue(signedIn(false))

        await choose(useAuthStore())

        expect(sessionStorage.getItem(BOT_HINT_KEY)).toBeNull()
      },
    )

    it('a sign-in by email carries no hint, and clears one an earlier sign-in left behind', async () => {
      sessionStorage.setItem(BOT_HINT_KEY, '1')
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_mail', user: fakeUser() })

      await useAuthStore().loginViaEmail({
        address: 'anna@example.test',
        password: 'long enough secret',
      })

      expect(sessionStorage.getItem(BOT_HINT_KEY)).toBeNull()
    })
  })

  // FE-282: the email sign-in keeps the session in storage and loads the
  // destination anew -- the same fresh page every way in ends on.
  describe('loginViaEmail', () => {
    const credentials = { address: 'anna@example.test', password: 'long enough secret' }
    let replace: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    })

    afterEach(() => {
      replace.mockRestore()
    })

    it('posts the credentials, saves the session and loads the destination', async () => {
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_mail', user: fakeUser() })
      const store = useAuthStore()

      await store.loginViaEmail(credentials, '/admin/support?ticket=7')

      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/email/login', credentials)
      expect(localStorage.getItem('velo_token')).toBe('tok_mail')
      expect(replace).toHaveBeenCalledWith('/admin/support?ticket=7')
      // The store waits for the fresh page: no user yet, the login screen stays.
      expect(store.isAuthenticated).toBe(false)
    })

    it('without a destination lands on the root, where roleRedirect decides', async () => {
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_mail', user: fakeUser() })

      await useAuthStore().loginViaEmail(credentials)

      expect(replace).toHaveBeenCalledWith('/')
    })

    it('closes a session this browser still holds before it keeps the new one', async () => {
      localStorage.setItem('velo_token', 'tok_old')
      vi.mocked(api.post).mockImplementation(async (path: string) =>
        path === '/api/v1/auth/email/login'
          ? { session_token: 'tok_mail', user: fakeUser() }
          : undefined,
      )

      await useAuthStore().loginViaEmail(credentials)

      expect(vi.mocked(api.post).mock.calls.map((call) => call[0])).toEqual([
        '/api/v1/auth/email/login',
        '/api/v1/auth/logout',
      ])
      expect(localStorage.getItem('velo_token')).toBe('tok_mail')
    })

    it('the session this browser already holds is not closed when it comes back', async () => {
      localStorage.setItem('velo_token', 'tok_mail')
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_mail', user: fakeUser() })

      await useAuthStore().loginViaEmail(credentials)

      expect(vi.mocked(api.post).mock.calls.map((call) => call[0])).toEqual([
        '/api/v1/auth/email/login',
      ])
      expect(localStorage.getItem('velo_token')).toBe('tok_mail')
    })

    it('a refusal saves nothing, goes nowhere and reaches the caller', async () => {
      vi.mocked(api.post).mockRejectedValue(
        new ApiResponseError(401, 'Session expired', 'unauthorized'),
      )

      await expect(useAuthStore().loginViaEmail(credentials)).rejects.toBeInstanceOf(
        ApiResponseError,
      )
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(replace).not.toHaveBeenCalled()
    })
  })

  // FE-282: the sign-up by email -- the start keeps nothing, the code makes
  // the session and loads the destination anew, as the sign-in does.
  describe('email registration', () => {
    let replace: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    })

    afterEach(() => {
      replace.mockRestore()
    })

    it('the start sends the details and keeps nothing', async () => {
      const started = { attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' }
      vi.mocked(api.post).mockResolvedValue(started)
      const body = {
        address: 'anna@example.test',
        password: 'long enough secret',
        first_name: 'Anna',
        language: 'ru',
        timezone: 'Europe/Berlin',
      }

      expect(await useAuthStore().startEmailRegistration(body)).toEqual(started)

      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/email/register/start', body)
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(replace).not.toHaveBeenCalled()
    })

    it('the code makes the session and lands on the destination', async () => {
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_new', user: fakeUser() })

      await useAuthStore().completeEmailRegistration(
        { attempt: 'att_1', code: '123456' },
        '/user/practice/42',
      )

      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/email/register/complete', {
        attempt: 'att_1',
        code: '123456',
      })
      expect(localStorage.getItem('velo_token')).toBe('tok_new')
      expect(replace).toHaveBeenCalledWith('/user/practice/42')
    })

    it('a refused code saves nothing and goes nowhere', async () => {
      vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', 'code_wrong'))

      await expect(
        useAuthStore().completeEmailRegistration({ attempt: 'att_1', code: '000000' }),
      ).rejects.toBeInstanceOf(ApiResponseError)
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(replace).not.toHaveBeenCalled()
    })
  })

  // FE-282: the password reset -- a code, then a new password; no session
  // comes of it, so this browser keeps nothing and goes nowhere.
  describe('password reset', () => {
    let replace: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    })

    afterEach(() => {
      replace.mockRestore()
    })

    it('the start sends the address and keeps nothing', async () => {
      const started = { attempt: 'att_r', expires_at: '2026-11-30T12:10:00Z' }
      vi.mocked(api.post).mockResolvedValue(started)

      expect(await useAuthStore().startPasswordReset({ address: 'anna@example.test' })).toEqual(
        started,
      )
      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/email/reset/start', {
        address: 'anna@example.test',
      })
      expect(localStorage.getItem('velo_token')).toBeNull()
    })

    it('the new password goes with the code; no session, no page change', async () => {
      vi.mocked(api.post).mockResolvedValue(undefined)
      const store = useAuthStore()
      const body = { attempt: 'att_r', code: '123456', password: 'long enough secret' }

      await store.completePasswordReset(body)

      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/email/reset/complete', body)
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(store.isAuthenticated).toBe(false)
      expect(replace).not.toHaveBeenCalled()
    })
  })

  // FE-281: the email doors answer with the account as it now is; the store
  // takes that answer (no second read), as updateProfile does.
  describe('email of the account', () => {
    it('confirmEmail sends the code and keeps the account the server answers with', async () => {
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser()
      const answer = fakeUser({ email: 'anna@example.test' })
      vi.mocked(usersApi.completeEmail).mockResolvedValue(answer)

      expect(await store.confirmEmail({ attempt: 'att_1', code: '123456' })).toEqual(answer)

      expect(usersApi.completeEmail).toHaveBeenCalledWith({ attempt: 'att_1', code: '123456' })
      expect(store.user?.email).toBe('anna@example.test')
      expect(usersApi.getMe).not.toHaveBeenCalled()
    })

    it('removeEmail keeps the account the server answers with', async () => {
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser({ email: 'anna@example.test' })
      vi.mocked(usersApi.removeEmail).mockResolvedValue(fakeUser({ email: null }))

      await store.removeEmail()

      expect(store.user?.email).toBeNull()
      expect(usersApi.getMe).not.toHaveBeenCalled()
    })

    it('a refusal leaves the account as it was and reaches the screen', async () => {
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser({ email: 'anna@example.test' })
      vi.mocked(usersApi.removeEmail).mockRejectedValue(
        new ApiResponseError(409, 'x', 'last_sign_in_method'),
      )

      await expect(store.removeEmail()).rejects.toBeInstanceOf(ApiResponseError)

      expect(store.user?.email).toBe('anna@example.test')
    })
  })

  // Standalone phase 3 (gate R6): restoreSession reports HOW it ended instead
  // of a boolean. The old "getMe fails -> clears session, false" was right
  // for any failure when a token lived one Mini App run; with a 30-day token
  // in localStorage it would throw the sign-in away on a network blip. It is
  // now split: 401/403 still clear (rejected), no answer keeps the token
  // (unreachable).
  describe('restoreSession', () => {
    it('no saved token: none, without calling getMe', async () => {
      const store = useAuthStore()

      const result = await store.restoreSession()

      expect(result).toBe('none')
      expect(usersApi.getMe).not.toHaveBeenCalled()
    })

    it('saved token + getMe succeeds: restores token + user', async () => {
      localStorage.setItem('velo_token', 'saved_tok')
      vi.mocked(usersApi.getMe).mockResolvedValue(fakeUser({ id: 'user_2' }))
      const store = useAuthStore()

      const result = await store.restoreSession()

      expect(result).toBe('restored')
      expect(store.token).toBe('saved_tok')
      expect(store.user).toEqual(fakeUser({ id: 'user_2' }))
    })

    it('saved token + 401: rejected, session cleared, token removed from storage', async () => {
      localStorage.setItem('velo_token', 'stale_tok')
      vi.mocked(usersApi.getMe).mockRejectedValue(
        new ApiResponseError(401, 'Session expired', 'unauthorized'),
      )
      const store = useAuthStore()

      const result = await store.restoreSession()

      expect(result).toBe('rejected')
      expect(store.token).toBeNull()
      expect(localStorage.getItem('velo_token')).toBeNull()
    })

    it('saved token + 403 (deactivated account): rejected, token removed', async () => {
      localStorage.setItem('velo_token', 'tok_of_disabled')
      vi.mocked(usersApi.getMe).mockRejectedValue(
        new ApiResponseError(403, 'Account is deactivated', 'account_deactivated'),
      )
      const store = useAuthStore()

      expect(await store.restoreSession()).toBe('rejected')
      expect(localStorage.getItem('velo_token')).toBeNull()
    })

    it('saved token + no answer: unreachable, NOT signed in, token KEPT for the next launch', async () => {
      localStorage.setItem('velo_token', 'good_tok')
      vi.mocked(usersApi.getMe).mockRejectedValue(new ApiNetworkError())
      const store = useAuthStore()

      const result = await store.restoreSession()

      expect(result).toBe('unreachable')
      expect(store.isAuthenticated).toBe(false)
      expect(store.token).toBeNull()
      expect(localStorage.getItem('velo_token')).toBe('good_tok')
    })

    it('saved token + 5xx: unreachable, token kept', async () => {
      localStorage.setItem('velo_token', 'good_tok')
      vi.mocked(usersApi.getMe).mockRejectedValue(
        new ApiResponseError(502, 'Bad gateway', 'bad_gateway'),
      )
      const store = useAuthStore()

      expect(await store.restoreSession()).toBe('unreachable')
      expect(localStorage.getItem('velo_token')).toBe('good_tok')
    })

    it('Telegram reads its own carrier, never the persistent one', async () => {
      platformName = 'telegram'
      localStorage.setItem('velo_token', 'browser_tok')
      const store = useAuthStore()

      expect(await store.restoreSession()).toBe('none')
      expect(usersApi.getMe).not.toHaveBeenCalled()
    })
  })

  // FE-532: in the browser the tabs share the carrier, so what is saved may be
  // a newer sign-in made in another tab.
  describe('the saved token when a session ends', () => {
    const revoked = new ApiResponseError(401, 'Session expired', 'unauthorized')

    async function restored() {
      localStorage.setItem('velo_token', 'tok_own')
      vi.mocked(usersApi.getMe).mockResolvedValueOnce(fakeUser())
      const store = useAuthStore()
      await store.restoreSession()
      vi.mocked(usersApi.getMe).mockRejectedValue(revoked)
      return store
    }

    const endings: Array<[string, (store: ReturnType<typeof useAuthStore>) => Promise<unknown>]> = [
      ['a 401', (store) => store.fetchMe()],
      ['a logout', (store) => store.logout()],
      // A logout with a revoked token ends the session twice: the 401 first.
      ['a 401, then a logout', (store) => store.fetchMe().then(() => store.logout())],
    ]

    it.each(endings)("%s removes this page's own token", async (_name, end) => {
      const store = await restored()

      await end(store)

      expect(store.token).toBeNull()
      expect(localStorage.getItem('velo_token')).toBeNull()
    })

    it.each(endings)('%s leaves the newer sign-in of another tab', async (_name, end) => {
      const store = await restored()
      localStorage.setItem('velo_token', 'tok_newer')

      await end(store)

      expect(store.token).toBeNull()
      expect(localStorage.getItem('velo_token')).toBe('tok_newer')
    })

    it('a refused restore leaves a sign-in another tab made while it was in flight', async () => {
      localStorage.setItem('velo_token', 'tok_own')
      vi.mocked(usersApi.getMe).mockImplementation(async () => {
        localStorage.setItem('velo_token', 'tok_newer')
        throw revoked
      })

      await expect(useAuthStore().restoreSession()).resolves.toBe('rejected')

      expect(localStorage.getItem('velo_token')).toBe('tok_newer')
    })
  })

  describe('persisted screen data', () => {
    it('belongs to the signed-in account and is wiped on logout', async () => {
      platformName = 'telegram'
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_1', user: fakeUser() })
      const store = useAuthStore()
      await store.loginViaTelegram('init')
      writePersisted('bookings.upcoming', [{ id: 'b1' }])
      flushPersisted()
      expect(readPersisted('bookings.upcoming')?.data).toEqual([{ id: 'b1' }])

      platformName = 'standalone'
      vi.mocked(api.post).mockResolvedValue(undefined)
      await store.logout()
      expect(readPersisted('bookings.upcoming')).toBeUndefined()
      expect(Object.keys(sessionStorage).some((k) => k.startsWith('velo:screen-cache:'))).toBe(
        false,
      )
    })

    it('a refused restore resets the other stores with the session (W-1)', async () => {
      // The 401 path into _clearSession, not logout: before FE-157 it reset
      // only the bookings store, and that one asynchronously.
      localStorage.setItem('velo_token', 'tok')
      const store = useAuthStore()
      fillAccountStores()
      vi.mocked(usersApi.getMe).mockRejectedValue(
        new ApiResponseError(401, 'Session expired', 'unauthorized'),
      )

      await expect(store.restoreSession()).resolves.toBe('rejected')

      expectAccountStoresReset()
    })
  })

  describe('logout', () => {
    it('standalone: posts logout, clears the session, does NOT touch the Telegram gate (store reset: session-reset.test.ts)', async () => {
      platformName = 'standalone'
      vi.mocked(api.post).mockResolvedValue(undefined)
      localStorage.setItem('velo_token', 'tok')
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser()

      await store.logout()

      expect(api.post).toHaveBeenCalledWith('/api/v1/auth/logout')
      expect(store.token).toBeNull()
      expect(store.user).toBeNull()
      // Standalone phase 3, item 6: the persistent token is gone too.
      expect(localStorage.getItem('velo_token')).toBeNull()
      expect(platformClose).not.toHaveBeenCalled()
    })

    it('Telegram: clears the session, then closes the Mini App (the gate: composables/session-end.test.ts)', async () => {
      platformName = 'telegram'
      vi.mocked(api.post).mockResolvedValue(undefined)
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser()

      await store.logout()

      expect(store.token).toBeNull()
      expect(platformClose).toHaveBeenCalledTimes(1)
    })

    it('clears session even when the logout POST fails (best-effort)', async () => {
      platformName = 'standalone'
      vi.mocked(api.post).mockRejectedValue(new Error('network error'))
      const store = useAuthStore()
      store.token = 'tok'
      store.user = fakeUser()

      await store.logout()

      expect(store.token).toBeNull()
      expect(store.user).toBeNull()
    })
  })

  // -- PROMPT №550: logout race (PROMPT №549 adversarial finding) --------------
  // fetchMe() now runs routinely (useRoleFreshness.ts -- every navigation,
  // every 30s foregrounded), not just at boot, so a call already in flight
  // when logout() fires is a real, not theoretical, timing window. Before
  // this fix, fetchMe() checked the token only at entry and wrote
  // unconditionally on success -- a stale response landing after
  // _clearSession() would resurrect a cleared session's user.
  describe('fetchMe', () => {
    it('discards a response that resolves AFTER logout -- does not repopulate the store', async () => {
      const store = useAuthStore()
      store.token = 'tok_1'
      store.user = fakeUser()

      // getMe() is deliberately left unresolved -- simulates a request still
      // in flight at the moment logout() runs.
      let resolveGetMe: (user: UserResponse) => void = () => {}
      vi.mocked(usersApi.getMe).mockImplementation(
        () =>
          new Promise<UserResponse>((resolve) => {
            resolveGetMe = resolve
          }),
      )
      const fetchPromise = store.fetchMe()

      // Logout completes WHILE the fetch above is still pending.
      vi.mocked(api.post).mockResolvedValue(undefined)
      await store.logout()
      expect(store.token).toBeNull()
      expect(store.user).toBeNull()

      // NOW the stale request resolves, with a user for a session that no
      // longer exists.
      resolveGetMe(fakeUser({ id: 'resurrected_user' }))
      await fetchPromise

      // If fetchMe() still wrote unconditionally (the reverted behavior),
      // user/token would be resurrected here even though logout cleared them.
      expect(store.user).toBeNull()
      expect(store.token).toBeNull()
    })

    it('a 401 for a token replaced while in flight does not end the new session', async () => {
      const store = useAuthStore()
      store.token = 'tok_1'
      store.user = fakeUser()
      let rejectGetMe: (error: unknown) => void = () => {}
      vi.mocked(usersApi.getMe).mockImplementation(
        () =>
          new Promise<UserResponse>((_resolve, reject) => {
            rejectGetMe = reject
          }),
      )
      const fetchPromise = store.fetchMe()

      // A new session takes over while the old token's /me is in flight.
      store.token = 'tok_2'
      store.user = fakeUser({ id: 'user_2' })
      fillAccountStores()
      rejectGetMe(new ApiResponseError(401, 'Session expired', 'unauthorized'))

      await expect(fetchPromise).resolves.toBe(true)
      expect(store.token).toBe('tok_2')
      expect(store.user?.id).toBe('user_2')
      expect(useMasterStore().onboardingShownThisSession).toBe(true)
    })

    it('a 401 for the current token ends the session and resets the stores', async () => {
      const store = useAuthStore()
      store.token = 'tok_1'
      store.user = fakeUser()
      fillAccountStores()
      vi.mocked(usersApi.getMe).mockRejectedValue(
        new ApiResponseError(401, 'Session expired', 'unauthorized'),
      )

      await expect(store.fetchMe()).resolves.toBe(true)

      expect(store.token).toBeNull()
      expect(store.user).toBeNull()
      expectAccountStoresReset()
    })

    it('still writes the result for a request that resolves BEFORE anything else changes the session', async () => {
      const store = useAuthStore()
      store.token = 'tok_1'
      store.user = fakeUser()
      vi.mocked(usersApi.getMe).mockResolvedValue(fakeUser({ id: 'refreshed_user' }))

      await store.fetchMe()

      expect(store.user).toEqual(fakeUser({ id: 'refreshed_user' }))
      expect(store.token).toBe('tok_1')
    })
  })
})
