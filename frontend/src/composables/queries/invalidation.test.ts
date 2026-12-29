// =============================================================================
// VELO Frontend -- the mutation -> invalidated keys map (FE-166 step 1)
// =============================================================================
//
// One test per row of INVALIDATES: the keys the row names go stale, the
// others are left alone. A row that grows or shrinks must change its test
// here -- the map is the one place where "who else shows this data" is
// written down, so it is pinned row by row.
//
// The cache is a real Colada cache; entries are written with setQueryData
// (no loader), so "stale" is `when === 0`.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada, useQueryCache, type EntryKey, type QueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { keys } from '@/composables/queries/keys'
import { adminKeys } from '@/composables/queries/adminKeys'
import {
  INVALIDATES,
  invalidateAfter,
  invalidateKeys,
  type MutationName,
} from '@/composables/queries/invalidation'
import {
  ADMIN_INVALIDATES,
  writeHeldFact,
  writePrice,
  type AdminMutationName,
} from '@/composables/queries/admin'
import type {
  AdminHeldFact,
  AdminHeldFactsPage,
  FinancePricesResponse,
  PricedResponse,
} from '@/api/types'

let app: App | null = null
let queryCache: QueryCache

/** One entry under each domain the map can name. */
const SAMPLE = {
  bookings: [...keys.bookings.root(), 'list'] as EntryKey,
  practices: keys.practices.schoolFeed('g1', 5) as EntryKey,
  schools: keys.schools.detail('g1') as EntryKey,
  schoolLists: keys.schools.mine('all') as EntryKey,
  groupList: keys.groups.list() as EntryKey,
  groupMembers: keys.groups.members('g1', '') as EntryKey,
  sessions: keys.sessions.list() as EntryKey,
  packages: keys.packages.mine() as EntryKey,
  companySessions: keys.companySessions.mine() as EntryKey,
  // The admin zone (FE-181): no user-zone mutation may reach it.
  adminStats: adminKeys.stats() as EntryKey,
  adminSettings: adminKeys.settings() as EntryKey,
  appSettings: keys.settings.app() as EntryKey,
  adminMyAccess: adminKeys.myAccess() as EntryKey,
  adminRoles: adminKeys.roles() as EntryKey,
  adminTeam: adminKeys.team() as EntryKey,
  adminTeamCandidates: adminKeys.teamCandidates('mel') as EntryKey,
  adminAudit: adminKeys.audit({
    from: '2026-11-01',
    to: '2026-12-01',
    limit: 20,
    offset: 0,
  }) as EntryKey,
  adminTaxonomy: adminKeys.taxonomy() as EntryKey,
  adminServiceKinds: adminKeys.serviceKinds() as EntryKey,
  serviceKinds: keys.serviceKinds.active() as EntryKey,
  adminTopics: adminKeys.topics() as EntryKey,
  topics: keys.topics.shown() as EntryKey,
  taxonomy: keys.taxonomy.active() as EntryKey,
  // The web console's promo table: one entry per (tab, page), FE-267.
  adminPromosPage: adminKeys.promosPage('company', 2) as EntryKey,
  adminSchools: adminKeys.schools() as EntryKey,
  adminSchoolCard: adminKeys.consoleSchool('c1') as EntryKey,
  adminFinancePrices: adminKeys.financePrices() as EntryKey,
  adminMasterRate: adminKeys.financeMasterRate('m1') as EntryKey,
  adminMasterInvites: adminKeys.masterInvites(1) as EntryKey,
  adminUsers: adminKeys.users() as EntryKey,
  adminUserPackages: adminKeys.userPackages('u1') as EntryKey,
  adminMasters: adminKeys.masters() as EntryKey,
  adminMaster: adminKeys.master('m1') as EntryKey,
  adminMethodRequests: adminKeys.methodRequests() as EntryKey,
  adminRevokePreview: adminKeys.revokePreview('m1') as EntryKey,
  adminOverview: adminKeys.overview('week', 0) as EntryKey,
  adminMetric: adminKeys.metric('checkin', 'week', 0) as EntryKey,
  adminPractices: adminKeys.practicesPage('all', 1, {}) as EntryKey,
  adminPractice: adminKeys.practice('p1') as EntryKey,
  masterPublic: keys.masters.public('m1') as EntryKey,
  // The admin's own master profile: no admin edit of another master reaches it.
  masterProfile: keys.masters.profile() as EntryKey,
  adminReports: adminKeys.reports('pending') as EntryKey,
  adminReport: adminKeys.report('r1') as EntryKey,
  adminWithdrawals: adminKeys.withdrawals() as EntryKey,
  // The web console's payout table (one entry per status and page), FE-267.
  adminWithdrawalsPage: adminKeys.withdrawalsPage('approved', 3) as EntryKey,
  adminPendingWithdrawals: adminKeys.withdrawalsPending() as EntryKey,
  adminOpenTickets: adminKeys.openTickets() as EntryKey,
  adminSupportTickets: adminKeys.supportTickets({ status: 'open' }) as EntryKey,
  adminSupportTabCounts: adminKeys.supportTabCounts({ categories: ['tech'] }) as EntryKey,
  adminSupportTicket: adminKeys.supportTicket('t1') as EntryKey,
  adminSupportMessages: adminKeys.supportMessages('t1') as EntryKey,
  adminSupportStats: adminKeys.supportStats('2026-11-01', '2026-12-01') as EntryKey,
  adminAdmins: adminKeys.admins() as EntryKey,
  adminFinanceReport: adminKeys.financeReport('2026-11') as EntryKey,
  adminFinanceInvoices: adminKeys.financeInvoices('2026-11', 1) as EntryKey,
  adminFinanceInvoice: adminKeys.financeInvoice('c1', '2026-11', 1) as EntryKey,
  adminFinanceAccruals: adminKeys.financeAccruals('2026-11') as EntryKey,
  adminHeldFacts: adminKeys.heldFactsPage('', false, 1) as EntryKey,
  adminFinanceEventTerms: adminKeys.financeEventTerms('p1') as EntryKey,
  adminCompanyInvoices: adminKeys.financeCompanyInvoices('c1') as EntryKey,
}
type Domain = keyof typeof SAMPLE

