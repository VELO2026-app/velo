// =============================================================================
// VELO Frontend -- App.vue Entry Gate Tests (FE-39)
// =============================================================================
//
// The unit under test is App.vue's entry gate: the LoadingView splash and the
// stage machine (welcome | onboarding | app) it feeds. Everything the gate
// READS is real -- the pinia auth store with its isAuthenticated /
// onboarding_completed fields. Everything around it is mocked at module
// boundaries:
//   - @/composables/useAuth: initAuth() is the gate's trigger; the test
//     controls when readiness flips, the same seam the real composable
//     resolves after restoreSession()/loginViaTelegram().
//   - App-root side-effect composables (background stabilizer, viewport
//     geometry, keyboard dismiss, role-freshness poll): window/interval
//     plumbing owned by the app root, not part of the gate's contract.
//   - OnboardingView: a four-step carousel with its own test file; a stub
//     that emits `done` keeps this file about the gate, not the carousel.
// The router is a REAL memory-history router (the same navigation state
// machine the shipped createWebHistory build uses -- see UserShell.test.ts),
// so "stage === 'app'" is observable as RouterView rendering the matched
// stub route. WelcomeView/LoadingView/LoadingErrorView and the two sign-in
// screens (TelegramStubView inside Telegram, TelegramLoginView outside --
// Standalone phase 3) stay real: they are cheap markup, and their root
// classes are the gate's observable output. @/platform is mocked only for
// its NAME, which picks the sign-in screen.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import App from '@/App.vue'
import { useAuthStore } from '@/stores/auth'
import { useEscapeLayer } from '@/components/ui'
import { clearLocaleHint, getLocale, readLocaleHint, setLocale, t } from '@/locales'
import { loginDestination, loginNotice } from '@/composables/useAuth'
import { applyInstanceConfig } from '@/platform/instance'
import { firstScreenFailed, unreachableNavigations } from '@/router/chunkRecovery'
import { firstScreenStalled } from '@/router/firstScreen'
import type { UserResponse } from '@/api/types'
import { phoneWindow } from '@/platform/testing'

// FE-157 s2: the boot must not warm the other locales (App.vue used to load
// every catalog two seconds after mount). The real module, with the two
// loaders App could call wrapped in spies.
const localeLoads = vi.hoisted(() => ({ load: vi.fn(), warm: vi.fn() }))
vi.mock('@/locales', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/locales')>()
  return {
    ...real,
    loadLocale: (code: string) => {
      localeLoads.load(code)
      return real.loadLocale(code)
    },
    warmLocale: (code: string) => {
      localeLoads.warm(code)
      real.warmLocale(code)
    },
  }
})

// Shared refs the mocked useAuth() hands to App.vue. Declared in the module
// body and only DEREFERENCED inside the useAuth() closure -- the vi.mock
// factory itself must not touch them (factories run before module bodies,
// closures run during component setup).
const ready = ref(false)
const loggingOut = ref(false)
const restoreUnreachable = ref(false)
const botAccessHint = ref(false)
const initAuth = vi.fn()
// FE-81: whether the gate sees a school invite startapp. A plain let, not a
// ref: opensOnSchoolInvite is a plain function, and the mock closure
// dereferences it at call time, like mockRole in the join-screen tests.
let schoolInviteStartParam = false
let platformName: 'telegram' | 'standalone' = 'standalone'
// FE-474: whether Telegram launched the page (platform/launch.ts decides it before the app).
let telegramLaunch = false
vi.mock('@/platform/launch', () => ({ launchedByTelegram: () => telegramLaunch }))

// FE-233: the native Back button the app root drives while an overlay is open.
const backButton = vi.hoisted(() => ({ show: vi.fn(), hide: vi.fn() }))

vi.mock('@/platform', () => ({
  get platform() {
    return {
      name: platformName,
      readSessionToken: () => null,
      writeSessionToken: () => {},
      showBackButton: backButton.show,
      hideBackButton: backButton.hide,
    }
  },
}))

