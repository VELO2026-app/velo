// =============================================================================
// VELO Frontend -- MasterShell Tests (guard-adjacent, NOT the screen ladder)
// =============================================================================
//
// WHY THIS FILE EXISTS, AND ITS SHAPE (probekit-screen-test audit, rank 3:
// a router-outlet shell is tested for what it gates and computes, not for
// the screens it renders): no fetched record, so this tests only what MasterShell computes --
// which tab lights up, fill mode, fog-route membership, and hideTabBar's TWO
// independent inputs (route.meta AND the live keyboard signal).
//
// PATTERN: a fresh REAL vue-router (memory history) per mount, route NAMES
// and `meta.hideTabBar` copied VERBATIM from router/index.ts (checked:
// master-dashboard has no hideTabBar meta; master-chat/-support/-finance/
// -practice-detail/-students all carry `meta: { hideTabBar: true }`) so the
// fixture is faithful to the real app, not just internally consistent.
// @/composables/useKeyboardOpen is mocked wholesale (repo convention: mock at
// the composable boundary the screen imports) with a plain writable ref
// standing in for the readonly one useViewportGeometry.ts normally exports --
// this ALSO sidesteps that module's own eager `import router from '@/router'`
// (loading the whole app router + its guards), which this file has no need
// for and DiaryFeedView.test.ts's banner already flags as a heavy transitive
// import worth avoiding when nothing requires it.
//
// TRAPS ABSENT:
//  - fogTuning's per-route PIXEL tuning (ctaSafeFog/compactBottomFog/formFog,
//    .vue:117-215) is deliberately OUT of this
//    file's scope -- checked that Vitest here never loads component <style>
//    (no `test.css` in vitest.config.ts), so getComputedStyle always reads
//    empty custom properties and every fog-tuning function silently takes its
//    hardcoded JS fallback -- provable, but it is visual polish, not the
//    role/status branching the audit asked this batch of tests to cover.
//    isFogRoute (the boolean gate) IS covered; the pixel math it feeds is not.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, ref, type App, type Ref } from 'vue'
import { createPinia, type Pinia } from 'pinia'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import MasterShell from '@/views/shells/MasterShell.vue'
import { useAuthStore } from '@/stores/auth'

// The schools tab probe (tz-curator.md §1.2) is the one network seam the
// shell touches; both branches drive it through this mock.
const schoolsMock = vi.hoisted(() => ({
  getSchools: vi.fn(),
  getMySchools: vi.fn(),
}))
vi.mock('@/api/schools', () => schoolsMock)

const keyboardOpenRef: Ref<boolean> = ref(false)
vi.mock('@/composables/useKeyboardOpen', () => ({
  useKeyboardOpen: () => ({ keyboardOpen: keyboardOpenRef }),
}))

const StubChild = { template: '<div class="stub-child" />' }
function buildRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/master/dashboard', name: 'master-dashboard', component: StubChild },
      { path: '/master/practices', name: 'master-practices', component: StubChild },
      // §1.2: the master zone's schools TAB HUB -- no hideTabBar meta, the
      // dock stays visible with the fourth tab active (mirrors router/index.ts).
      { path: '/master/schools', name: 'master-schools', component: StubChild },
      // §1.11 (owner 2026-09-22): the participants screen -- a FOG_ROUTES
      // member (mirrors router/index.ts).
      {
        path: '/master/schools/g1/members',
        name: 'master-school-members',
        component: StubChild,
      },
      {
        path: '/master/messages/:id',
        name: 'master-chat',
        meta: { hideTabBar: true },
        component: StubChild,
      },
      {
        path: '/master/support',
        name: 'master-support',
        meta: { hideTabBar: true },
        component: StubChild,
      },
      // [FE-45] the group-create form: fog + form-grade tuning in the SFC.
      {
        path: '/master/groups/new',
        name: 'master-group-create',
        meta: { hideTabBar: true },
        component: StubChild,
      },
      { path: '/master/profile', name: 'master-profile', component: StubChild },
      // Absent from every FOG_ROUTES / hideTabBar list in the SFC -- the
      // default-branch baseline.
      { path: '/master/somewhere-unlisted', name: 'master-unlisted', component: StubChild },
    ],
  })
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function mount(
  routeName: string,
  params: Record<string, string> = {},
  seed?: (pinia: Pinia) => void,
): Promise<HTMLElement> {
  router = buildRouter()
  await router.push({ name: routeName, params })
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterShell).use(createTestI18n())
  // The shell reads the schools hub (useSchoolsHub -- the Schools tab probe, i18n:tabs.schools).
  const pinia = createPinia()
  app.use(pinia)
  // Seed BEFORE mount so onMounted's probe sees the seeded account.
  seed?.(pinia)
  app.use(router)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) await nextTick()
}