/** Expected stale domains per row -- the map, written out by hand. */
const EXPECTED: Record<MutationName, Domain[]> = {
  cancelBooking: ['bookings', 'practices', 'packages', 'companySessions'],
  purchaseBooking: ['bookings', 'practices', 'packages', 'companySessions'],
  confirmWaitlist: ['bookings', 'practices', 'packages', 'companySessions'],
  companyCoverageLost: ['packages', 'companySessions'],
  buyPackage: ['packages'],
  joinBooking: ['bookings'],
  skipCheckin: ['bookings'],
  submitCheckin: ['bookings'],
  submitFeedback: ['bookings'],
  submitReflection: ['bookings'],
  changePractice: ['practices'],
  joinSchool: ['schools', 'schoolLists', 'practices'],
  acceptSchoolMasterOffer: ['schoolLists', 'practices'],
  leaveSchool: ['schoolLists'],
  acceptSchoolTransfer: ['schoolLists'],
  renameGroup: ['groupList'],
  deleteGroup: ['groupList'],
  closeSession: ['sessions'],
  closeOtherSessions: ['sessions'],
  changePassword: ['sessions'],
}

function stale(domain: Domain): boolean {
  return queryCache.get(SAMPLE[domain])?.when === 0
}

beforeEach(() => {
  const Host = defineComponent({
    setup() {
      queryCache = useQueryCache()
      return () => h('div')
    },
  })
  app = createApp(Host).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(document.createElement('div'))
  for (const key of Object.values(SAMPLE)) queryCache.setQueryData(key, { cached: true })
})

afterEach(() => {
  app?.unmount()
  app = null
})

describe('INVALIDATES', () => {
  it('has a test row for every mutation of the map', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(INVALIDATES).sort())
  })

  for (const mutation of Object.keys(EXPECTED) as MutationName[]) {
    it(`${mutation}: makes ${EXPECTED[mutation].join(', ')} stale, nothing else`, async () => {
      await invalidateAfter(queryCache, mutation)

      for (const domain of Object.keys(SAMPLE) as Domain[]) {
        expect(stale(domain), domain).toBe(EXPECTED[mutation].includes(domain))
      }
    })
  }
})

/** The invoices (every period, company and card) and the accruals. */
const SUMS: Domain[] = [
  'adminFinanceInvoices',
  'adminFinanceInvoice',
  'adminCompanyInvoices',
  'adminFinanceAccruals',
]