vi.mock('@/composables/useAuth', async () => {
  const { computed } = await import('vue')
  const { useAuthStore } = await import('@/stores/auth')
  const { ref: vueRef } = await import('vue')
  return {
    useAuth: () => ({
      isReady: ready,
      isLoggingOut: loggingOut,
      restoreUnreachable,
      botAccessHint,
      isAuthenticated: computed(() => useAuthStore().isAuthenticated),
      initAuth,
    }),
    opensOnSchoolInvite: () => schoolInviteStartParam,
    // TelegramLoginView's own imports.
    loginNotice: vueRef(null),
    loginNoticeFor: () => 'telegram_failed',
    // TelegramPendingView's own import (FE-283).
    loginDestination: vueRef(null),
  }
})

// FE-362: the error screen's retry reloads the page, once the server answers (FE-474);
// the test only watches it.
const reloadFresh = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('@/platform/chunk-reload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/chunk-reload')>()),
  reloadFresh,
  serverAnswersWithin: () => Promise.resolve(true),
}))

// The first-screen gate delegates to the real one unless a test makes it throw.
let firstScreenError: Error | null = null
// The gate's cap ran out before the first navigation ended.
let firstScreenSkipped = false
vi.mock('@/router/firstScreen', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/router/firstScreen')>()
  return {
    ...actual,
    firstScreenReady: (...args: Parameters<typeof actual.firstScreenReady>) => {
      if (firstScreenError) return Promise.reject(firstScreenError)
      if (firstScreenSkipped) return Promise.resolve()
      return actual.firstScreenReady(...args)
    },
  }
})

vi.mock('@/composables/useBackgroundStabilizer', () => ({
  useBackgroundStabilizer: vi.fn(),
}))
vi.mock('@/composables/useViewportGeometry', () => ({
  useViewportGeometry: vi.fn(),
}))
vi.mock('@/composables/useKeyboardDismiss', () => ({
  useKeyboardDismiss: vi.fn(),
}))
vi.mock('@/composables/useRoleFreshness', () => ({
  startRoleFreshnessPoll: vi.fn(),
}))

// OnboardingView is heavy (carousel, timezone step, profile write) and has
// its own test file; the gate only cares that it emits `done`.
vi.mock('@/views/auth/OnboardingView.vue', () => ({
  default: {
    name: 'OnboardingViewStub',
    emits: ['done'],
    template:
      '<button type="button" class="onboarding-stub" @click="$emit(\'done\')">done</button>',
  },
}))

// guards.test.ts-style minimal fixture: the gate reads only isAuthenticated
// (token + user present) and user.onboarding_completed.
function setAuthUser(overrides: Partial<UserResponse> = {}): void {
  const store = useAuthStore()
  store.token = 'tok'
  store.user = {
    id: 'user_1',
    role: 'user',
    first_name: 'Test',
    last_name: null,
    onboarding_completed: true,
    ...overrides,
  } as UserResponse
}

const RouteStub = { template: '<div class="route-stub" />' }
const InviteStub = { template: '<div class="invite-stub" />' }
const SchoolStub = { template: '<div class="school-stub" />' }

function buildRouter(path: string): Router {
  const history = createMemoryHistory()
  history.replace(path)
  return createRouter({
    history,
    routes: [
      { path: '/', name: 'root', component: RouteStub },
      { path: '/user/dashboard', name: 'user-dashboard', component: RouteStub },
      { path: '/schools/join/:token', name: 'school-join', component: InviteStub },
      { path: '/user/schools/:id', name: 'user-school', component: SchoolStub },
      { path: '/auth-error', name: 'auth-error', component: RouteStub },
    ],
  })
}

let pinia: ReturnType<typeof createPinia>
let wrapper: VueWrapper | null = null

let router: Router

