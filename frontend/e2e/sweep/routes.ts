/**
 * The sweep table (FE-161): every NAMED route of the router, keyed by name --
 * either visited (under which roles, with which parameters) or skipped with
 * a reason. src/router/sweep-coverage.test.ts fails when a route has no row,
 * when a row's path drifts from the router's, or when a parameter has no
 * source -- so a new screen cannot fall out of the sweep.
 *
 * Roles are the seeded people of frontend/e2e/stack/seed/e2e.json:
 *   student = ada, master = mira (school curator), admin = root;
 *   cara and ben are students for the screens ada cannot see in their normal
 *   state (cara waits on a waitlist; ben has an attended practice without a
 *   review).
 * Parameters name keys of `e2e/.state/params.json`, collected by
 * e2e/stack/stack.setup.ts.
 *
 * Pure data: imported by the vitest coverage test as well as by Playwright.
 */
import type { CrashAllowance } from '../support/allowance'

/**
 * Every value the setup (e2e/stack/stack.setup.ts) writes to params.json. A
 * row may only name these (the coverage test checks it), and the setup must
 * fill every one of them (it checks itself).
 */
export const PARAM_KEYS = [
  'masterUserId',
  'studentUserId',
  'practiceUpcomingId',
  'practicePastId',
  'practicePaidId',
  'schoolId',
  'schoolInviteToken',
  'checkinId',
  'diaryEntryId',
  'chatThreadId',
  'supportTicketId',
  'reportId',
  'waitlistId',
  'groupId',
  'groupInviteToken',
  'studentInviteToken',
  'masterInviteToken',
] as const

/** A key of params.json. */
export type ParamKey = (typeof PARAM_KEYS)[number]

/**
 * FE-188: the keys whose value belongs to one project of the run. A master
 * invite is single-use (the screen claims it, the backend burns it), and
 * `sweep` and `sweep-webkit` run in parallel from ONE setup: a shared token
 * was spent by whichever project opened the screen first, and the other got
 * 404. The setup mints one per project (e2e/stack/stack.setup.ts).
 */
export const PROJECT_PARAM_KEYS = ['masterInviteToken'] as const satisfies readonly ParamKey[]

/** Who opens a screen. */
export type SweepRole = 'student' | 'master' | 'admin' | 'cara' | 'ben'

/** A route the sweep opens. */
export interface SweepVisit {
  /** The route's full path, exactly as the router has it. */
  path: string
  roles: SweepRole[]
  /** Route parameter -> key in params.json, or `=literal`. */
  params?: Record<string, ParamKey | `=${string}`>
  /** The URL the screen settles on, for a route that redirects by design;
   *  a function gets the role and where the app runs (SweepHost). */
  lands?: RegExp | ((role: SweepRole, host: SweepHost) => RegExp)
  /** Signals this screen produces by design; each with its reason. */
  allow?: (role: SweepRole) => CrashAllowance[]
  /** The window the screen is opened in by the gates that look at its web
   *  layout -- accessibility (axe), Visual, the console layout sweep -- when
   *  the phone-sized default would show something else (FE-262: the web
   *  console shows the admin on a phone there). */
  webViewport?: { width: number; height: number }
}

/** Where a test runs the app: a browser tab (signIn) or the Telegram Mini App
 *  (the layout sweep's launchInTelegram). */
export type SweepHost = 'browser' | 'telegram'

/** A small laptop: the window the web console's screens are audited and shot in. */
export const CONSOLE_VIEWPORT = { width: 1280, height: 800 } as const

/**
 * A route the sweep does not open, and why. Also the quarantine of a screen
 * that fails (FE-222, docs/testing.md): the reason starts with the key of
 * the task that brings the screen back, `FE-123 <why>` (the coverage test
 * checks it).
 */
export interface SweepSkip {
  path: string
  skip: string
}

export type SweepRow = SweepVisit | SweepSkip

/** The zone each role's home is in. */
const ZONE: Record<SweepRole, string> = {
  student: 'user',
  cara: 'user',
  ben: 'user',
  master: 'master',
  admin: 'admin',
}

const S: SweepRole[] = ['student']
const M: SweepRole[] = ['master']
const A: SweepRole[] = ['admin']

