// =============================================================================
// VELO Frontend -- /open/<value>: the e-mail "Open" button opens the screen a
// Mini App button opens (FE-287)
// =============================================================================
//
// ONE list (router/startParams.test.fixture.ts) goes through both doors:
//   - the Mini App: the value as the pending startapp, roleRedirect;
//   - the browser: /open/<value>, openLinkGuard.
// First as the two guards' answers, then through the REAL route table (every
// screen a stub, every guard real) so the route's registration counts too:
// a /open/:value placed after the catch-all, or without its guard, fails here.
// =============================================================================

import { readFileSync } from 'node:fs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router'
import router from '@/router'
import { installAccessGuard, openLinkGuard, roleRedirect } from '@/router/guards'
import { resolveOpenLink } from '@/router/deepLinks'
import { NOT_LINKS, START_PARAM_KINDS, START_PARAM_ROLES } from '@/router/startParams.test.fixture'
import {
  __setReadyForTest,
  loginDestination,
  pendingStartParam,
  resetAuthState,
} from '@/composables/useAuth'
import { RETURN_PATH, safeLoginDestination } from '@/platform/browser-login'
import { applyInstanceConfig } from '@/platform/instance'
import { phoneWindow } from '@/platform/testing'
import { useAuthStore } from '@/stores/auth'
import type { UserResponse } from '@/api/types'

// The master apply / invite landings ask the master profile; no answer is the
// usual one for these roles.
vi.mock('@/composables/queries/master', () => ({
  loadMasterProfile: async () => ({ missing: false, profile: null }),
  cachedMasterProfile: () => ({ missing: false, profile: null }),
}))

// The access guard's freshness tick would ask the server for the user.
vi.mock('@/composables/useRoleFreshness', () => ({ refreshRoleIfStale: async () => {} }))

type Role = (typeof START_PARAM_ROLES)[number]

function signIn(role: Role): void {
  const store = useAuthStore()
  store.token = 'tok'
  store.user = {
    id: 'user_1',
    role,
    first_name: 'Test',
    last_name: null,
    onboarding_completed: true,
  } as UserResponse
}

// The guards ignore the runtime `from`/`next`; a guard that reads `to` gets a
// bare one (as guards.test.ts calls roleRedirect).
type Verdict = { path: string } | { name: string } | string | true
function enter(guard: unknown, value?: string): Promise<Verdict> {
  const to = { name: 'open-link', params: { value } }
  return (guard as (to: unknown) => Promise<Verdict>)(to)
}

const Screen = defineComponent({ render: () => h('div') })

/** The route table of the app, every screen a stub: paths, names, guards and redirects stay real. */
function stubScreens(routes: readonly RouteRecordRaw[]): RouteRecordRaw[] {
  return routes.map((record) => {
    const copy: Record<string, unknown> = { ...record }
    if (copy.component) copy.component = Screen
    if (record.children) copy.children = stubScreens(record.children)
    return copy as unknown as RouteRecordRaw
  })
}

/** A router on the app's real table, no access guard: the records' own guards run. */
function appRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: stubScreens(router.options.routes),
  })
}

/** Where a router stands, as the screen it shows. */
function where(r: ReturnType<typeof appRouter>) {
  const { name, params, query, path } = r.currentRoute.value
  return { name, params, query, path }
}

beforeEach(() => {
  setActivePinia(createPinia())
  resetAuthState()
  __setReadyForTest(true)
  localStorage.clear()
})