async function mountGate(path = '/'): Promise<VueWrapper> {
  router = buildRouter(path)
  wrapper = mount(App, { global: { plugins: [pinia, router] } })
  await router.isReady()
  return wrapper
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  ready.value = false
  loggingOut.value = false
  restoreUnreachable.value = false
  botAccessHint.value = false
  platformName = 'standalone'
  telegramLaunch = false
  initAuth.mockReset()
  schoolInviteStartParam = false
  firstScreenError = null
  firstScreenSkipped = false
  firstScreenFailed.value = false
  firstScreenStalled.value = false
  unreachableNavigations.value = 0
  reloadFresh.mockClear()
  // Default: a clean auth init -- the promise resolves AFTER flipping
  // readiness, mirroring initAuth()'s own ordering.
  initAuth.mockImplementation(async () => {
    ready.value = true
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  loginDestination.value = null
  loginNotice.value = null
  applyInstanceConfig(null)
})

describe('App entry gate (FE-39)', () => {
  it('keeps the splash up while auth has not resolved -- no empty or premature frame', async () => {
    initAuth.mockImplementation(() => new Promise<void>(() => {}))
    setAuthUser()
    const w = await mountGate()

    expect(w.find('.loading').exists()).toBe(true)
    expect(w.find('.welcome').exists()).toBe(false)
    expect(w.find('.route-stub').exists()).toBe(false)
  })

  it('returning user (onboarding_completed) skips Welcome: splash -> app', async () => {
    setAuthUser({ onboarding_completed: true })
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.loading').exists()).toBe(false)
    expect(w.find('.welcome').exists()).toBe(false)
    expect(w.find('.route-stub').exists()).toBe(true)
  })

  it('new user (onboarding_completed=false) still lands on Welcome', async () => {
    setAuthUser({ onboarding_completed: false })
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.welcome').exists()).toBe(true)
    expect(w.find('.route-stub').exists()).toBe(false)
  })

  it('FE-81: a new user behind a school invite skips Welcome -- the invitation route renders', async () => {
    setAuthUser({ onboarding_completed: false })
    schoolInviteStartParam = true
    const w = await mountGate('/schools/join/tok')
    await flushPromises()

    // The gate opens the app around the deeplink: the join view (here, the
    // stub route) paints FIRST, and its own flow runs onboarding after join.
    expect(w.find('.welcome').exists()).toBe(false)
    expect(w.find('.invite-stub').exists()).toBe(true)
  })

  // FE-195: the invitation is let in ahead of the onboarding, the app is not.
  describe('a new user leaving a school invitation', () => {
    it.each([
      ['the main screen (declined, a dead link)', '/user/dashboard', '.route-stub'],
      ['the school joined before', '/user/schools/s1', '.school-stub'],
    ])('to %s: the onboarding first, that screen after it', async (_name, to, screen) => {
      setAuthUser({ onboarding_completed: false })
      schoolInviteStartParam = true
      const w = await mountGate('/schools/join/tok')
      await flushPromises()
      expect(w.find('.invite-stub').exists()).toBe(true)

      await router.replace(to)
      await flushPromises()
      expect(w.find('.onboarding-stub').exists()).toBe(true)
      expect(w.find(screen).exists()).toBe(false)

      setAuthUser({ onboarding_completed: true })
      await w.find('.onboarding-stub').trigger('click')
      await flushPromises()
      expect(w.find('.onboarding-stub').exists()).toBe(false)
      expect(w.find(screen).exists()).toBe(true)
      expect(router.currentRoute.value.path).toBe(to)
    })

    it('after the onboarding over the invitation itself, the school opens at once', async () => {
      setAuthUser({ onboarding_completed: false })
      schoolInviteStartParam = true
      const w = await mountGate('/schools/join/tok')
      await flushPromises()

      setAuthUser({ onboarding_completed: true })
      await router.replace('/user/schools/s1')
      await flushPromises()
      expect(w.find('.onboarding-stub').exists()).toBe(false)
      expect(w.find('.school-stub').exists()).toBe(true)
    })

    it('a start that did not reach the invitation keeps its "try again"', async () => {
      setAuthUser({ onboarding_completed: false })
      schoolInviteStartParam = true
      const w = await mountGate('/auth-error')
      await flushPromises()
      expect(w.find('.route-stub').exists()).toBe(true)
      expect(w.find('.onboarding-stub').exists()).toBe(false)
    })

    it('the way to the invitation is not taken for a way out of it', async () => {
      setAuthUser({ onboarding_completed: false })
      schoolInviteStartParam = true
      let arrive!: () => void
      router = buildRouter('/schools/join/tok')
      router.beforeEach(() => new Promise<void>((resolve) => (arrive = resolve)))
      firstScreenSkipped = true
      wrapper = mount(App, { global: { plugins: [pinia, router] } })
      await flushPromises()
      expect(wrapper.find('.onboarding-stub').exists()).toBe(false)

      arrive()
      await flushPromises()
      expect(wrapper.find('.invite-stub').exists()).toBe(true)
    })
  })

  it('an account whose flag is reset in the middle of a session keeps its screen', async () => {
    setAuthUser({ onboarding_completed: true })
    const w = await mountGate()
    await flushPromises()
    setAuthUser({ onboarding_completed: false })
    await flushPromises()
    expect(w.find('.route-stub').exists()).toBe(true)
  })

  it('new user path still works end to end: «Войти» -> onboarding -> done -> app', async () => {
    setAuthUser({ onboarding_completed: false })
    const w = await mountGate()
    await flushPromises()

    const enter = w.findAll('button').find((b) => b.text() === 'Войти')
    if (!enter) throw new Error('the Welcome enter button is missing')
    await enter.trigger('click')
    await flushPromises()

    const carousel = w.find('.onboarding-stub')
    expect(carousel.exists()).toBe(true)
    await carousel.trigger('click') // emits done
    await flushPromises()

    expect(w.find('.route-stub').exists()).toBe(true)
  })

  // Standalone phase 3 replaced "no session -> the standalone stub" (right
  // while no sign-in existed outside Telegram) with a split by platform: the
  // stub stays for Telegram, the browser gets the login screen. FE-293: the
  // login screen while login_email is on (here: no options block, every
  // option on); the web stub otherwise, below.
  it('no session outside Telegram: the login screen -- «Войти через Telegram» -- never the app', async () => {
    const store = useAuthStore()
    store.token = null
    store.user = null
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.login').exists()).toBe(true)
    expect(w.findAll('button').some((b) => b.text() === 'Войти через Telegram')).toBe(true)
    expect(w.find('.stub').exists()).toBe(false)
    expect(w.find('.route-stub').exists()).toBe(false)
  })

  it('no session inside Telegram: the Telegram stub, as before -- never the login screen', async () => {
    platformName = 'telegram'
    const store = useAuthStore()
    store.token = null
    store.user = null
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.stub').exists()).toBe(true)
    expect(w.find('.login').exists()).toBe(false)
    expect(w.find('.route-stub').exists()).toBe(false)
  })

  // FE-474: a Telegram launch without initData (a reply-keyboard button) starts as
  // standalone. The browser sign-in does not work inside a Mini App (BE-382).
  describe('FE-474: Telegram launched the page, but gave no initData', () => {
    beforeEach(() => {
      telegramLaunch = true
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it.each([
      ['login_email on: not the sign-in screen', 'true'],
      ['login_email off: not the web stub', 'false'],
    ])('%s -- the way back to the bot', async (_name, loginEmail) => {
      phoneWindow()
      applyInstanceConfig({ options: { login_email: loginEmail } })
      useAuthStore().token = null
      const w = await mountGate()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('.stub').exists()).toBe(true)
      expect(w.find('.login').exists()).toBe(false)
      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
    })

    it('a session this device already holds still opens the app', async () => {
      setAuthUser({ onboarding_completed: true })
      const w = await mountGate()
      await flushPromises()

      expect(w.find('.route-stub').exists()).toBe(true)
      expect(w.find('.stub').exists()).toBe(false)
    })
  })

  // FE-293: with login_email off, a browser visitor with no session gets the
  // web stub on `/` and on user addresses; the console's sign-in (a
  // destination under /admin) keeps the login screen; Telegram keeps its own
  // stub (the Mini App path, initData).
  // A phone: at a computer a guest gets the sign-in instead (FE-411, webStub.test.ts).
  describe('FE-293: the web stub (login_email off)', () => {
    beforeEach(() => {
      phoneWindow()
      applyInstanceConfig({ options: { login_email: 'false' } })
      useAuthStore().token = null
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('a browser on a user address: the web stub over the whole window, not the login screen', async () => {
      loginDestination.value = '/user/diary'
      const w = await mountGate()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('[data-testid="web-stub"]').exists()).toBe(true)
      expect(w.find('.app-frame--wide').exists()).toBe(true)
      expect(w.find('.login').exists()).toBe(false)
      expect(w.find('.route-stub').exists()).toBe(false)
    })

    // FE-297: the address the visitor opened rides on to the bot. loginDestination
    // (declared in composables/useAuth.ts) is the one source of both the choice
    // of the stub and its link; App.vue hands it to WebStubView.
    it.each([
      ['/open/open_wallet', 'https://t.me/velo_app_bot?startapp=open_wallet'],
      ['/user/diary', 'https://t.me/velo_app_bot'],
    ])('the address %s: the stub leads to %s', async (destination, link) => {
      applyInstanceConfig({
        options: { login_email: 'false' },
        telegramBotUrl: 'https://t.me/velo_app_bot',
      })
      loginDestination.value = destination
      const w = await mountGate()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('[data-testid="web-stub"]').exists()).toBe(true)
      expect(w.findAll('.web-stub a').map((a) => a.attributes('href'))).toEqual([link, link])
    })

    it('the console sign-in (/admin): the login screen, in the phone column', async () => {
      loginDestination.value = '/admin/users'
      const w = await mountGate()
      await flushPromises()

      expect(w.find('.login').exists()).toBe(true)
      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
      expect(w.find('.app-frame--wide').exists()).toBe(false)
    })

    // A return from Telegram this browser holds no mark for: no destination
    // comes back, and the notice must reach the person (review of #274).
    it('a refused return from Telegram: the sign-in screen with its notice, not the stub', async () => {
      loginNotice.value = 'foreign'
      const w = await mountGate()
      await flushPromises()

      expect(w.find('.login').exists()).toBe(true)
      expect(w.find('[role="alert"]').exists()).toBe(true)
      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
    })

    it('inside Telegram: the Telegram stub, never the web stub', async () => {
      platformName = 'telegram'
      const w = await mountGate()
      await flushPromises()

      expect(w.find('.stub').exists()).toBe(true)
      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
      expect(w.find('.app-frame--wide').exists()).toBe(false)
    })

    it.each([
      [
        'a held Telegram (the choice)',
        () => (useAuthStore().heldTelegram = { token: 't', firstName: null, username: null }),
      ],
      ['the "try again" screen', () => (restoreUnreachable.value = true)],
      ['a logout in progress (the splash)', () => (loggingOut.value = true)],
    ])('%s: not the web stub, not the wide frame', async (_name, arrange) => {
      arrange()
      const w = await mountGate()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
      expect(w.find('.app-frame--wide').exists()).toBe(false)
    })

    it('the splash is not the web stub: the frame widens only once auth is in', async () => {
      initAuth.mockImplementation(() => new Promise<void>(() => {}))
      const w = await mountGate()

      expect(w.find('.loading').exists()).toBe(true)
      expect(w.find('.app-frame--wide').exists()).toBe(false)
    })

    it('a signed-in browser: the app, never the web stub', async () => {
      setAuthUser({ onboarding_completed: true })
      const w = await mountGate()
      await flushPromises()

      expect(w.find('.route-stub').exists()).toBe(true)
      expect(w.find('[data-testid="web-stub"]').exists()).toBe(false)
      expect(w.find('.app-frame--wide').exists()).toBe(false)
    })
  })

  // FE-283: a Telegram the instance does not know (the door's 409, login_email
  // on) is a question for the person, in the Mini App and in the browser --
  // neither the stub of a failed Telegram sign-in nor the login screen.
  describe('FE-411: the computer app is for the master and the admin roles', () => {
    beforeEach(() => {
      applyInstanceConfig({ options: { login_email: 'false' } })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it.each([
      { built: true, role: 'user', stub: true },
      { built: true, role: 'master', stub: false },
      { built: false, role: 'user', stub: false },
    ] as const)(
      'signed in as $role, built=$built: the web stub = $stub',
      async ({ built, role, stub }) => {
        vi.stubGlobal('__MASTER_WEB__', built)
        setAuthUser({ role })
        const w = await mountGate()
        await flushPromises()
        await vi.dynamicImportSettled()
        await flushPromises()

        expect(w.find('[data-testid="web-stub"]').exists()).toBe(stub)
        expect(w.find('.route-stub').exists()).toBe(!stub)
        expect(w.find('.app-frame--wide').exists()).toBe(stub)
      },
    )
  })

  describe('FE-427: the way to the bot beside the sign-in at a computer (VITE_MASTER_WEB)', () => {
    const BOT = 'https://t.me/velo_app_bot'

    beforeEach(() => {
      vi.stubEnv('VITE_TELEGRAM_BOT_URL', '')
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    })

    it.each([
      { built: true, bot: BOT, columns: true },
      { built: true, bot: '', columns: false },
      { built: false, bot: BOT, columns: false },
    ])('built=$built, bot "$bot": two columns = $columns', async ({ built, bot, columns }) => {
      vi.stubGlobal('__MASTER_WEB__', built)
      applyInstanceConfig({ telegramBotUrl: bot, options: { login_email: 'true' } })
      const w = await mountGate()
      await flushPromises()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('[data-testid="login"]').exists()).toBe(true)
      expect(w.find('[data-testid="web-sign-in"] [data-testid="login"]').exists()).toBe(columns)
      expect(w.find(`a[href="${BOT}"]`).exists()).toBe(columns)
      expect(w.find('.app-frame--wide').exists()).toBe(columns)
    })
  })

  it.each(['telegram', 'standalone'] as const)(
    'a Telegram the instance does not know (%s): the choice, never the stub or the login screen',
    async (name) => {
      platformName = name
      useAuthStore().heldTelegram = { token: 'tok_pending', firstName: 'Anna', username: null }
      const w = await mountGate()
      await vi.dynamicImportSettled()
      await flushPromises()

      expect(w.find('[data-testid="telegram-pending"]').exists()).toBe(true)
      expect(w.find('.stub').exists()).toBe(false)
      expect(w.find('.login').exists()).toBe(false)
      expect(w.find('.route-stub').exists()).toBe(false)
    },
  )

  it('a held Telegram does not stand between a signed-in person and the app', async () => {
    useAuthStore().heldTelegram = { token: 'tok_pending', firstName: null, username: null }
    setAuthUser({ onboarding_completed: true })
    const w = await mountGate()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(w.find('[data-testid="telegram-pending"]').exists()).toBe(false)
    expect(w.find('.route-stub').exists()).toBe(true)
  })

  it('saved session unreachable: the "try again" screen, not the login screen', async () => {
    initAuth.mockImplementation(async () => {
      restoreUnreachable.value = true
      ready.value = true
    })
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.auth-error').exists()).toBe(true)
    expect(w.find('.login').exists()).toBe(false)
  })

  it('FE-474: the first screen does not come: "try again" over the splash, until it arrives', async () => {
    initAuth.mockImplementation(() => {
      ready.value = true
      return new Promise<void>(() => {})
    })
    setAuthUser()
    const w = await mountGate()
    expect(w.find('.auth-error').exists()).toBe(false)

    firstScreenStalled.value = true
    await flushPromises()
    expect(w.find('.auth-error').exists()).toBe(true)

    firstScreenStalled.value = false
    await flushPromises()
    expect(w.find('.loading').exists()).toBe(true)
  })

  it('FE-362: the first screen did not load: "try again" over the splash, and Retry reloads', async () => {
    // The gate still waiting for a navigation that already failed: no stage yet.
    initAuth.mockImplementation(() => {
      ready.value = true
      return new Promise<void>(() => {})
    })
    setAuthUser()
    const w = await mountGate()
    expect(w.find('.loading').exists()).toBe(true)

    firstScreenFailed.value = true
    await flushPromises()
    const retry = w.find('.auth-error button')
    expect(retry.exists()).toBe(true)
    await retry.trigger('click')
    await flushPromises()

    expect(reloadFresh).toHaveBeenCalledTimes(1)
    expect(retry.attributes('disabled')).toBeDefined()
  })

  it('FE-362: a failed first screen does not stand between a visitor and the sign-in', async () => {
    firstScreenFailed.value = true
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.login').exists()).toBe(true)
    expect(w.find('.auth-error').exists()).toBe(false)
  })

  it('FE-362: a screen that could not be fetched, server silent: the app stays and says so', async () => {
    setAuthUser()
    const w = await mountGate()
    await flushPromises()

    unreachableNavigations.value += 1
    await flushPromises()

    expect(document.body.textContent).toContain(t('common.connProblem'))
    expect(w.find('.route-stub').exists()).toBe(true)
  })

  it('first-screen gate throws: the "try again" screen, not an endless splash', async () => {
    firstScreenError = new Error('route resolution failed')
    setAuthUser({ onboarding_completed: true })
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.loading').exists()).toBe(false)
    expect(w.find('.auth-error').exists()).toBe(true)
    expect(w.find('.route-stub').exists()).toBe(false)
  })

  it('bot access not granted: the hint shows once and «Понятно» closes it', async () => {
    setAuthUser({ onboarding_completed: true })
    botAccessHint.value = true
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.bot-hint').exists()).toBe(true)
    const close = w.findAll('.bot-hint button').find((b) => b.text() === 'Понятно')
    if (!close) throw new Error('the bot hint close button is missing')
    await close.trigger('click')
    await flushPromises()
    expect(w.find('.bot-hint').exists()).toBe(false)
    expect(botAccessHint.value).toBe(false)
  })

  it('bot hint never shows without a session', async () => {
    botAccessHint.value = true
    const w = await mountGate()
    await flushPromises()

    expect(w.find('.bot-hint').exists()).toBe(false)
  })
})

describe('App boot -- no locale warm-up (FE-157 s2)', () => {
  it('a returning ru user: no other locale is loaded or warmed after mount', async () => {
    vi.useFakeTimers()
    try {
      localeLoads.load.mockReset()
      localeLoads.warm.mockReset()
      setAuthUser({ onboarding_completed: true, language: 'ru' })
      await mountGate()
      await vi.advanceTimersByTimeAsync(5000)

      expect(localeLoads.load).not.toHaveBeenCalled()
      expect(localeLoads.warm).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('App sign-out -- the signed-out language (FE-261)', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    clearLocaleHint()
    await setLocale('ru')
    clearLocaleHint()
  })

  it('a user who signs out lands on the browser language the instance offers, with no hint left', async () => {
    vi.stubEnv('VITE_LOCALES', 'ru,en,uk')
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['uk-UA'])
    await mountGate()
    // The user record arrives after the mount, as it does from initAuth().
    setAuthUser({ language: 'en' })
    await vi.waitFor(() => expect(getLocale()).toBe('en'))

    useAuthStore().user = null

    await vi.waitFor(() => expect(getLocale()).toBe('uk'))
    expect(readLocaleHint()).toBeNull()
  })
})

describe('App root -- the native Back button while an overlay is open (FE-233)', () => {
  it('shows Back for an open overlay and takes it down when the overlay closes', async () => {
    backButton.show.mockReset()
    backButton.hide.mockReset()
    setAuthUser({ onboarding_completed: true })
    await mountGate()
    await flushPromises()
    expect(backButton.show).not.toHaveBeenCalled()

    // Any open kit overlay joins the layer stack; a bare layer stands in for one.
    const open = ref(true)
    const layer = mount(
      defineComponent({
        setup() {
          useEscapeLayer(
            () => open.value,
            () => {},
          )
          return () => null
        },
      }),
    )
    await flushPromises()
    expect(backButton.show).toHaveBeenCalledTimes(1)

    open.value = false
    await flushPromises()
    expect(backButton.hide).toHaveBeenCalledTimes(1)
    layer.unmount()
  })
})