export const SWEEP: Record<string, SweepRow> = {
  // --- public -----------------------------------------------------------------
  root: {
    path: '/',
    roles: ['student', 'master', 'admin'],
    // Each role to ITS zone's dashboard (an admin: the web console at
    // /admin, FE-272).
    lands: (role) => new RegExp(`/${ZONE[role]}/dashboard$`),
  },
  'auth-error': {
    path: '/auth-error',
    roles: S,
    allow: () => [{ reason: 'the auth-error screen IS an error state', screen: ['screen-error'] }],
  },
  'not-found': {
    path: '/404',
    roles: S,
    allow: () => [{ reason: 'the 404 screen IS the not-found state', screen: ['not-found'] }],
  },

  // Where a navigation into a switched-off instance option lands (FE-163).
  'section-unavailable': { path: '/unavailable', roles: S },

  // The "Open" button of a notification e-mail (FE-287). The sweep opens it
  // with a value that is no link: the one thing the route shows. A value that
  // is a link goes on to its screen -- src/router/openLink.test.ts walks them.
  'open-link': { path: '/open/:value', roles: S, params: { value: '=no_such_link' } },

  // --- user zone (ada) ---------------------------------------------------------
  'user-dashboard': { path: '/user/dashboard', roles: S },
  'user-calendar': { path: '/user/calendar', roles: S },
  'user-calendar-master': {
    path: '/user/calendar/master/:masterId',
    roles: S,
    params: { masterId: 'masterUserId' },
  },
  'user-calendar-school': {
    path: '/user/calendar/school/:schoolId',
    roles: S,
    params: { schoolId: 'schoolId' },
  },
  'user-diary': { path: '/user/diary', roles: S },
  'user-diary-entry': { path: '/user/diary/entry/:id', roles: S, params: { id: 'diaryEntryId' } },
  'user-diary-detail': {
    path: '/user/diary/:type(checkin|feedback)/:id',
    roles: S,
    params: { type: '=checkin', id: 'checkinId' },
  },
  'user-diary-activity-new': { path: '/user/diary/activity/new', roles: S },
  'user-profile': { path: '/user/profile', roles: S },
  'user-timezone': { path: '/user/profile/timezone', roles: S },
  'user-edit-profile': { path: '/user/profile/edit', roles: S },
  'user-security': { path: '/user/profile/security', roles: S },
  'user-notifications': { path: '/user/profile/notifications', roles: S },
  'user-messages': { path: '/user/profile/messages', roles: S },
  'user-chat': { path: '/user/profile/messages/:id', roles: S, params: { id: 'chatThreadId' } },
  'user-support': { path: '/user/support', roles: S },
  'practice-detail': {
    path: '/user/practices/:id',
    roles: S,
    params: { id: 'practiceUpcomingId' },
  },
  'user-master-public': { path: '/user/masters/:id', roles: S, params: { id: 'masterUserId' } },
  'user-booking-confirmed': {
    path: '/user/booking-confirmed/:practiceId',
    roles: S,
    params: { practiceId: 'practiceUpcomingId' },
  },
  'user-bookings': { path: '/user/bookings', roles: S },
  'user-inbox': { path: '/user/notifications', roles: S },
  'user-my-schools': { path: '/user/my-schools', roles: S },
  'user-schools': { path: '/user/schools', roles: S },
  'user-school': { path: '/user/schools/:id', roles: S, params: { id: 'schoolId' } },
  'user-checkin': {
    path: '/user/checkin/:practiceId',
    roles: S,
    params: { practiceId: 'practiceUpcomingId' },
  },
  'waitlist-confirm': { path: '/user/waitlist/:id', roles: ['cara'], params: { id: 'waitlistId' } },
  'user-feedback': {
    path: '/user/feedback/:practiceId',
    roles: ['ben'],
    params: { practiceId: 'practicePastId' },
  },
  'user-reflection': {
    path: '/user/reflection/:practiceId',
    roles: S,
    params: { practiceId: 'practicePastId' },
  },
  'practice-live': {
    path: '/user/practice-live/:practiceId',
    roles: S,
    params: { practiceId: 'practiceUpcomingId' },
  },
  'user-ai-connections': { path: '/user/profile/ai-connections', roles: S },
  'user-ai-summary': { path: '/user/ai-summary', roles: S },
  // The e2e stack has no velpay profile (no payment service is connected), so
  // the top-up options answer 503 `no_payment_service` and the form draws its
  // deliberate "top-up is not available" state. That 503 is the stack's normal
  // answer here, not a defect: nothing else on the screen is allowed. (Not a
  // `skip` row: Visual shoots this screen from its own HAR through rowOf in
  // e2e/visual/screens.ts, which refuses a skip, and e2e/a11y/allowlist.ts names it.)
  'user-topup': {
    path: '/user/topup',
    roles: S,
    allow: () => [
      {
        reason:
          'FE-379: the e2e stack has no velpay profile, so GET /payments/topup/options answers ' +
          '503 no_payment_service and the screen shows "top-up is not available", a state it ' +
          'draws on purpose (not the load-failure state).',
        api: [{ method: 'GET', path: /^\/api\/v1\/payments\/topup\/options$/, status: 503 }],
      },
    ],
  },

  // --- master zone (mira) --------------------------------------------------------
  'master-dashboard': { path: '/master/dashboard', roles: M },
  'master-inbox': { path: '/master/notifications', roles: M },
  'master-practices': { path: '/master/practices', roles: M },
  'master-practice-new': { path: '/master/practices/new', roles: M },
  'master-practice-edit': {
    path: '/master/practices/:id',
    roles: M,
    params: { id: 'practiceUpcomingId' },
  },
  'master-practice-live': {
    path: '/master/practice-live/:practiceId',
    roles: M,
    params: { practiceId: 'practiceUpcomingId' },
  },
  'master-attendance': {
    path: '/master/practices/:id/attendance',
    roles: M,
    params: { id: 'practicePastId' },
  },
  'master-practice-detail': {
    path: '/master/practices/:id/detail',
    roles: M,
    params: { id: 'practicePastId' },
  },
  'master-attendance-roster': {
    path: '/master/practices/:id/roster',
    roles: M,
    params: { id: 'practicePastId' },
  },
  'master-analytics': { path: '/master/analytics', roles: M },
  'master-practice-reviews': {
    path: '/master/analytics/practice/:id',
    roles: M,
    params: { id: 'practicePastId' },
  },
  'master-profile': { path: '/master/profile', roles: M },
  'master-edit-profile': { path: '/master/profile/edit', roles: M },
  'master-security': { path: '/master/profile/security', roles: M },
  'master-notifications': { path: '/master/profile/notifications', roles: M },
  'master-timezone': { path: '/master/profile/timezone', roles: M },
  'master-education': { path: '/master/profile/education', roles: M },
  'master-support': { path: '/master/support', roles: M },
  'master-messages': { path: '/master/messages', roles: M },
  'master-chat': { path: '/master/messages/:id', roles: M, params: { id: 'chatThreadId' } },
  'master-promocodes': { path: '/master/promocodes', roles: M },
  // FE-475: promo codes are off (utils/promoFlag.ts), so the form's address
  // opens the list. Drop `lands` when they are switched on.
  'master-promocode-new': {
    path: '/master/promocodes/new',
    roles: M,
    lands: /\/master\/promocodes$/,
  },
  'master-finance': { path: '/master/finance', roles: M },
  'master-students': { path: '/master/students', roles: M },
  'master-student-profile': {
    path: '/master/students/:id',
    roles: M,
    params: { id: 'studentUserId' },
  },
  'master-groups': { path: '/master/groups', roles: M },
  'master-group-create': { path: '/master/groups/new', roles: M },
  'master-group-detail': { path: '/master/groups/:id', roles: M, params: { id: 'groupId' } },
  'master-schools': { path: '/master/schools', roles: M },
  'master-school-create': { path: '/master/schools/new', roles: M },
  'master-school': { path: '/master/schools/:id', roles: M, params: { id: 'schoolId' } },
  'master-school-members': {
    path: '/master/schools/:id/members',
    roles: M,
    params: { id: 'schoolId' },
  },
  'master-school-analytics': {
    path: '/master/schools/:id/analytics',
    roles: M,
    params: { id: 'schoolId' },
  },
  'master-school-student': {
    path: '/master/schools/:schoolId/students/:userId',
    roles: M,
    params: { schoolId: 'schoolId', userId: 'studentUserId' },
  },
  'master-summary': { path: '/master/summary', roles: M },
  // Outside the master shell: the onboarding doors.
  'master-apply': { path: '/master/apply', roles: ['cara'] },
  // A verified master sees the "approved, enter the workspace" state.
  'master-pending': { path: '/master/pending', roles: M },
  // Claims the one-time token on mount (setup mints one per project of the
  // run, PROJECT_PARAM_KEYS), then replaces to the application form.
  'master-invite': {
    path: '/master/invite/:token',
    roles: ['cara'],
    params: { token: 'masterInviteToken' },
    lands: /\/master\/apply$/,
  },
  // Joins on mount (idempotent: ada stays a member), then lands home.
  'group-join': {
    path: '/groups/join/:token',
    roles: S,
    params: { token: 'groupInviteToken' },
    lands: /\/user\/dashboard$/,
  },
  // Joins on mount (idempotent) and stays: whose student the person is now.
  'student-join': {
    path: '/students/join/:token',
    roles: S,
    params: { token: 'studentInviteToken' },
  },
  // Opens a one-time link on mount (FE-446). A link that works is spent by the
  // first person who opens it, so the sweep brings a token that is no link:
  // the screen says so.
  'personal-link': {
    path: '/one-on-one/:token',
    roles: S,
    params: { token: '=no_such_one_on_one_link' },
    allow: () => [
      {
        reason: 'the token is no link: the open answers 404, which is what the screen shows',
        api: [{ method: 'POST', path: /^\/api\/v1\/one-on-one\/open$/, status: 404 }],
      },
    ],
  },
  'school-join': {
    path: '/schools/join/:token',
    roles: ['cara'],
    params: { token: 'schoolInviteToken' },
  },
  'school-master-offer': {
    path: '/schools/:id/master-offer',
    roles: S,
    params: { id: 'schoolId' },
  },

  // --- admin zone (root) ----------------------------------------------------------
  // FE-262 / FE-272: the web console at /admin. The sweep's phone viewport shows its device
  // stub (utils/console/access.ts); the accessibility gate, Visual and the
  // console layout sweep open the screens themselves in a laptop window
  // (webViewport; the layout sweep adds two more sizes, e2e/sweep/console.spec.ts).
  'console-dashboard': { path: '/admin/dashboard', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-masters': { path: '/admin/masters', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-masters-detail': {
    path: '/admin/masters/:id',
    roles: A,
    params: { id: 'masterUserId' },
    webViewport: CONSOLE_VIEWPORT,
  },
  'console-masters-new-practice': {
    path: '/admin/masters/:id/practice-new',
    roles: A,
    params: { id: 'masterUserId' },
    webViewport: CONSOLE_VIEWPORT,
  },
  'console-users': { path: '/admin/users', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-schools': { path: '/admin/schools', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-schools-detail': {
    path: '/admin/schools/:id',
    roles: A,
    params: { id: 'schoolId' },
    webViewport: CONSOLE_VIEWPORT,
  },
  'console-practices': { path: '/admin/practices', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-practices-detail': {
    path: '/admin/practices/:id',
    roles: A,
    params: { id: 'practicePastId' },
    webViewport: CONSOLE_VIEWPORT,
  },
  'console-catalog': { path: '/admin/catalog', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-moderation': { path: '/admin/moderation', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-support': { path: '/admin/support', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-finance': { path: '/admin/finance', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-analytics': { path: '/admin/analytics', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-settings': { path: '/admin/settings', roles: A, webViewport: CONSOLE_VIEWPORT },
  'console-notifications': {
    path: '/admin/notifications',
    roles: A,
    webViewport: CONSOLE_VIEWPORT,
  },
}

/**
 * The keys of the rows the sweep opens: every row that is not a `skip` row.
 * The axe allowlist names its routes from this list (e2e/a11y/allowlist.ts).
 */
export const VISITED_ROUTES: string[] = Object.entries(SWEEP)
  .filter(([, row]) => !('skip' in row))
  .map(([name]) => name)

/**
 * The path of a visit with its parameters filled from `params`. A parameter
 * source starting with `=` is a literal value. Null when a value is missing.
 */
export function fillPath(row: SweepVisit, params: Record<string, string>): string | null {
  let missing = false
  const path = row.path.replace(/:(\w+)(\([^)]*\))?/g, (_m, name: string) => {
    const source = row.params?.[name]
    const value = source?.startsWith('=') ? source.slice(1) : source ? params[source] : undefined
    if (!value) missing = true
    return encodeURIComponent(value ?? '')
  })
  return missing ? null : path
}