describe('the list names every value kind the parser reads', () => {
  // The suite runs from frontend/ (as catalogs.test.ts reads vite.config.ts).
  const source = readFileSync('src/router/deepLinks.ts', 'utf8')
  // `case 'open_wallet':` of the verb switch, and the `^kind__(` of each token pattern.
  const verbs = [...source.matchAll(/case '([a-z_]+)'/g)].map((m) => m[1])
  const prefixes = [...source.matchAll(/\^([a-z_]+)__\(/g)].map((m) => m[1])
  const listed = new Set(START_PARAM_KINDS.map((k) => k.kind))

  it('finds the verbs and the prefixes in the parser source', () => {
    // A scan that finds nothing would pass the check below for nothing.
    expect(verbs).toContain('open_wallet')
    expect(verbs.length).toBeGreaterThan(10)
    expect(prefixes).toEqual(
      expect.arrayContaining([
        'open_practice',
        'meeting',
        'master_onboarding',
        'group_invite',
        'school',
      ]),
    )
  })

  it.each([...new Set([...verbs, ...prefixes])])('%s is in the list', (name) => {
    expect(listed.has(name as string), `add a "${name}" row to START_PARAM_KINDS`).toBe(true)
  })

  it('every row is a value of its own kind', () => {
    for (const { kind, value } of START_PARAM_KINDS) {
      expect(value === kind || value.startsWith(`${kind}__`), value).toBe(true)
    }
  })
})

describe.each(START_PARAM_ROLES)('as %s: both doors, one answer', (role) => {
  beforeEach(() => signIn(role))

  it.each(START_PARAM_KINDS)('$value', async ({ value, lands }) => {
    pendingStartParam.value = value
    const fromTelegram = await enter(roleRedirect)
    const fromBrowser = await enter(openLinkGuard, value)

    const landing = lands[role]
    if (landing === 'home') {
      // No screen of its own: Telegram opens the role's start screen; the
      // browser hands the person to `/`, which does the same.
      expect(fromTelegram).toEqual({ path: `/${role}/dashboard` })
      expect(fromBrowser).toEqual({ path: '/' })
    } else {
      expect(fromTelegram).toEqual(landing)
      expect(fromBrowser).toEqual(landing)
    }
  })

  it.each(START_PARAM_KINDS)('$value, through the real route table', async ({ value }) => {
    const browser = appRouter()
    await browser.push(`/open/${value}`)

    pendingStartParam.value = value
    const telegram = appRouter()
    await telegram.push('/')

    expect(where(browser)).toEqual(where(telegram))
    // Not parked on the link, not lost on the catch-all.
    expect(where(browser).name).not.toBe('open-link')
    expect(where(browser).name).not.toBe('not-found')
  })

  it.each(NOT_LINKS)(
    '%s is no link: "no such link" in the browser, the start screen in Telegram',
    async (value) => {
      expect(await enter(openLinkGuard, value)).toBe(true)
      const browser = appRouter()
      await browser.push(`/open/${value}`)
      expect(where(browser).name).toBe('open-link')

      pendingStartParam.value = value
      expect(await enter(roleRedirect)).toEqual({ path: `/${role}/dashboard` })
    },
  )
})

// FE-428: the "unsubscribe" link of a mailing, followed to the end. At a computer
// there is no user zone (owner 11.12), so an admin's settings are the console's.
describe('the notification settings link, through the access guard', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['an admin at a computer', 'admin', true, true, 'console-notifications'],
    ['an admin on a phone', 'admin', true, false, 'user-notifications'],
    ['an admin, no computer workplace built', 'admin', false, true, 'user-notifications'],
    ['a master at a computer', 'master', true, true, 'master-notifications'],
    // Stays under the web stub (composables/useMastersOnlyStub.ts).
    ['a user at a computer', 'user', true, true, 'user-notifications'],
  ] as const)('%s', async (_who, role, built, computer, screen) => {
    vi.stubGlobal('__MASTER_WEB__', built)
    // A phone: neither a mouse nor a large window.
    vi.stubGlobal('matchMedia', () => ({ matches: computer }))
    signIn(role)
    const browser = appRouter()
    installAccessGuard(browser)

    await browser.push('/open/notification_settings')

    expect(where(browser).name).toBe(screen)
  })
})

describe('an instance option switched off (FE-151): the link opens the app as usual, as in Telegram', () => {
  const valuesOf = (...kinds: string[]) =>
    START_PARAM_KINDS.filter((k) => kinds.includes(k.kind)).map((k) => k.value)

  it.each([
    ['schools', valuesOf('school', 'open_school', 'open_master_offer')],
    ['payments', valuesOf('open_wallet')],
  ] as const)('%s off', async (option, values) => {
    expect(values.length).toBeGreaterThan(0)
    signIn('user')
    applyInstanceConfig({ options: { [option]: 'false' } })
    try {
      for (const value of values) {
        pendingStartParam.value = value
        expect(await enter(roleRedirect), value).toEqual({ path: '/user/dashboard' })
        expect(await enter(openLinkGuard, value), value).toEqual({ path: '/' })
      }
    } finally {
      applyInstanceConfig(null)
    }
  })
})

describe('the form of the value (Telegram: [A-Za-z0-9_-], at most 64 characters)', () => {
  const kind = 'group_invite__'

  it('64 characters open the link, 65 do not', () => {
    expect(resolveOpenLink(kind + 'c'.repeat(64 - kind.length), 'user')).toEqual({
      name: 'group-join',
      params: { token: 'c'.repeat(64 - kind.length) },
    })
    expect(resolveOpenLink(kind + 'c'.repeat(65 - kind.length), 'user')).toBeNull()
  })

  it.each(['', 'open support', 'open_support/', 'open_support%20', 'открыть'])(
    '%j is no link',
    (value) => {
      expect(resolveOpenLink(value, 'user')).toBeNull()
    },
  )
})

