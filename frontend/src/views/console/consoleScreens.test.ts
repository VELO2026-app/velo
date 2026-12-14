// The console's route components resolve to the screen itself: the router
// waits for it before it switches, as for any lazy route.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { consoleRoutes } from '@/router/routes/console'
import { loadConsoleScreen } from '@/views/console/consoleScreens'

const Practices = defineComponent({ name: 'PracticesStub', render: () => null })
const Placeholder = defineComponent({ name: 'PlaceholderStub', render: () => null })
const Companies = defineComponent({ name: 'CompaniesStub', render: () => null })
const Company = defineComponent({ name: 'CompanyStub', render: () => null })
vi.mock('@/views/console/people/ConsoleCompaniesView.vue', () => ({ default: Companies }))
vi.mock('@/views/console/people/ConsoleCompanyDetailView.vue', () => ({ default: Company }))
vi.mock('@/views/console/ConsolePracticesView.vue', () => ({ default: Practices }))
const Notifications = defineComponent({ name: 'NotificationsStub', render: () => null })
vi.mock('@/views/console/ConsoleNotificationsView.vue', () => ({ default: Notifications }))
vi.mock('@/views/console/ConsolePlaceholderView.vue', () => ({ default: Placeholder }))
const Settings = defineComponent({ name: 'SettingsStub', render: () => null })
const InstanceSettings = defineComponent({ name: 'InstanceSettingsStub', render: () => null })
const NoAccess = defineComponent({ name: 'NoAccessStub', render: () => null })
vi.mock('@/views/console/ConsoleSettingsView.vue', () => ({ default: Settings }))
vi.mock('@/views/console/ConsoleInstanceSettingsView.vue', () => ({ default: InstanceSettings }))
vi.mock('@/views/console/ConsoleNoAccessView.vue', () => ({ default: NoAccess }))
vi.mock('@/views/shells/ConsoleShell.vue', () => ({
  default: defineComponent({ render: () => null }),
}))

describe('loadConsoleScreen', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads the screen of a route that has one', async () => {
    expect((await loadConsoleScreen('console-practices')).default).toBe(Practices)
  })

  it("loads the admin's own notification settings, which are no module", async () => {
    expect((await loadConsoleScreen('console-notifications')).default).toBe(Notifications)
  })

  it('loads the placeholder for a route that has no screen', async () => {
    expect((await loadConsoleScreen('console-no-access')).default).toBe(Placeholder)
  })

  it("loads the instance's settings in a normal build", async () => {
    expect((await loadConsoleScreen('console-settings')).default).toBe(InstanceSettings)
  })

  it('loads the settings and "no access" screens in a demo build', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    expect((await loadConsoleScreen('console-settings')).default).toBe(Settings)
    expect((await loadConsoleScreen('console-no-access')).default).toBe(NoAccess)
  })
})

describe('console route records', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has the "no access" address only where roles exist', () => {
    const names = (): unknown[] =>
      createRouter({ history: createMemoryHistory(), routes: consoleRoutes() })
        .getRoutes()
        .map((r) => r.name)

    expect(names()).not.toContain('console-no-access')
    vi.stubGlobal('__FINANCE_DEMO__', true)
    expect(names()).toContain('console-no-access')
  })

  it('finish the navigation with the screen itself loaded', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: consoleRoutes() })

    await router.push('/admin/practices')

    expect(router.currentRoute.value.matched.at(-1)?.components?.default).toBe(Practices)
  })
})

describe('the schools module (FE-357)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const records = () => createRouter({ history: createMemoryHistory(), routes: consoleRoutes() })
  const screenOf = async (name: 'console-schools' | 'console-schools-detail') =>
    (await loadConsoleScreen(name)).default

  it.each([false, true])(
    'is schools and companies with a card, under the schools option (demo build: %s)',
    async (demo) => {
      vi.stubGlobal('__FINANCE_DEMO__', demo)

      expect(await screenOf('console-schools')).toBe(Companies)
      expect(await screenOf('console-schools-detail')).toBe(Company)
      const card = records().resolve({ name: 'console-schools-detail', params: { id: 'c1' } })
      expect(card.path).toBe('/admin/schools/c1')
      expect(card.meta.option).toBe('schools')
    },
  )
})