/** Expected stale domains per admin row (ADMIN_INVALIDATES, ./admin.ts), written out by hand. */
const ADMIN_EXPECTED: Record<AdminMutationName, Domain[]> = {
  changeSettings: ['adminSettings', 'adminPractice', 'appSettings'],
  changeTaxonomy: ['adminTaxonomy', 'taxonomy'],
  changeServiceKinds: ['adminServiceKinds', 'serviceKinds', 'adminFinanceReport'],
  changeTopics: ['adminTopics', 'topics'],
  setPracticeServiceKind: [
    'adminPractice',
    'practices',
    'adminFinanceEventTerms',
    'adminFinanceReport',
    ...SUMS,
  ],
  correctOutcome: ['adminPractice', 'adminFinanceReport', 'adminMasters', 'adminMaster', ...SUMS],
  createPromo: ['adminPromosPage'],
  deactivatePromo: ['adminPromosPage'],
  createMasterPractice: ['adminMasters', 'adminMaster', 'adminPractices'],
  editMasterPractice: [
    'adminPractice',
    'adminPractices',
    'practices',
    'adminFinanceEventTerms',
    'adminFinanceReport',
    ...SUMS,
  ],
  cancelMasterPractice: [
    'adminPractice',
    'adminPractices',
    'practices',
    'bookings',
    'packages',
    'adminUserPackages',
    'adminMasters',
    'adminMaster',
    'adminSchools',
    'adminSchoolCard',
    'adminFinanceEventTerms',
    'adminFinanceReport',
    ...SUMS,
  ],
  deleteMasterPractice: [
    'adminPractice',
    'adminPractices',
    'practices',
    'adminMasters',
    'adminMaster',
  ],
  masterStudentsLink: [],
  inviteMaster: ['adminMasterInvites'],
  revokeInvite: ['adminMasterInvites'],
  refundPackage: ['adminUserPackages'],
  makeMaster: [
    'adminUsers',
    'adminMasters',
    'adminMaster',
    'adminStats',
    'adminSchools',
    'adminSchoolCard',
    'schools',
    'schoolLists',
    'masterPublic',
  ],
  verifyMaster: [
    'adminMasters',
    'adminMaster',
    'adminStats',
    'adminSchools',
    'adminSchoolCard',
    'schools',
    'schoolLists',
    'adminTaxonomy',
    'taxonomy',
    'masterPublic',
  ],
  rejectMaster: ['adminMasters', 'adminMaster', 'adminStats'],
  revokeMaster: [
    'adminMasters',
    'adminMaster',
    'adminUsers',
    'adminSchools',
    'adminSchoolCard',
    'schools',
    'schoolLists',
    'masterPublic',
  ],
  changeMasterDocuments: ['adminMaster', 'masterPublic'],
  editMasterFields: [
    'adminMasters',
    'adminMaster',
    'adminUsers',
    'adminMethodRequests',
    'adminSchools',
    'adminSchoolCard',
    'adminPractices',
    'adminPractice',
    'masterPublic',
  ],
  setSchoolRight: ['adminMasters', 'adminMaster'],
  approveMethodChange: [
    'adminMethodRequests',
    'adminStats',
    'adminMasters',
    'adminMaster',
    'adminTaxonomy',
    'taxonomy',
    'masterPublic',
  ],
  rejectMethodChange: ['adminMethodRequests', 'adminStats'],
  decideReport: ['adminReports', 'adminReport', 'adminStats'],
  decideWithdrawal: [
    'adminWithdrawals',
    'adminWithdrawalsPage',
    'adminPendingWithdrawals',
    'adminMasters',
    'adminMaster',
    'adminRevokePreview',
  ],
  changeTicketStatus: [
    'adminSupportTickets',
    'adminSupportTabCounts',
    'adminSupportStats',
    'adminSupportTicket',
    'adminOpenTickets',
  ],
  changeTicketTaker: ['adminSupportTickets', 'adminSupportTabCounts'],
  replySupport: [],
  retryTranslation: [],
  setInvoiceIssued: ['adminFinanceInvoices', 'adminFinanceInvoice', 'adminCompanyInvoices'],
  setHeldRefunded: ['adminHeldFacts'],
  setPrice: [
    'adminFinancePrices',
    'adminMasterRate',
    'adminSchools',
    'adminSchoolCard',
    'adminFinanceInvoices',
    'adminFinanceInvoice',
    'adminCompanyInvoices',
    'adminFinanceAccruals',
    'adminFinanceReport',
  ],
  setEventTerms: ['adminFinanceEventTerms', 'adminFinanceReport', ...SUMS],
  changeCompany: [
    'adminSchools',
    'adminSchoolCard',
    'adminFinancePrices',
    'adminMasterRate',
    'adminFinanceEventTerms',
    'adminFinanceReport',
    ...SUMS,
  ],
  changeEmployees: ['adminSchools', 'adminSchoolCard', 'adminPractices', 'adminPractice'],
  setEmployeeNote: ['adminSchools', 'adminSchoolCard'],
  setCompanyLimit: ['adminSchools', 'adminSchoolCard'],
  changeCompanyInvite: ['adminSchools', 'adminSchoolCard'],
  setRoleAccess: ['adminRoles', 'adminMyAccess', 'adminAudit'],
  createRole: ['adminRoles', 'adminAudit'],
  renameRole: ['adminRoles', 'adminMyAccess', 'adminAudit'],
  deleteRole: ['adminRoles', 'adminMyAccess', 'adminAudit'],
  setMemberRole: ['adminTeam', 'adminMyAccess', 'adminAudit'],
  changeTeam: ['adminTeam', 'adminTeamCandidates', 'adminAudit'],
  previewRole: ['adminMyAccess'],
}

