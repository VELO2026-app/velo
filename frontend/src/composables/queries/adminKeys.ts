// =============================================================================
// VELO Frontend -- Pinia Colada query keys of the admin zone (FE-181)
// =============================================================================
//
// The admin half of ./keys.ts, kept apart for one reason: the admin zone
// loads lazily, and ./keys.ts is part of the startup chunk every user pays
// for. Only admin modules import this one. Same rules as ./keys.ts -- every
// admin key is built here, shape [domain, kind, params?], invalidation by
// prefix.
//
// The console's screens (`/admin/*`) answer with their own payloads, shaped for
// oversight, never the user zone's entities -- so they live under one domain
// of their own, and a user-zone mutation never reaches them.
// =============================================================================

import type { AuditQuery } from '@/api/adminAccess'

/** Query-key factory for the admin zone. */
export const adminKeys = {
  /** Prefix of every admin key. */
  root: () => ['admin'] as const,
  /**
   * `GET /admin/stats` plus the count of reports awaiting moderation: the
   * console sidebar's counters, the dashboard's attention queues, the
   * moderation screen's tab counts.
   */
  stats: () => ['admin', 'stats'] as const,
  /** `GET /admin/settings` -- the instance's values the admin changes (api/adminSettings.ts). */
  settings: () => ['admin', 'settings'] as const,
  /** `GET /admin/stats/overview` -- the dashboard's stat cards for one period window. */
  overview: (period: string, offset: number) => ['admin', 'overview', { period, offset }] as const,
  /**
   * One engagement metric (`GET /admin/metrics/{kind}`) for one period window
   * -- any screen showing the same figures for the same window shares the
   * entry.
   */
  metric: (kind: 'checkin' | 'feedback' | 'return', period: string, offset: number) =>
    ['admin', 'metric', { kind, period, offset }] as const,
  /** `GET /admin/practices?scope=&limit=&offset=` -- one page of the platform's practices (the web console). */
  practicesPage: (scope: string, page: number) => ['admin', 'practices', { scope, page }] as const,
  /** The practices still ahead today, every page of them (the dashboard's "Today"). Under the practices prefix. */
  practicesToday: () => ['admin', 'practices', { scope: 'upcoming', today: true }] as const,
  /** One page of the practices that match the filters (api/adminListSearch.ts). Under the practices prefix. */
  practicesSearch: (scope: string, page: number, filters: object) =>
    ['admin', 'practices', { scope, page, filters }] as const,
  /** The total of one scope of the practices table (a one-row request). Under the practices prefix. */
  practicesCount: (scope: string) => ['admin', 'practices', { scope, count: true }] as const,
  /** The masters the practices filter offers. Under the practices prefix. */
  practiceMasters: () => ['admin', 'practices', { masterChoices: true }] as const,
  /** One week of the practices calendar under the filters. Under the practices prefix. */
  practicesWeek: (filters: object) => ['admin', 'practices', { week: filters }] as const,
  /** Prefix of every platform practices list. */
  practicesAll: () => ['admin', 'practices'] as const,
  /** `GET /admin/practices/{id}` -- one practice with its roster. */
  practice: (practiceId: string) => ['admin', 'practice', practiceId] as const,
  /** Prefix of every practice detail (and its attendance). */
  practiceAll: () => ['admin', 'practice'] as const,
  /**
   * The whole record of one practice with its real status
   * (api/adminPracticeActs.ts getAdminPracticeRecord, FE-492). Under the
   * practice's prefix.
   */
  practiceRecord: (practiceId: string) => ['admin', 'practice', practiceId, 'record'] as const,
  /**
   * `GET /admin/practices/{id}/attendance` -- the practice's meeting
   * status and attendance match. Under the practice's prefix.
   */
  practiceAttendance: (practiceId: string) =>
    ['admin', 'practice', practiceId, 'attendance'] as const,
  /** The price of a practice (api/adminPracticeExtras.ts). Under the practice's prefix. */
  practiceExtras: (practiceId: string) => ['admin', 'practice', practiceId, 'extras'] as const,
  /** One page of a practice's reviews (api/adminPracticeExtras.ts). Under the practice's prefix. */
  practiceReviews: (practiceId: string, page: number) =>
    ['admin', 'practice', practiceId, 'reviews', page] as const,
  /** The signed-in admin's role and levels (api/adminAccess.ts; demo builds only). */
  myAccess: () => ['admin', 'access', 'me'] as const,
  /** The admin roles and their levels (api/adminAccess.ts). */
  roles: () => ['admin', 'access', 'roles'] as const,
  /** The admin team (api/adminAccess.ts). */
  team: () => ['admin', 'access', 'team'] as const,
  /** Prefix of every search for a new team member (api/adminAccess.ts). */
  teamCandidatesAll: () => ['admin', 'access', 'candidates'] as const,
  /** The people one search for a new team member finds. */
  teamCandidates: (q: string) => ['admin', 'access', 'candidates', { q }] as const,
  /** One page of the action journal under its filters (api/adminAccess.ts). */
  audit: (query: AuditQuery) => ['admin', 'audit', { ...query }] as const,
  /** Prefix of every journal page. */
  auditAll: () => ['admin', 'audit'] as const,
  /** The dashboard's weekly series (api/adminCharts.ts, BE-255). */
  dashboardCharts: () => ['admin', 'charts', 'dashboard'] as const,
  /** The series of the analytics charts of one window (api/adminCharts.ts, BE-255). */
  analyticsCharts: (period: string, offset: number) =>
    ['admin', 'charts', 'analytics', { period, offset }] as const,
  /** `GET /admin/taxonomy` -- the method catalog with its inactive items (the catalog editor). */
  taxonomy: () => ['admin', 'taxonomy'] as const,
  /** The icon, description and usage of the catalog (api/adminCatalogExtras.ts). Under the catalog's prefix. */
  catalogExtras: () => ['admin', 'taxonomy', 'extras'] as const,
  /** `GET /admin/service-kinds` -- the service-kind catalog with its retired kinds (FE-396). */
  serviceKinds: () => ['admin', 'serviceKinds'] as const,
  /** `GET /admin/topics` -- the list of topics with its hidden ones (FE-382). */
  topics: () => ['admin', 'topics'] as const,
  /** `GET /admin/schools` -- every school of the platform, every page loaded so far. */
  schools: () => ['admin', 'schools'] as const,
  /** Every active school, for the audience of a practice created for a master (FE-451). Under the schools prefix. */
  activeSchools: () => ['admin', 'schools', 'active'] as const,
  /** One filtered page of the console's schools and companies table (api/adminCompanies.ts, FE-357). */
  consoleSchools: (tab: string, search: string, page: number) =>
    ['admin', 'schools', 'console', { tab, search, page }] as const,
  /** The totals behind the tabs of that table. Under the schools prefix. */
  consoleSchoolCounts: () => ['admin', 'schools', 'console', 'counts'] as const,
  /** The card of one school or company. Under the schools prefix. */
  consoleSchool: (id: string) => ['admin', 'schools', 'detail', id] as const,
  /** One filtered page of a company's employees. Under the company's prefix. */
  companyEmployees: (id: string, search: string, status: string, page: number) =>
    ['admin', 'schools', 'detail', id, 'employees', { search, status, page }] as const,
  /** A company's invite link (BE-375). Under the company's prefix. */
  companyInvite: (id: string) => ['admin', 'schools', 'detail', id, 'invite'] as const,
  /** A company's session limit. Under the company's prefix. */
  companyLimit: (id: string) => ['admin', 'schools', 'detail', id, 'limit'] as const,
  /** Every employee's use of that limit. Under the limit's prefix. */
  companyUsage: (id: string) => ['admin', 'schools', 'detail', id, 'limit', 'usage'] as const,
  /** Prefix of every price and rate (api/financePrices.ts, FE-356). */
  financePricesAll: () => ['admin', 'financePrices'] as const,
  /** Everything the "prices and rates" screen shows. */
  financePrices: () => ['admin', 'financePrices', 'overview'] as const,
  /** One master's rate with its history. */
  financeMasterRate: (masterId: string) => ['admin', 'financePrices', 'master', masterId] as const,
  /** One company's session price with its history. */
  financeCompanyPrice: (companyId: string) =>
    ['admin', 'financePrices', 'company', companyId] as const,
  /** Prefix of every page of the promo table. */
  promoPagesAll: () => ['admin', 'promoPages'] as const,
  /**
   * `GET /admin/promos?type=&limit=&offset=` -- one page (1-based) of one
   * tab of the promo list, the web console's table.
   */
  promosPage: (filter: string, page: number) => ['admin', 'promoPages', { filter, page }] as const,
  /** `GET /admin/users` -- every user of the platform (any role), every page loaded so far. */
  users: () => ['admin', 'users'] as const,
  /** `GET /admin/users?role=&is_active=` -- one page of one tab of the web console's users table. Under the users prefix. */
  usersPage: (tab: string, active: string, page: number) =>
    ['admin', 'users', { tab, active, page }] as const,
  /** The total of one tab of the web console's users table (a one-row request). Under the users prefix. */
  usersCount: (tab: string, active: string) =>
    ['admin', 'users', { tab, active, count: true }] as const,
  /** One page of the users that match the filters (api/adminListSearch.ts). Under the users prefix. */
  usersSearch: (tab: string, active: string, page: number, filters: object) =>
    ['admin', 'users', { tab, active, page, filters }] as const,
  /** Prefix of every person's packages. */
  userPackagesAll: () => ['admin', 'userPackages'] as const,
  /** `GET /admin/packages?user_id=` -- one person's packages of sessions (BE-307). */
  userPackages: (userId: string) => ['admin', 'userPackages', userId] as const,
  /** `GET /admin/masters/list` -- every master with its status, counts and methods. */
  masters: () => ['admin', 'masters'] as const,
  /** `GET /admin/masters/list?status=` -- one page of one tab of the web console's masters table. Under the masters prefix. */
  mastersPage: (tab: string, page: number) => ['admin', 'masters', { tab, page }] as const,
  /** The total of one tab of the web console's masters table (a one-row request). Under the masters prefix. */
  mastersCount: (tab: string) => ['admin', 'masters', { tab, count: true }] as const,
  /** One page of the masters that match the filters (api/adminListSearch.ts). Under the masters prefix. */
  mastersSearch: (tab: string, page: number, filters: object) =>
    ['admin', 'masters', { tab, page, filters }] as const,
  /** The schools the masters filter offers. */
  schoolChoices: () => ['admin', 'schoolChoices'] as const,
  /** Sessions of the month for some masters (api/adminMasterExtras.ts, FE-369). */
  masterSessions: (masters: string) => ['admin', 'masterSessions', { masters }] as const,
  /** The rates of some masters. Under the prices: a new price makes them stale. */
  masterRates: (masters: string) => ['admin', 'financePrices', 'masterRates', { masters }] as const,
  /**
   * The rates holding today of some masters, their own or the default
   * (api/financePrices.ts getMasterRatesToday). Under the prices: a new price
   * makes them stale.
   */
  masterRatesToday: (masters: string) =>
    ['admin', 'financePrices', 'masterRatesToday', { masters }] as const,
  /** What one master earned and was paid. Under the prices for the same reason. */
  masterMoney: (masterId: string) => ['admin', 'financePrices', 'masterMoney', masterId] as const,
  /** One page of the practices of one master. Under the practices prefix. */
  masterPractices: (name: string, page: number) =>
    ['admin', 'practices', { masterName: name, page }] as const,
  /** One page of the actions taken on one master. Under the journal's prefix. */
  masterHistory: (masterId: string, money: boolean, page: number) =>
    ['admin', 'audit', { master: masterId, money, page }] as const,
  /** Prefix of every page of the invite links. */
  masterInvitesAll: () => ['admin', 'masterInvites'] as const,
  /** One page of the issued invite links. */
  masterInvites: (page: number) => ['admin', 'masterInvites', { page }] as const,
  /** Prefix of every master's detail (and what hangs under it). */
  masterAll: () => ['admin', 'master'] as const,
  /** `GET /admin/masters/{id}` -- one master's full application / profile. */
  master: (userId: string) => ['admin', 'master', userId] as const,
  /**
   * `GET /admin/masters/{id}/groups` -- the master's groups, for the audience
   * of the master's practice an admin edits (BE-404). Under the master's prefix.
   */
  masterGroups: (userId: string) => ['admin', 'master', userId, 'groups'] as const,
  /**
   * `GET /admin/masters/{id}/revoke-preview` -- what revoking would leave
   * behind. NOT under the master's prefix: a verdict invalidates the detail,
   * and a preview refetched after the revoke would only answer 409 (the
   * master is no longer verified).
   */
  revokePreview: (userId: string) => ['admin', 'revokePreview', userId] as const,
  /** Prefix of every revoke advisory. */
  revokePreviewAll: () => ['admin', 'revokePreview'] as const,
  /** `GET /admin/masters/method-change-requests` -- pending method-change requests, every page loaded so far. */
  methodRequests: () => ['admin', 'methodRequests'] as const,
  /** Prefix of every moderation-report list. */
  reportsAll: () => ['admin', 'reports'] as const,
  /**
   * `GET /admin/reports?status=` -- one status filter of the complaints tab,
   * every page loaded so far; one reason of it, where the tab filters by one.
   */
  reports: (status: string, category?: string) =>
    ['admin', 'reports', category ? { status, category } : { status }] as const,
  /** Prefix of every report's detail. */
  reportAll: () => ['admin', 'report'] as const,
  /** `GET /admin/reports/{id}` -- one report (a deep link; the list hands its row otherwise). */
  report: (reportId: string) => ['admin', 'report', reportId] as const,
  /** Prefix of the terms of every event for a company (api/financeEvents.ts, FE-388). */
  financeEventTermsAll: () => ['admin', 'financeEventTerms'] as const,
  /** `GET /admin/finance/events/{id}` -- the terms of one practice. */
  financeEventTerms: (practiceId: string) => ['admin', 'financeEventTerms', practiceId] as const,
  /** Prefix of every month's finance report. */
  financeReportAll: () => ['admin', 'financeReport'] as const,
  /** The finance report of one month (`YYYY-MM`; api/financeReports.ts, FE-353). */
  financeReport: (month: string) => ['admin', 'financeReport', month] as const,
  /** Prefix of the company invoices: every period's list and every company's (FE-354). */
  financeInvoicesAll: () => ['admin', 'financeInvoices'] as const,
  /** The company invoices of one half of a month. */
  financeInvoices: (month: string, half: number) =>
    ['admin', 'financeInvoices', 'list', { month, half }] as const,
  /** One company's invoice of one half of a month, with its sessions. */
  financeInvoice: (companyId: string, month: string, half: number) =>
    ['admin', 'financeInvoices', 'company', companyId, { month, half }] as const,
  /** A company's invoices by half-months, under the invoices' prefix (FE-357). */
  financeCompanyInvoices: (companyId: string) =>
    ['admin', 'financeInvoices', 'history', companyId] as const,
  /** Prefix of every month's accruals. */
  financeAccrualsAll: () => ['admin', 'financeAccruals'] as const,
  /** The masters' accruals of one month (FE-355). */
  financeAccruals: (month: string) => ['admin', 'financeAccruals', month] as const,
  /** One master's month for the tiles of their card (FE-369), under the accruals' prefix. */
  financeMasterAccrual: (masterId: string, month: string) =>
    ['admin', 'financeAccruals', 'master', masterId, { month }] as const,
  /** Prefix of every page of the held payment facts. */
  heldFactsAll: () => ['admin', 'heldFacts'] as const,
  /**
   * One page (1-based) of the payment facts the app holds back, under one
   * reason filter (`''` -- every reason) and with or without only those left
   * to refund (api/velpayHeldFacts.ts, FE-439).
   */
  heldFactsPage: (reason: string, leftToRefund: boolean, page: number) =>
    ['admin', 'heldFacts', { reason, leftToRefund, page }] as const,
  /** `GET /admin/withdrawals` -- every payout request, every page loaded so far. */
  withdrawals: () => ['admin', 'withdrawals'] as const,
  /**
   * `GET /admin/withdrawals?status=&limit=&offset=` -- one page (1-based) of
   * one status of the payout queue, the web console's table. Under
   * `withdrawals`, so a verdict makes every page stale at once.
   */
  withdrawalsPage: (status: string, page: number) =>
    ['admin', 'withdrawals', { status, page }] as const,
  /**
   * `GET /admin/withdrawals?status=pending&limit=1` -- how many payout
   * requests wait (the dashboard's queue). Under the payouts prefix, so a
   * decision on a request makes it stale with the list.
   */
  withdrawalsPending: () => ['admin', 'withdrawals', 'pending'] as const,
  /**
   * `GET /support/tickets?status=open` -- how many support tickets are open
   * (the dashboard's queue). A key of its own, not under the ticket lists:
   * taking a ticket does not move the count.
   */
  openTickets: () => ['admin', 'support', 'openTickets'] as const,
  /** `GET /admin/users?role=admin` -- the admins a support ticket can be handed to. */
  admins: () => ['admin', 'admins'] as const,
  /** Prefix of every support ticket list. */
  supportTicketsAll: () => ['admin', 'support', 'tickets'] as const,
  /** `GET /admin/support/tickets` for one tab and filter, every page loaded so far. */
  supportTickets: (query: object) => ['admin', 'support', 'tickets', query] as const,
  /** Prefix of every ticket read on its own. */
  supportTicketAll: () => ['admin', 'support', 'ticket'] as const,
  /** `GET /admin/support/tickets/{id}` -- one ticket, its `opener_context` included. */
  supportTicket: (ticketId: string) => ['admin', 'support', 'ticket', ticketId] as const,
  /** `GET /support/threads/{id}/messages` -- one thread's feed (a ticket, or a person's history). */
  supportMessages: (threadId: string) => ['admin', 'support', 'messages', threadId] as const,
  /**
   * `GET /support/tickets` `counts` -- the totals of the three tabs under one
   * set of filters. Under the ticket lists: a take or a closing moves it.
   */
  supportTabCounts: (filters: object) =>
    ['admin', 'support', 'tickets', { counts: filters }] as const,
  /** How fast the appeals of one window were answered. Under the stats prefix. */
  supportResponse: (createdFrom: string, createdTo: string) =>
    ['admin', 'support', 'stats', { createdFrom, createdTo, response: true }] as const,
  /** Prefix of every support stats window. */
  supportStatsAll: () => ['admin', 'support', 'stats'] as const,
  /** `GET /admin/support/stats` -- the figures of the tickets created in one window. */
  supportStats: (createdFrom: string, createdTo: string) =>
    ['admin', 'support', 'stats', { createdFrom, createdTo }] as const,
}
