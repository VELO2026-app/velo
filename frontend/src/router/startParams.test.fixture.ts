// =============================================================================
// VELO Frontend -- the startapp values the app understands: ONE list (FE-287)
// =============================================================================
// Every kind of value a Telegram button or an e-mail's "Open" button carries,
// and the screen it lands on for each role. Two doors read it:
//   - the Mini App: roleRedirect, with the value as the pending startapp;
//   - the browser: /open/<value>, openLinkGuard.
// router/deepLinks.test.ts checks the parser against it, router/openLink.test.ts
// walks both doors through it and fails when parseStartParam learns a verb
// this list does not name. Test-only: imported by *.test.ts, never by the app.
// =============================================================================

import type { UserRole } from '@/api/types'
import type { DeepLinkTarget } from './deepLinks'

/** The three session roles a value is read with.
 *  @internal */
export const START_PARAM_ROLES = ['user', 'master', 'admin'] as const satisfies readonly UserRole[]

/** What a value does for one role: a screen, or `home` -- a known value with no
 *  screen for this person, so the app opens as usual (the role's start screen).
 *  @internal */
export type StartParamLands = DeepLinkTarget | 'home'

/** One kind of startapp value.
 *  @internal */
export interface StartParamKind {
  /** The verb or kind as the backend and comms name it; also the prefix of `value`. */
  kind: string
  /** A real-looking value of this kind. */
  value: string
  /** Where it lands, by session role. */
  lands: Record<(typeof START_PARAM_ROLES)[number], StartParamLands>
}

const ID = '00000000-0000-4000-8000-0000000000c3'
const TOKEN = 'T'.repeat(43)
// The 22-character public code of practice 11111111-2222-3333-4444-555555555555.
const PRACTICE_CODE = 'ERERESIiMzNERFVVVVVVVQ'
const PRACTICE_ID = '11111111-2222-3333-4444-555555555555'

/** The same screen for every role. */
function everyone(target: StartParamLands): StartParamKind['lands'] {
  return { user: target, master: target, admin: target }
}

/** The master zone's screen for a master, the user zone's for everyone else. */
function byZone(user: DeepLinkTarget, master: DeepLinkTarget): StartParamKind['lands'] {
  return { user, master, admin: user }
}

/** Every kind of startapp value parseStartParam resolves, with its landing per role.
 *  @internal */
export const START_PARAM_KINDS: readonly StartParamKind[] = [
  {
    kind: 'open_practice',
    value: `open_practice__${ID}`,
    lands: byZone(
      { name: 'practice-detail', params: { id: ID } },
      { name: 'master-practice-detail', params: { id: ID } },
    ),
  },
  {
    kind: 'meeting',
    value: `meeting__${PRACTICE_CODE}`,
    lands: everyone({ name: 'practice-live', params: { practiceId: PRACTICE_ID } }),
  },
  {
    kind: 'master_onboarding',
    value: `master_onboarding__${TOKEN}`,
    lands: everyone({ name: 'master-invite', params: { token: TOKEN } }),
  },
  {
    kind: 'group_invite',
    value: `group_invite__${TOKEN}`,
    lands: everyone({ name: 'group-join', params: { token: TOKEN } }),
  },
  {
    kind: 'students',
    value: `students__${TOKEN}`,
    lands: everyone({ name: 'student-join', params: { token: TOKEN } }),
  },
  {
    kind: 'personal',
    value: `personal__${TOKEN}`,
    lands: everyone({ name: 'personal-link', params: { token: TOKEN } }),
  },
  {
    kind: 'school',
    value: `school__${TOKEN}`,
    lands: everyone({ name: 'school-join', params: { token: TOKEN } }),
  },
  {
    kind: 'open_feedback',
    value: `open_feedback__${ID}`,
    lands: everyone({ name: 'user-feedback', params: { practiceId: ID } }),
  },
  {
    kind: 'open_wallet',
    value: 'open_wallet',
    lands: byZone({ name: 'user-topup' }, { name: 'master-finance' }),
  },
  {
    kind: 'open_wallet',
    value: `open_wallet__${ID}`,
    lands: byZone({ name: 'user-topup' }, { name: 'master-finance' }),
  },
  {
    kind: 'confirm_waitlist',
    value: `confirm_waitlist__${ID}`,
    lands: everyone({ name: 'waitlist-confirm', params: { id: ID } }),
  },
  {
    kind: 'open_school',
    value: `open_school__${ID}`,
    lands: byZone(
      { name: 'user-school', params: { id: ID } },
      { name: 'master-school', params: { id: ID } },
    ),
  },
  {
    kind: 'open_master_offer',
    value: `open_master_offer__${ID}`,
    lands: everyone({ name: 'school-master-offer', params: { id: ID } }),
  },
  {
    kind: 'open_master_application',
    value: 'open_master_application',
    lands: everyone({ name: 'master-apply' }),
  },
  {
    kind: 'open_master_application',
    value: `open_master_application__${ID}`,
    lands: everyone({ name: 'master-apply' }),
  },
  {
    kind: 'open_master_zone',
    value: 'open_master_zone',
    lands: everyone({ name: 'master-dashboard' }),
  },
  {
    kind: 'open_support',
    value: 'open_support',
    lands: byZone({ name: 'user-support' }, { name: 'master-support' }),
  },
  {
    kind: 'open_master_practices',
    value: 'open_master_practices',
    lands: everyone({ name: 'master-practices' }),
  },
  {
    // FE-286: the "unsubscribe" link of a mailing letter.
    kind: 'notification_settings',
    value: 'notification_settings',
    lands: byZone({ name: 'user-notifications' }, { name: 'master-notifications' }),
  },
  {
    kind: 'open_thread',
    value: `open_thread__${ID}`,
    lands: byZone(
      { name: 'user-chat', params: { id: ID } },
      { name: 'master-chat', params: { id: ID } },
    ),
  },
  {
    kind: 'open_support_rating',
    value: `open_support_rating__${ID}`,
    lands: byZone(
      { name: 'user-chat', params: { id: ID }, query: { rate: '1' } },
      { name: 'master-chat', params: { id: ID }, query: { rate: '1' } },
    ),
  },
  {
    // The admin's own thread: another account's link opens the app as usual.
    kind: 'open_admin_support',
    value: `open_admin_support__${ID}`,
    lands: {
      user: 'home',
      master: 'home',
      admin: { name: 'console-support', query: { ticket: ID } },
    },
  },
  // There is no admin bell: the bare verbs open the app as usual.
  { kind: 'open_notifications', value: 'open_notifications', lands: everyone('home') },
  { kind: 'open_admin_masters', value: 'open_admin_masters', lands: everyone('home') },
  {
    // FE-450: the applicant's card; another account's link opens the app as usual.
    kind: 'open_admin_masters',
    value: `open_admin_masters__${ID}`,
    lands: {
      user: 'home',
      master: 'home',
      admin: { name: 'console-masters-detail', params: { id: ID } },
    },
  },
]

/** Values that are no link: the browser says "no such link", Telegram opens the app as usual.
 *  @internal */
export const NOT_LINKS: readonly string[] = [
  'garbage',
  'open_unknown_verb',
  // A known verb without the parameter it needs, or with a malformed one.
  'open_feedback',
  'open_thread__not-a-uuid',
  `open_support__${ID}`,
  `notification_settings__${ID}`,
  'school__tooshort',
  `meeting__${'A'.repeat(21)}`,
  // Outside the alphabet of a startapp value, [A-Za-z0-9_-].
  `open_practice__${ID}!`,
]
