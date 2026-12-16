// =============================================================================
// VELO Frontend -- useMastersOnlyStub tests (FE-411)
// =============================================================================
//
// Who gets the web stub instead of the app on a computer (anyone not in the
// master or the admin role), and where it never reaches: a phone, Telegram, a
// build without the switch, the invitation and application screens, the
// console, and -- for an account with neither role -- an instance with
// login_email.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App, type Ref } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { useMastersOnlyStub } from '@/composables/useMastersOnlyStub'
import { useAuthStore } from '@/stores/auth'
import type { UserResponse } from '@/api/types'

const env = vi.hoisted(() => ({
  name: 'standalone' as 'standalone' | 'telegram',
  large: true,
  mouse: true,
  loginEmail: false,
}))
vi.mock('@/platform', () => ({
  platform: {
    get name() {
      return env.name
    },
    readSessionToken: () => null,
    writeSessionToken: () => {},
  },
}))
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref: vueRef } = await import('vue')
  return { useMediaQuery: () => vueRef(env.large) }
})
vi.mock('@/utils/masterWeb', () => ({ isMouseBrowser: () => env.mouse }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => env.loginEmail,
}))

const Screen = { template: '<div />' }
const NAMES = [
  'user-dashboard',
  'master-dashboard',
  'master-invite',
  'master-apply',
  'master-pending',
  'school-join',
  'school-master-offer',
  'group-join',
  'student-join',
  'personal-link',
]

type Account = {
  role: 'user' | 'master' | 'admin'
  application?: 'pending' | 'verified' | 'rejected'
  allowed?: ('user' | 'master' | 'admin')[]
}

let app: App | null = null
let router: Router

async function stubbed(account: Account, route = 'user-dashboard'): Promise<boolean> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...NAMES.map((name) => ({ path: `/${name}`, name, component: Screen })),
      { path: '/admin', name: 'console-dashboard', meta: { web: true }, component: Screen },
    ],
  })
  await router.push({ name: route })
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = {
    id: 'u1',
    role: account.role,
    first_name: 'Test',
    master_application: account.application ? { status: account.application } : null,
    role_switch: account.allowed ? { allowed_roles: account.allowed } : null,
  } as UserResponse

  const held: { stub?: Readonly<Ref<boolean>> } = {}
  app = createApp({
    setup() {
      held.stub = useMastersOnlyStub()
      return () => null
    },
  })
  app.use(pinia).use(router)
  app.mount(document.createElement('div'))
  if (!held.stub) throw new Error('the composable was not set up')
  return held.stub.value
}

beforeEach(() => {
  vi.stubGlobal('__MASTER_WEB__', true)
  Object.assign(env, { name: 'standalone', large: true, mouse: true, loginEmail: false })
})

afterEach(() => {
  app?.unmount()
  app = null
  vi.unstubAllGlobals()
})

describe('who gets the app on a computer', () => {
  it.each<[string, Account, boolean]>([
    ['a student', { role: 'user' }, true],
    ['an applicant under review', { role: 'user', application: 'pending' }, true],
    ['a refused applicant', { role: 'user', application: 'rejected' }, true],
    // The user role has no app at a computer, whatever else the account has.
    [
      'a verified master in the user role',
      { role: 'user', application: 'verified', allowed: ['user', 'master'] },
      true,
    ],
    ['an admin in the user role', { role: 'user', allowed: ['user', 'master', 'admin'] }, true],
    ['a master', { role: 'master' }, false],
    ['an admin', { role: 'admin', allowed: ['user', 'master', 'admin'] }, false],
  ])('%s: stub = %#', async (_who, account, expected) => {
    expect(await stubbed(account)).toBe(expected)
  })
})

describe('where the stub never reaches', () => {
  it.each([
    'master-invite',
    'master-apply',
    'master-pending',
    'school-join',
    'school-master-offer',
    'group-join',
    'student-join',
  ])('a student opens %s', async (route) => {
    expect(await stubbed({ role: 'user' }, route)).toBe(false)
  })

  // FE-446: the link is spent by opening it and leads to a user screen the
  // person has no way into here, so it must stay unopened for the phone.
  it('a student does not open a one-time link at a computer', async () => {
    expect(await stubbed({ role: 'user' }, 'personal-link')).toBe(true)
  })

  it('the console keeps an admin without a master profile', async () => {
    expect(await stubbed({ role: 'admin' }, 'console-dashboard')).toBe(false)
  })

  it.each([
    { why: 'a build without the switch', built: false, change: {} },
    { why: 'Telegram', built: true, change: { name: 'telegram' } },
    {
      why: 'a phone: a small window and no mouse',
      built: true,
      change: { large: false, mouse: false },
    },
    {
      why: 'login_email: e-mail accounts have no other way in',
      built: true,
      change: { loginEmail: true },
    },
  ])('$why: a student gets the app', async ({ built, change }) => {
    vi.stubGlobal('__MASTER_WEB__', built)
    Object.assign(env, change)

    expect(await stubbed({ role: 'user' })).toBe(false)
  })

  it.each<['master' | 'admin']>([['master'], ['admin']])(
    'login_email does not open the user app to an account with the %s role',
    async (role) => {
      env.loginEmail = true

      expect(await stubbed({ role: 'user', allowed: ['user', role] })).toBe(true)
    },
  )

  it.each([
    { size: 'a narrowed window with a mouse', large: false, mouse: true },
    { size: 'a large tablet without a mouse', large: true, mouse: false },
  ])('$size is still a computer', async ({ large, mouse }) => {
    Object.assign(env, { large, mouse })

    expect(await stubbed({ role: 'user' })).toBe(true)
  })
})