describe('ADMIN_INVALIDATES', () => {
  for (const mutation of Object.keys(ADMIN_EXPECTED) as AdminMutationName[]) {
    it(`${mutation}: makes ${ADMIN_EXPECTED[mutation].join(', ') || 'nothing'} stale, nothing else`, async () => {
      await invalidateKeys(queryCache, ADMIN_INVALIDATES[mutation])

      for (const domain of Object.keys(SAMPLE) as Domain[]) {
        expect(stale(domain), domain).toBe(ADMIN_EXPECTED[mutation].includes(domain))
      }
    })
  }
})

describe('writePrice', () => {
  const priced: PricedResponse = {
    currency: 'PLN',
    today: '2026-12-14',
    current: {
      amount_cents: 5,
      effective_from: '2026-11-20',
      effective_to: null,
      changed_by_name: 'A',
    },
    history: [],
  }
  const held = {
    companies: [
      { company_id: 'c1', company_name: 'One', current: null },
      { company_id: 'c2', company_name: 'Two', current: null },
    ],
  } as unknown as FinancePricesResponse
  const prices = () => queryCache.getQueryData<FinancePricesResponse>(adminKeys.financePrices())

  it("writes a company's price into its entry and its row on the price screen", () => {
    queryCache.setQueryData(adminKeys.financePrices(), held)

    writePrice(queryCache, { kind: 'company', id: 'c1' }, priced)

    expect(queryCache.getQueryData(adminKeys.financeCompanyPrice('c1'))).toEqual(priced)
    expect(prices()?.companies.map((c) => c.current)).toEqual([priced.current, null])
  })

  it('leaves a price screen nobody has read alone', () => {
    queryCache.setQueryData(adminKeys.financePrices(), undefined)

    writePrice(queryCache, { kind: 'company', id: 'c1' }, priced)

    expect(prices()).toBeUndefined()
  })

  it("writes a master's rate into its entry only", () => {
    queryCache.setQueryData(adminKeys.financePrices(), held)

    writePrice(queryCache, { kind: 'master', id: 'm1' }, priced)

    expect(queryCache.getQueryData(adminKeys.financeMasterRate('m1'))).toEqual(priced)
    expect(prices()).toEqual(held)
  })
})

describe('writeHeldFact', () => {
  const fact = (id: string, refunded: string | null) =>
    ({ id, refunded_at: refunded }) as AdminHeldFact
  const page = (...items: AdminHeldFact[]): AdminHeldFactsPage => ({
    items,
    total: items.length,
    limit: 20,
    offset: 0,
  })
  const held = (key: EntryKey) => queryCache.getQueryData<AdminHeldFactsPage>(key)

  it('writes the answer into every page that holds the fact, and no other', () => {
    const all = adminKeys.heldFactsPage('', false, 1)
    const left = adminKeys.heldFactsPage('overpaid', true, 1)
    const other = adminKeys.heldFactsPage('', false, 2)
    queryCache.setQueryData(all, page(fact('a', null), fact('b', null)))
    queryCache.setQueryData(left, page(fact('a', null)))
    queryCache.setQueryData(other, page(fact('c', null)))
    const untouched = held(other)

    writeHeldFact(queryCache, fact('a', '2026-12-14T10:00:00Z'))

    expect(held(all)?.items.map((f) => f.refunded_at)).toEqual(['2026-12-14T10:00:00Z', null])
    expect(held(left)?.items.map((f) => f.refunded_at)).toEqual(['2026-12-14T10:00:00Z'])
    expect(held(other)).toBe(untouched)
  })
})
