// @vitest-environment happy-dom
// =============================================================================
// VELO Frontend -- MasterWebSidebar (FE-429)
// =============================================================================
//
// The computer workplace's menu. Under test:
//   1. «Notifications» carries a dot (no number) while something is unread, read from the
//      one badge entry the user zone's bell reads (composables/queries/notifications.ts); the
//      dot is named for a screen reader, goes away with the badge, and is not shown on the
//      inbox itself.
//   2. A move to another screen asks the badge again, once the last answer is stale; leaving
//      the inbox asks at once.
//   3. Every section of the menu is a screen whose header has no «Back» at the workplace
//      (views/shells/masterWebMenu.ts): a section added here and forgotten there fails.
// Real Pinia, Colada and router; the API and the menu's other seams are mocked.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import { applyUnread, UNREAD_STALE_MS } from '@/composables/queries/notifications'
import * as notificationsApi from '@/api/notifications'
import MasterWebSidebar from '@/components/masterWeb/MasterWebSidebar.vue'
import { isMasterWebMenuPath } from '@/views/shells/masterWebMenu'

vi.mock('@/api/notifications')
vi.mock('@/composables/queries/master', () => ({
  useMasterProfile: () => ({ profile: ref(null) }),
}))
vi.mock('@/composables/useMasterSchoolsEntry', () => ({
  useMasterSchoolsEntry: () => ref(true),
}))
vi.mock('@/composables/useStaffMenu', () => ({
  useStaffMenu: () => ({
    actions: ref([]),
    onAction: vi.fn(),
    asked: ref(false),
    leaving: ref(false),
    signOut: vi.fn(),
  }),
}))
// Payments on: the money section is in the menu, so every section is under test.
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => true,
}))

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

function feed(unread: number): notificationsApi.NotificationList {
  return { items: [], next_cursor: null, unread }
}

async function flush(): Promise<void> {
  // The badge's query module is loaded on demand (useMasterUnreadDot.ts).
  await vi.dynamicImportSettled()
  for (let i = 0; i < 8; i++) await nextTick()
  await Promise.resolve()
}

async function mount(): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
  })
  await router.push('/master/dashboard')
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(MasterWebSidebar)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  app.mount(host)
  await flush()
}

const dot = (): Element | null | undefined =>
  host?.querySelector('[data-testid="master-web-nav-dot"]')

beforeEach(() => {
  vi.mocked(notificationsApi.listNotifications).mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('MasterWebSidebar unread dot', () => {
  it('something unread: a named dot on «Notifications», and on no other section', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(2))
    await mount()

    const inbox = host?.querySelector('[data-testid="master-web-nav-inbox"]')
    expect(inbox?.querySelector('[data-testid="master-web-nav-dot"]')).not.toBeNull()
    expect(dot()?.getAttribute('aria-label')).toBe('Есть непрочитанные')
    expect(host?.querySelectorAll('[data-testid="master-web-nav-dot"]')).toHaveLength(1)
    // A dot, not a counter: no number.
    expect(host?.querySelector('[data-testid="master-web-nav-count"]')).toBeNull()
  })

  it('nothing unread: no dot', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(0))
    await mount()

    expect(dot()).toBeNull()
  })

  it('follows the badge entry', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(0))
    await mount()
    expect(dot()).toBeNull()

    applyUnread(useQueryCache(), 3)
    await flush()
    expect(dot()).not.toBeNull()

    applyUnread(useQueryCache(), 0)
    await flush()
    expect(dot()).toBeNull()
  })

  it('on the inbox itself there is no dot, even with something unread', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(2))
    await mount()
    expect(dot()).not.toBeNull()

    await router.push('/master/notifications')
    await flush()
    expect(dot()).toBeNull()
  })

  it('leaving the inbox asks at once, within the stale window', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(2))
    await mount()
    await router.push('/master/notifications')
    await flush()
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

    // The inbox cleared it; the answer is seconds old, yet the move out asks again.
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(0))
    await router.push('/master/practices')
    await flush()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    expect(dot()).toBeNull()
  })

  // The dot is a courtesy: a badge that cannot be read takes nothing from the menu.
  it('a failed first read leaves the menu as it is; a failed one on leaving the inbox too', async () => {
    vi.mocked(notificationsApi.listNotifications).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(dot()).toBeNull()
    expect(host?.querySelector('[data-testid="master-web-nav-inbox"]')).not.toBeNull()

    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(1))
    await router.push('/master/notifications')
    await router.push('/master/practices')
    await flush()
    expect(dot()).not.toBeNull()

    // Leaving the inbox asks at once (not through the stale window): that read fails too.
    await router.push('/master/notifications')
    vi.mocked(notificationsApi.listNotifications).mockRejectedValue(new Error('down again'))
    await router.push('/master/practices')
    await flush()
    expect(dot()).not.toBeNull()
  })

  it('a move to another screen asks again once the answer is stale, not before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(0))
    await mount()
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

    await router.push('/master/practices')
    await flush()
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + UNREAD_STALE_MS + 1_000)
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(1))
    await router.push('/master/groups')
    await flush()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    expect(dot()).not.toBeNull()
  })
})

describe('MasterWebSidebar sections', () => {
  it('every section of the menu is one whose header has no «Back» at the workplace', async () => {
    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(feed(0))
    await mount()

    const paths = Array.from(
      host?.querySelectorAll<HTMLAnchorElement>('a[data-testid^="master-web-nav-"]') ?? [],
    ).map((a) => new URL(a.href, 'http://x').pathname)

    // Eight main sections (with «Schools»), two money ones, support: all eleven are seen.
    expect(paths).toHaveLength(11)
    expect(paths.filter((path) => !isMasterWebMenuPath(path))).toEqual([])
  })
})
