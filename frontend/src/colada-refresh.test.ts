/**
 * A component that reads a Pinia Colada query needs a test of the background
 * refetch: one named after it or importing it, not mocking it, that returns to
 * the app (`visibilitychange` on the document, `focus` on the window) or asks
 * the cache itself (`invalidateQueries`).
 * LEGACY predates this guard: drop a name once its test exists, never add one.
 * Not seen: a query read through a composable outside `composables/queries`,
 * a second query of a tested component, and what the found test asserts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { describe, expect, it } from 'vitest'

const LEGACY = `
  CalendarFilterModal CalendarView CatalogServiceKinds CatalogTopics CheckinView CompanyEmployees
  CompanyInvoicesCard CompanyLimitCard CompanyMoney ConsoleFinanceView ConsoleSidebar
  CreatePracticeView DemoRoleBanner DiaryFeedView EditPracticeView EntryView FeedbackView
  InvoiceCard JournalPanel MasterApplyView MasterCard MasterDashboardView MasterFinanceView
  MasterGroupDetailView MasterMonthTiles MasterNewPromocodeView MasterPendingView
  MasterPracticesView MasterProfileForm MasterProfileView MasterRightsCard MasterSchoolsView
  MasterTopicsCard MasterWebSidebar MemberAddModal MethodRequestsPanel MethodTaxonomyPicker
  MyBookingsView OnboardingView PackageMasterLabel PackageMasterName PhoneCatalogView
  PhoneMasterView PhoneMastersView PracticeAdminEditForm PracticeForMasterForm PracticeLiveView
  PromoCreateModal ReportsPanel RolesPanel SchoolStudentProfileView SchoolsView SupportMonthExtras
  SupportStatsPanel TeamPanel TicketsPanel TodayCard UserProfileView UserShell
`.split(/\s+/)

// Vitest runs from frontend/; import.meta.url is not a file:// URL here.
const SRC = join(process.cwd(), 'src')
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.(ts|vue)$/.test(path))
  .map((path) => ({ path, name: basename(path), code: readFileSync(join(SRC, path), 'utf8') }))
const REFETCH =
  /document\.dispatchEvent\(new Event\('visibilitychange'\)\)|window\.dispatchEvent\(new Event\('focus'\)\)|\.invalidateQueries\(/
const tests = sources
  .filter(({ name, code }) => name.endsWith('.test.ts') && REFETCH.test(code))
  .map(({ name, code }) => ({ name, code: code.replace(/vi\.mock\(\s*'[^']+'/g, '') }))

const calls = (names: string[]) => new RegExp(`\\b(${names.join('|')})(<[^()]*>)?\\(`)

/** Names that read a query: Colada's own, then whatever in `composables/queries` calls one. */
function findReaders(): string[] {
  const blocks = sources
    .filter(({ path }) => path.startsWith(join('composables', 'queries')))
    .filter(({ path }) => !path.endsWith('.test.ts'))
    .flatMap(({ code }) => code.split(/^(?=(?:export )?(?:function|const) )/m))
    .map((code) => ({ code, name: /^(?:export )?(?:function|const) (\w+)/.exec(code)?.[1] ?? '' }))
    .map(({ code, name }) => ({ name, body: code.slice(code.indexOf(name) + name.length) }))
    .filter(({ name }) => name.startsWith('use'))
  const readers = ['useQuery', 'useInfiniteQuery']
  for (let found = true; found;) {
    const next = blocks.filter((b) => !readers.includes(b.name) && calls(readers).test(b.body))
    readers.push(...next.map(({ name }) => name))
    found = next.length > 0
  }
  return readers
}
const readers = findReaders()

describe('Pinia Colada screens', () => {
  it('have a background refetch test', () => {
    // A wrapper, and a wrapper of a wrapper.
    expect(readers).toEqual(expect.arrayContaining(['useMyBookings', 'useAllowedDiscount']))
    const untested = sources
      .filter(({ name, code }) => name.endsWith('.vue') && calls(readers).test(code))
      .map(({ name }) => name.replace('.vue', ''))
      .filter((name) => !LEGACY.includes(name))
      .filter(
        (name) =>
          !tests.some((t) => t.name.startsWith(`${name}.`) || t.code.includes(`/${name}.vue`)),
      )
    expect(untested).toEqual([])
  })
})