function wrapperEl(): HTMLElement {
  const el = host?.querySelector<HTMLElement>('.mobile-layout')
  if (!el) throw new Error('.mobile-layout did not render')
  return el
}

function mainEl(): HTMLElement {
  const el = host?.querySelector<HTMLElement>('.mobile-layout__main')
  if (!el) throw new Error('.mobile-layout__main did not render')
  return el
}

function activeTabLabel(): string | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-tabbar__item') ?? [])
    .find((b) => b.getAttribute('aria-current') === 'page')
    ?.getAttribute('aria-label') as string | undefined
}

beforeEach(() => {
  keyboardOpenRef.value = false
  // FE-88: the hub probes /schools/mine for EVERY account on shell
  // mount; the default fixture has no school memberships.
  schoolsMock.getMySchools.mockResolvedValue({ items: [] })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('MasterShell', () => {
  describe('activeTab', () => {
    it('lights up the tab whose `to` prefixes the current path', async () => {
      await mount('master-practices')
      await flush()

      expect(activeTabLabel()).toBe('Практики')
    })

    it('defaults to the first tab when the path matches none', async () => {
      await mount('master-unlisted')
      await flush()

      expect(activeTabLabel()).toBe('Дашборд')
    })
  })

  describe('the conditional «Школы» tab (tz-curator.md §1.2)', () => {
    function seedMaster(pinia: Pinia): void {
      const auth = useAuthStore(pinia)
      auth.user = {
        id: 'u1',
        role: 'master',
        role_switch: { allowed_roles: ['user', 'master'] },
      } as never
    }

    it('a curator sees five tabs — Школы четвёртым, перед «Я»', async () => {
      schoolsMock.getSchools.mockResolvedValue({
        items: [],
        can_create_schools: true,
      })
      await mount('master-dashboard', {}, seedMaster)
      await flush()
      await flush()

      const labels = Array.from(host?.querySelectorAll('.v-tabbar__item') ?? []).map((b) =>
        b.getAttribute('aria-label'),
      )
      expect(labels).toEqual(['Дашборд', 'Практики', 'Аналитика', 'Школы', 'Я'])
    })

    it('a master without the right and without schools does not see it', async () => {
      schoolsMock.getSchools.mockResolvedValue({
        items: [],
        can_create_schools: false,
      })
      await mount('master-dashboard', {}, seedMaster)
      await flush()
      await flush()

      const labels = Array.from(host?.querySelectorAll('.v-tabbar__item') ?? []).map((b) =>
        b.getAttribute('aria-label'),
      )
      expect(labels).toEqual(['Дашборд', 'Практики', 'Аналитика', 'Я'])
      expect(schoolsMock.getSchools).toHaveBeenCalledTimes(1)
    })

    it("a master of somebody else's school without the right sees the tab (FE-88)", async () => {
      // Membership alone now satisfies the master zone's condition too -- a
      // master teaching in somebody's school is exactly whom the old
      // isCurator probe silently dropped.
      schoolsMock.getMySchools.mockResolvedValue({
        items: [{ id: 'g9', name: 'Чужая школа', relation: 'master' }],
      })
      await mount('master-dashboard', {}, seedMaster)
      await flush()
      await flush()

      const labels = Array.from(host?.querySelectorAll('.v-tabbar__item') ?? []).map((b) =>
        b.getAttribute('aria-label'),
      )
      expect(labels).toEqual(['Дашборд', 'Практики', 'Аналитика', 'Школы', 'Я'])
    })

    it('the hub screen itself keeps the dock visible with Школы active (§1.2 mockup)', async () => {
      // The mockup's normative line: "on /user/schools and
      // /master/schools the fourth tab is active" -- the hub is the tab
      // bar's own screen, so the bar must render there (the FE-20-era
      // hideTabBar meta once hid it entirely).
      schoolsMock.getSchools.mockResolvedValue({
        items: [],
        can_create_schools: true,
      })
      await mount('master-schools', {}, seedMaster)
      await flush()
      await flush()

      expect(host?.querySelector('.v-tabbar')).not.toBeNull()
      expect(activeTabLabel()).toBe('Школы')
    })
  })

  describe('isFillRoute -- master-chat only', () => {
    it('master-chat mounts in fill mode', async () => {
      await mount('master-chat', { id: 't1' })
      await flush()

      expect(wrapperEl().classList.contains('mobile-layout--fill')).toBe(true)
      expect(mainEl().classList.contains('mobile-layout__main--fill')).toBe(true)
    })

    it('every other route stays non-fill', async () => {
      await mount('master-dashboard')
      await flush()

      expect(wrapperEl().classList.contains('mobile-layout--fill')).toBe(false)
      expect(mainEl().classList.contains('mobile-layout__main--fill')).toBe(false)
    })
  })

  describe('isFogRoute', () => {
    it('a FOG_ROUTES member (master-dashboard) gets the fog mask', async () => {
      await mount('master-dashboard')
      await flush()

      expect(mainEl().classList.contains('mobile-layout__main--fog')).toBe(true)
    })

    it('an unlisted route does not', async () => {
      await mount('master-unlisted')
      await flush()

      expect(mainEl().classList.contains('mobile-layout__main--fog')).toBe(false)
    })

    it('master-chat renders with no fog mask (fill mode owns its own fog per the SFC comment)', async () => {
      await mount('master-chat', { id: 't1' })
      await flush()

      expect(mainEl().classList.contains('mobile-layout__main--fog')).toBe(false)
    })

    it('[FE-45] master-group-create gets the fog mask (keyboard-safe header-overlap fix; pixel tuning via FORM_FOG_ROUTES)', async () => {
      await mount('master-group-create')
      await flush()

      expect(mainEl().classList.contains('mobile-layout__main--fog')).toBe(true)
    })

    it('the participants screen (§1.11) is a fog screen like the school page', async () => {
      await mount('master-school-members')
      await flush()

      expect(mainEl().classList.contains('mobile-layout__main--fog')).toBe(true)
    })
  })

  describe('hideTabBar -- two independent inputs', () => {
    it('route.meta.hideTabBar hides the tab bar even with the keyboard closed', async () => {
      await mount('master-support')
      await flush()

      expect(host?.querySelector('.v-tabbar')).toBeNull()
    })

    it('the live keyboard signal ALSO hides it, independent of meta', async () => {
      await mount('master-dashboard') // meta.hideTabBar is NOT set on this route
      await flush()
      expect(host?.querySelector('.v-tabbar')).not.toBeNull()

      keyboardOpenRef.value = true
      await flush()

      expect(host?.querySelector('.v-tabbar')).toBeNull()
    })

    it('the keyboard closing again restores the tab bar', async () => {
      keyboardOpenRef.value = true
      await mount('master-dashboard')
      await flush()
      expect(host?.querySelector('.v-tabbar')).toBeNull()

      keyboardOpenRef.value = false
      await flush()

      expect(host?.querySelector('.v-tabbar')).not.toBeNull()
    })
  })
})

// FE-429: at the computer workplace the menu is the way in and out of its sections, so the
// header of a section has no "back" (masterWorkplace.css hides it under `data-menu-section`);
// a sub-screen keeps it. A phone (no `web`) never gets the mark.
describe('MasterShell menu-section mark (FE-429)', () => {
  async function mountAt(path: string, web: boolean): Promise<void> {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/master/groups', name: 'master-groups', component: { render: () => null } },
        {
          path: '/master/groups/new',
          name: 'master-group-create',
          component: { render: () => null },
        },
      ],
    })
    await router.push(path)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(MasterShell, { web }).use(createTestI18n()).use(createPinia()).use(router)
    app.mount(host)
    await flush()
  }

  const marked = (): boolean =>
    host?.querySelector('.mobile-layout')?.hasAttribute('data-menu-section') === true

  it('a section the menu opens is marked at the workplace', async () => {
    await mountAt('/master/groups', true)

    expect(marked()).toBe(true)
  })

  it('a sub-screen of a section is not marked at the workplace', async () => {
    await mountAt('/master/groups/new', true)

    expect(marked()).toBe(false)
  })

  it('on a phone (no workplace) the same section is not marked', async () => {
    await mountAt('/master/groups', false)

    expect(marked()).toBe(false)
  })
})

// =============================================================================
// NOT COVERED, deliberately
// =============================================================================
// - fogTuning's pixel math -- see the banner.
// - What each master ROUTE renders: out of this shell's own surface.
// =============================================================================