describe('signed out: the link waits for the sign-in', () => {
  it('the guard lets the navigation stay, and takes nothing from the sign-in', async () => {
    loginDestination.value = '/open/open_support'
    pendingStartParam.value = null

    expect(await enter(openLinkGuard, 'open_support')).toBe(true)
    expect(loginDestination.value).toBe('/open/open_support')
  })

  it.each(START_PARAM_KINDS)('$value: the sign-in destination keeps it', ({ value }) => {
    expect(safeLoginDestination(`/open/${value}`)).toBe(`/open/${value}`)
  })

  it('the address stays on the link under the sign-in screen', async () => {
    const r = appRouter()
    await r.push('/open/open_support')
    expect(where(r).name).toBe('open-link')
  })

  it('after the Telegram sign-in the return page lands on the screen of the link', async () => {
    // The sign-in ends on a fresh page load: the destination comes back from
    // the mark, and the first navigation goes from RETURN_PATH to `/`.
    signIn('master')
    loginDestination.value = '/open/open_support'
    const r = appRouter()
    await r.push(RETURN_PATH)
    expect(where(r).name).toBe('master-support')
    expect(loginDestination.value).toBeNull()
  })
})

describe('auth that never came', () => {
  it('a timed-out start with no role goes to the error screen', async () => {
    vi.useFakeTimers()
    __setReadyForTest(false)
    try {
      const verdict = enter(openLinkGuard, 'open_support')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await verdict).toEqual({ path: '/auth-error' })
    } finally {
      vi.useRealTimers()
    }
  })
})

// FE-425 (owner 12.12): at a computer a master and an admin have no user zone,
// but a link opens its screen all the same. happy-dom is a computer.
describe('at a computer: the link opens its screen, not the dashboard', () => {
  /** Follow /open/<value> through the app's table and its access guard. */
  async function follow(role: Role, value: string) {
    signIn(role)
    const r = appRouter()
    installAccessGuard(r)
    await r.push(`/open/${value}`)
    return r
  }

  const linkOf = (kind: string): string =>
    START_PARAM_KINDS.find((row) => row.kind === kind)?.value ?? kind

  afterEach(() => vi.unstubAllGlobals())

  // Until FE-425 every row here ended on the dashboard of the role.
  it.each([
    ['master', 'meeting', 'practice-live'],
    ['master', 'open_feedback', 'user-feedback'],
    ['master', 'confirm_waitlist', 'waitlist-confirm'],
    ['admin', 'open_practice', 'practice-detail'],
    ['admin', 'meeting', 'practice-live'],
    ['admin', 'open_feedback', 'user-feedback'],
    ['admin', 'confirm_waitlist', 'waitlist-confirm'],
    ['admin', 'open_wallet', 'user-topup'],
    ['admin', 'open_school', 'user-school'],
    ['admin', 'open_support', 'user-support'],
    ['admin', 'open_thread', 'user-chat'],
    ['admin', 'open_support_rating', 'user-chat'],
  ] as const)('%s, %s: the screen %s, alone', async (role, kind, screen) => {
    const r = await follow(role, linkOf(kind))

    expect(r.currentRoute.value.name).toBe(screen)
    expect(r.currentRoute.value.meta.alone).toBe(true)
  })

  // A kind added later must not end on the dashboard either.
  it('every link opens for them what it opens on a phone', async () => {
    const differ: string[] = []
    for (const role of ['master', 'admin'] as const) {
      for (const { kind, value } of START_PARAM_KINDS) {
        // FE-428: an admin's notification settings are a console screen.
        if (role === 'admin' && kind === 'notification_settings') continue
        const computer = (await follow(role, value)).currentRoute.value.name
        phoneWindow()
        const phone = (await follow(role, value)).currentRoute.value.name
        vi.unstubAllGlobals()
        // A known value with no screen opens the role's start screen on both.
        if (computer !== phone && phone !== 'user-dashboard') {
          differ.push(`${role} ${value}: ${String(computer)} instead of ${String(phone)}`)
        }
      }
    }
    expect(differ).toEqual([])
  })

  it.each(['user-booking-confirmed', 'user-checkin', 'user-reflection'])(
    'the next step of those screens, %s, opens too',
    async (name) => {
      const r = await follow('admin', linkOf('open_practice'))

      await r.push({ name, params: { practiceId: 'p1' } })

      expect(r.currentRoute.value.name).toBe(name)
    },
  )

  it('any other user screen still leads home', async () => {
    const r = await follow('admin', linkOf('open_practice'))

    await r.push({ name: 'user-calendar' })

    expect(r.currentRoute.value.path).toBe('/admin/dashboard')
  })

  it.each([
    ['an ordinary user at a computer', 'user', () => {}],
    ['a master on a phone', 'master', phoneWindow],
  ] as const)('%s opens the screen as before, not alone', async (_who, role, arrange) => {
    arrange()

    const r = await follow(role, linkOf('confirm_waitlist'))

    expect(r.currentRoute.value.name).toBe('waitlist-confirm')
    expect(r.currentRoute.value.meta.alone).toBeUndefined()
  })
})
