/**
 * A component that reads a Pinia Colada query needs a test of the background
 * refetch (focus / `visibilitychange`) in a test named after it or importing it.
 * LEGACY predates this guard: drop a name once its test exists, never add one.
 * Not seen: a query read through a composable outside `composables/queries`
 * whose name does not end in `Query`, and what the found test asserts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { describe, expect, it } from 'vitest'

const LEGACY = `
  CalendarFilterModal CalendarView CatalogServiceKinds CatalogTopics CheckinView CompanyEmployees
  CompanyInvoicesCard CompanyLimitCard CompanyMoney ConsoleCatalogView ConsoleCompaniesView
  ConsoleCompanyDetailView ConsoleFinanceView ConsoleModerationView ConsolePracticeDetailView
  ConsolePracticesView ConsoleShell ConsoleSidebar CreatePracticeView DemoRoleBanner
  EditPracticeView EntryView FeedbackView InvoiceCard JournalPanel MasterApplyView MasterCard
  MasterDashboardView MasterFigureTiles MasterFilterBar MasterFinanceTab MasterFinanceView
  MasterGroupDetailView MasterHistoryTab MasterInvitesPanel MasterMonthTiles MasterPendingView
  MasterPracticesTab MasterPracticesView MasterProfileForm MasterProfileView MasterRateCard
  MasterRightsCard MasterSchoolsView MasterTopicsCard MasterWebSidebar MasterWorkplace
  MemberAddModal MethodRequestsPanel MethodTaxonomyPicker MyBookingsView OnboardingView PhoneAdmin
  PhoneCatalogView PhoneMasterView PhoneMastersView PracticeAdminEditForm PracticeFilterBar
  PracticeForMasterForm PracticeLiveView PracticesCalendar PricesPanel PromosPanel
  ReportReasonFilter ReportsPanel RolesPanel SchoolAnalyticsView SchoolMembersView
  SchoolStudentProfileView SchoolsView SupportMonthExtras SupportStatsPanel TeamPanel TicketsPanel
  TodayCard UserFilterBar UserProfileView UserShell WebStubView WithdrawalsPanel
`.split(/\s+/)

// Vitest runs from frontend/; import.meta.url is not a file:// URL here.
const SRC = join(process.cwd(), 'src')
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(ts|vue)$/.test(path))
  .map((path) => ({ path, name: basename(path), code: readFileSync(join(SRC, path), 'utf8') }))
const tests = sources.filter(
  ({ name, code }) => name.endsWith('.test.ts') && /visibilitychange|['"]focus['"]/.test(code),
)

/** Query composables whose name does not say so: `useMyBookings`, `useMasterProfile`. */
const wrappers = sources
  .filter(
    ({ path }) => path.startsWith(join('composables', 'queries')) && !path.endsWith('.test.ts'),
  )
  .flatMap(({ code }) => code.split(/^export /m))
  .filter((block) => /\buse\w*Query(<.*>)?\(/.test(block))
  .flatMap((block) => /^(?:function|const) (use\w+)/.exec(block)?.[1] ?? [])
const READS_QUERY = new RegExp(`\\b(use\\w*Query|${wrappers.join('|')})\\b`)

describe('Pinia Colada screens', () => {
  it('have a background refetch test', () => {
    expect(wrappers).toContain('useMyBookings')
    const untested = sources
      .filter(({ name, code }) => name.endsWith('.vue') && READS_QUERY.test(code))
      .map(({ name }) => name.replace('.vue', ''))
      .filter((name) => !LEGACY.includes(name))
      .filter(
        (name) =>
          !tests.some((t) => t.name.startsWith(`${name}.`) || t.code.includes(`/${name}.vue`)),
      )
    expect(untested).toEqual([])
  })
})
