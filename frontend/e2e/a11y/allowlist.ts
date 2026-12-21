/**
 * Known accessibility violations (FE-241). An entry is one rule on named
 * routes, pinned to one color pair (`detail`, contrast) or one element
 * (`target`, any other rule: the selector without `nth-child` and the scoped
 * style hash) -- never a rule switched off for a route. Every entry has a
 * `reason` and the `task` that fixes it; a unit test
 * (src/router/a11y-allowlist.test.ts) checks that and that each route exists.
 * A run fails on an entry that covered nothing: fixed means removed, in the
 * same PR (e2e/a11y/report.ts).
 *
 * Some entries are decisions, not debts: the viewport tag that turns zoom off
 * (FE-343, owner decision 04.12.2026; the record is docs/agents/e2e.md, the
 * section on the zoom lock) and three white labels on brand fills (owner
 * decision 21.12.2026, DSGN-37). Their `task` is the decision's task and
 * nothing "fixes" them; they go when the owner reverses the decision.
 */
import { VISITED_ROUTES } from '../sweep/routes'
import type { A11yAllowance } from './findings'

const REASON = {
  OWNER_WHITE_ON_FILL:
    'Kept on purpose: owner decision 21.12.2026 (DSGN-37) keeps the white label on this brand fill under 4.5:1.',
  MUTED_ON_TINT:
    'The gold secondary text on the light-blue tint (chips, the muted badge, the picked time zone) is under 4.5:1 until the gold package sets velo.text.on.tint.secondary (#506686, contract 2.9).',
  CHART_BARS:
    'The gold text color on the light bars of the review chart is under 4.5:1; DSGN-37 gave no value for it.',
} as const

export const A11Y_ALLOWLIST: A11yAllowance[] = [
  {
    // axe `meta-viewport` (WCAG 1.4.4): `user-scalable=no` disables zooming.
    // Pinned to the viewport tag alone: any other finding stays open.
    rule: 'meta-viewport',
    // Every screen the sweep opens: they all carry the one viewport tag of index.html.
    routes: VISITED_ROUTES,
    target: 'meta[name="viewport"]',
    reason:
      'Zoom by gesture is off on purpose: owner decision 04.12.2026 (the page once sat zoomed on an iPhone, FE-339).',
    task: 'FE-343',
  },
  {
    // Gold: the danger button ("Delete") on its fill.
    rule: 'color-contrast',
    routes: ['master-dashboard', 'master-student-profile', 'practice-detail', 'root'],
    detail: '#ffffff on #e36374',
    skins: ['gold'],
    reason: REASON.OWNER_WHITE_ON_FILL,
    task: 'FE-245',
  },
  {
    // Gold: the success toast ("Saved").
    rule: 'color-contrast',
    routes: ['group-join', 'master-invite'],
    detail: '#ffffff on #48c3cd',
    skins: ['gold'],
    reason: REASON.OWNER_WHITE_ON_FILL,
    task: 'FE-245',
  },
  {
    // Goodo: the green brand fill (the booking button, the success toast).
    rule: 'color-contrast',
    routes: ['group-join', 'master-invite'],
    detail: '#ffffff on #00ae69',
    skins: ['goodo'],
    reason: REASON.OWNER_WHITE_ON_FILL,
    task: 'FE-245',
  },
  {
    rule: 'color-contrast',
    routes: [
      'master-edit-profile',
      'master-notifications',
      'master-timezone',
      'practice-detail',
      'user-bookings',
      'user-timezone',
    ],
    detail: '#5f7595 on #e7ebf0',
    skins: ['gold'],
    reason: REASON.MUTED_ON_TINT,
    task: 'FE-244',
  },
  {
    rule: 'color-contrast',
    routes: ['master-analytics', 'master-practice-reviews'],
    detail: '#4c6589 on #b5eb88',
    skins: ['gold'],
    reason: REASON.CHART_BARS,
    task: 'DSGN-75',
  },
  {
    rule: 'color-contrast',
    routes: ['master-analytics', 'master-practice-reviews'],
    detail: '#4c6589 on #f7cf17',
    skins: ['gold'],
    reason: REASON.CHART_BARS,
    task: 'DSGN-75',
  },
]
