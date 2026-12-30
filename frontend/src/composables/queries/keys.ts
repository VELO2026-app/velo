// =============================================================================
// VELO Frontend -- Pinia Colada query keys, one factory per domain (FE-157 4F)
// =============================================================================
//
// Every Colada key is built here, never inline in a screen: a mutation can
// only invalidate what it can name, and two screens share an entry only when
// they build the same key. Shape: [domain, kind, params?]
//
//   - domain -- what the data IS (practices, schools, bookings), not the
//     screen that shows it: the school page's feed is a practice list, so a
//     mutation that changes practices reaches it through `practices`;
//   - kind -- 'detail' for one entity by id, 'list' for a collection;
//   - params -- the id, or ONE object with every request parameter (Colada
//     sorts object keys when hashing and matches objects partially, so
//     `['practices', 'list', { schoolId }]` covers every limit of that school).
//
// Invalidation is by prefix: `keys.practices.root()` covers every practice
// detail and list. The mutation -> keys map lives in ./invalidation.ts.
//
// The admin zone's keys are not here but in ./adminKeys.ts, same rules: the
// admin zone loads lazily, and this module is part of the startup chunk
// every user pays for (FE-181).
//
// =============================================================================

/** Query-key factory for Pinia Colada, grouped by data domain. */
export const keys = {
  /** Practices: details and every practice list (school feeds included). */
  practices: {
    /** Prefix of every practice key. */
    root: () => ['practices'] as const,
    /** Prefix of every practice list. */
    lists: () => ['practices', 'list'] as const,
    /** `GET /practices/{id}` -- one practice (the detail screen and its flow views). */
    detail: (practiceId: string) => ['practices', 'detail', practiceId] as const,
    /** `GET /practices/{id}/one-on-one/request` -- my request by a one-time link (FE-446). */
    myRequest: (practiceId: string) => ['practices', 'request', practiceId] as const,
    /**
     * `GET /practices` for one calendar week: the range, the facets and the
     * master scope (composables/queries/calendar.ts).
     */
    calendarWeek: (params: object) => ['practices', 'list', { calendar: params }] as const,
    /** `GET /practices` for one month of the calendar's month sheet, with the week's facets and scope. */
    calendarMonth: (params: object) => ['practices', 'list', { month: params }] as const,
    /** `GET /schools/{id}/practices`, every page -- the stacked school calendar's whole feed. */
    schoolUpcoming: (schoolId: string) => ['practices', 'list', { schoolId, all: true }] as const,
    /** `GET /schools/{id}/practices` -- the school's upcoming practices, first `limit`. */
    schoolFeed: (schoolId: string, limit: number) =>
      ['practices', 'list', { schoolId, limit }] as const,
    /**
     * `GET /practices?master_id=` -- a master's next scheduled practices as their
     * public page lists them, in one school's context or none (`schoolId` '').
     */
    masterUpcoming: (masterId: string, schoolId: string) =>
      ['practices', 'list', { masterId, schoolId }] as const,
    /**
     * `GET /practices/{id}/one-on-one/requests` -- who asked by the personal
     * link of a practice. Not under `detail`: it is another response.
     */
    oneOnOneRequests: (practiceId: string) =>
      ['practices', 'one-on-one-requests', practiceId] as const,
    /** Prefix of both lists of the signed-in master's own practices. */
    mineAll: () => ['practices', 'list', { own: true }] as const,
    /**
     * `GET /masters/me/practices?bucket=` every page loaded so far: `upcoming`
     * (draft / scheduled / live, nearest first) or `past` (completed, most
     * recent first).
     */
    mine: (bucket: 'upcoming' | 'past') => ['practices', 'list', { own: true, bucket }] as const,
  },
  /** Schools: the school page and, later, the school lists. */
  schools: {
    /** Prefix of every school key. */
    root: () => ['schools'] as const,
    /** Prefix of every school LIST (the hub, the tabs' lists, the create right) -- not the school pages. */
    lists: () => ['schools', 'list'] as const,
    /** `GET /schools/{id}` -- the school page payload with the viewer's relation. */
    detail: (schoolId: string) => ['schools', 'detail', schoolId] as const,
    /**
     * `GET /masters/me/schools/{id}/students/{userId}` -- one student's
     * school-scoped profile (curator only). Under the school's detail prefix
     * on purpose, so dropping a school (forgetSchool) drops it too -- which
     * means `getEntries({ key: detail(id) })` returns these entries as well:
     * never read their data as a school page.
     */
    student: (schoolId: string, userId: string) =>
      ['schools', 'detail', schoolId, 'student', userId] as const,
    /**
     * `GET /masters/me/schools/{id}/analytics?period=` -- the curator's
     * analytics of one school for one period. Under the school's detail
     * prefix like `student`, for the same reason.
     */
    analytics: (schoolId: string, period: string) =>
      ['schools', 'detail', schoolId, 'analytics', { period }] as const,
    /**
     * One roster of a school, every page loaded so far: the curator's
     * `/members` or the removed tab's `/blocks`, a school master's `/roster`
     * (`source`), for one tab and one search. Under the school's detail prefix.
     */
    members: (schoolId: string, params: { source: string; kind: string; search: string }) =>
      ['schools', 'detail', schoolId, 'members', params] as const,
    /** Prefix of every roster of one school. */
    membersAll: (schoolId: string) => ['schools', 'detail', schoolId, 'members'] as const,
    /**
     * `GET /schools/mine` (+ the create right) as one screen shows it: the user
     * zone's schools tab for a role, the master's schools hub, or the shells'
     * own fact (`all`) for a role -- the answer depends on it (BE-167).
     */
    mine: (view: 'participant' | 'master-hub' | 'all', role = '') =>
      ['schools', 'list', 'mine', { view, role }] as const,
    /** `GET /masters/me/schools` read for one fact: the admin-issued right to found a school (BE-18). */
    createRight: () => ['schools', 'list', 'createRight'] as const,
  },
  /** Masters: the signed-in master's own account, and other masters' public pages. */
  masters: {
    /** Prefix of every master key. */
    root: () => ['masters'] as const,
    /** `GET /masters/me` -- my master profile: status, methods, balance, payout details. */
    profile: () => ['masters', 'me', 'profile'] as const,
    /** `GET /masters/me/analytics?period=` -- the master's analytics for one calendar period. */
    analytics: (period: 'week' | 'month' | 'quarter') =>
      ['masters', 'me', 'analytics', period] as const,
    /** `GET /masters/me/reviews?attention=true&period=` -- the needs-attention reviews of one calendar period. */
    attentionReviews: (period: 'week' | 'month' | 'quarter') =>
      ['masters', 'me', 'reviews', 'attention', period] as const,
    /** `GET /masters/me/documents` -- my education documents, drafts included. */
    documents: () => ['masters', 'me', 'documents'] as const,
    /** Prefix of every master's public page (an admin's edit reaches them). */
    publicAll: () => ['masters', 'public'] as const,
    /** `GET /masters/{id}` -- a master's public page. */
    public: (masterId: string) => ['masters', 'public', masterId] as const,
  },
  /** The signed-in master's student groups (custom ones and the two system groups). */
  groups: {
    /** Prefix of every group key. */
    root: () => ['groups'] as const,
    /** `GET /masters/me/groups` -- every group with its name, description and count. */
    list: () => ['groups', 'list'] as const,
    /** `GET /masters/me/groups/{id}/members?search=` -- one group's members for one search. */
    members: (groupId: string, search: string) =>
      ['groups', 'members', { groupId, search }] as const,
  },
  /** The direction / style catalog (composables/queries/taxonomy.ts). */
  taxonomy: {
    /** Prefix of every catalog key. */
    root: () => ['taxonomy'] as const,
    /** `GET /taxonomy` -- the active rows, the signed-in master's private ones included. */
    active: () => ['taxonomy', 'active'] as const,
  },
  /** The topics a client comes with (composables/queries/topics.ts, FE-383). */
  topics: {
    /** `GET /topics` -- the shown ones, in the admin's order. */
    shown: () => ['topics', 'shown'] as const,
  },
  /** The service kinds of the practice form (composables/queries/serviceKinds.ts, FE-396). */
  serviceKinds: {
    /** Prefix of every service-kind key. */
    root: () => ['serviceKinds'] as const,
    /** `GET /service-kinds` -- the active kinds. */
    active: () => ['serviceKinds', 'active'] as const,
  },
  /** The instance's settings the app shows (composables/queries/appSettings.ts, FE-436). */
  settings: {
    /** Prefix of every settings key. */
    root: () => ['settings'] as const,
    /** `GET /settings`. */
    app: () => ['settings', 'app'] as const,
  },
  /** The brand's legal documents (composables/queries/legal.ts, FE-194). */
  legal: {
    /** `/texts/legal/index.json` -- every document in force. */
    index: () => ['legal', 'index'] as const,
    /** `/texts/legal/<id>/<version>/<lang>.md` -- one version of one document in one language. */
    text: (id: string, version: string, language: string) =>
      ['legal', 'text', { id, version, language }] as const,
    /** `GET /users/me/legal-consents` -- what the person has accepted (FE-195). */
    consents: () => ['legal', 'consents'] as const,
  },
  /** The user-zone bell. */
  notifications: {
    /** Prefix of every notification key. */
    root: () => ['notifications'] as const,
    /** The unread badge riding `GET /notifications` (no separate unread endpoint exists). */
    unread: () => ['notifications', 'unread'] as const,
  },
  /** The signed-in user's diary: the feed, the search jump window, entries; a practice's diary insights. */
  diary: {
    /** Prefix of every diary key. */
    root: () => ['diary'] as const,
    /** Prefix of every feed -- one per filter set (composables/queries/diary.ts). */
    feeds: () => ['diary', 'list', 'feed'] as const,
    /**
     * `GET /diary/feed` for one filter set, every page loaded so far. The
     * filters ride the key as the API takes them (unset ones left out), so
     * the feed's own reloads read them back from it.
     */
    feed: (filters: object) => ['diary', 'list', 'feed', filters] as const,
    /** Prefix of every search jump window. */
    jumps: () => ['diary', 'list', 'jump'] as const,
    /** The search jump: the window of the feed around one found event, then older pages. */
    jump: (eventId: string) => ['diary', 'list', 'jump', eventId] as const,
    /** `GET /diary/{id}` -- one entry (note / dream) in full. */
    entry: (entryId: string) => ['diary', 'detail', entryId] as const,
    /** `GET /practices/{id}/insights` -- a practice's anonymous check-in / feedback tallies (the master's view). */
    insights: (practiceId: string) => ['diary', 'insights', practiceId] as const,
  },
  /** The signed-in person's live sessions (the security screen's «where you are signed in»). */
  sessions: {
    /** Prefix of every session key. */
    root: () => ['sessions'] as const,
    /** `GET /auth/sessions` -- the person's live sessions, most recently used first. */
    list: () => ['sessions', 'list'] as const,
  },
  /** The client's packages of sessions (FE-437). */
  packages: {
    /** Prefix of every packages key. */
    root: () => ['packages'] as const,
    /** `GET /packages/mine`. */
    mine: () => ['packages', 'mine'] as const,
    /** `POST /practices/{id}/preview-purchase` -- who would pay a booking of one practice. */
    payer: (practiceId: string) => ['packages', 'payer', practiceId] as const,
  },
  /** The sessions a company pays for the signed-in employee (FE-387). */
  companySessions: {
    /** Prefix of every company-sessions key. */
    root: () => ['company-sessions'] as const,
    /** `GET /company-sessions/me` -- the limit and the remainder in each company. */
    mine: () => ['company-sessions', 'mine'] as const,
  },
  /** The velpay top-up (FE-379). */
  payments: {
    /** Prefix of every payments key. */
    root: () => ['payments'] as const,
    /** `GET /payments/topup/options` -- amount limits, channels and the trusted external hosts. */
    topupOptions: () => ['payments', 'topup-options'] as const,
  },
  /** Bookings of the signed-in user and what is derived from them. */
  bookings: {
    /** Prefix of every booking key. */
    root: () => ['bookings'] as const,
    /**
     * `GET /bookings/me/stats` -- attended practices, hours, the unread dot.
     * Under the bookings root on purpose: every booking mutation can move
     * these numbers, so it refetches them too (./invalidation.ts).
     */
    myStats: () => ['bookings', 'stats'] as const,
    /** `GET /bookings/me` -- every booking of mine, page by page (newest booked first). */
    list: () => ['bookings', 'list'] as const,
    /** `GET /bookings/me/upcoming` -- confirmed and not ended, soonest first (the dashboard). */
    upcoming: () => ['bookings', 'upcoming'] as const,
  },
}
