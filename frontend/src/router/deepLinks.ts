// =============================================================================
// VELO Frontend -- deep links: the Telegram startapp parameter as a route
// =============================================================================
//
// TD-F01 / Links (3 October): initAuth() (composables/useAuth.ts) keeps the
// RAW startapp value in pendingStartParam; roleRedirect (router/guards.ts)
// parses it here once auth knows the session role -- a notification button
// carries no viewer, and some verbs land in different zones for a user and a
// master -- and clears it after first use.
//
// FE-287: the browser has the same door. A notification e-mail's "Open"
// button is `<app address>/open/<startapp value>`; resolveOpenLink() below
// reads that value with the SAME parser, so the Mini App and the browser can
// never disagree about where a value lands (router/openLink.test.ts walks one
// list through both).
//
// Pure: no platform, network or store access, so every verb is testable as
// a plain call (router/deepLinks.test.ts). The one platform read --
// opensOnSchoolInvite() for the App.vue entry gate -- stays in
// composables/useAuth.ts and shares the school invite's token pattern
// through isSchoolInviteParam() and isSchoolInvitePath().
//
// The T-44 codec vector for decodePracticeCode stays in
// composables/useAuth.test.ts: the CI job codec vector
// (.github/workflows/codec-vector.yml) and the backend's twin
// (backend/tests/test_public_link.py) read it from that path.
// =============================================================================

import { isOptionEnabled } from '@/platform/instance'
import type { UserRole } from '@/api/types'

/** A router location a deep link resolves to: a named route, its params and query. */
export interface DeepLinkTarget {
  name: string
  params?: Record<string, string>
  query?: Record<string, string>
}

/** T-35: the 22-character public practice code, back into a UUID.
 *
 * SECOND COPY, BY DESIGN. The authoritative implementation is
 * decode_practice_code in backend/app/modules/stream/links.py. Two copies
 * exist because the deep-link route takes a UUID path parameter, so the code
 * must be decoded HERE, before a route can be built -- the split follows the
 * language boundary, not forgetfulness. Sending the code to an endpoint just
 * to have it decoded would not remove the copy; it would add a network round
 * trip to a pure function.
 *
 * BOTH SIDES MUST AGREE ON GARBAGE, not merely on valid input: wrong length,
 * wrong charset and empty all mean "not a route" on both. What this side
 * CANNOT know is whether a well-formed code names a practice that still
 * exists -- there is no database here. Such a link routes normally and the
 * resolve call on the target screen answers 404, which PracticeLiveView
 * renders as an honest error.
 *
 * T-44: that agreement is no longer held by discipline alone. A shared
 * vector -- the same JSON table of inputs and expected outcomes -- is
 * duplicated VERBATIM in both test files:
 *   frontend/src/composables/useAuth.test.ts
 *   backend/tests/test_public_link.py
 * Each side runs its own decoder against its own copy (catching "I changed
 * the codec and not the table"), and the CI job codec vector
 * (.github/workflows/codec-vector.yml) additionally compares the two copies
 * (catching "I changed one side's codec AND its table, leaving the other
 * side behind" -- which no single-sided test can see).
 * CHANGE THIS DECODER ONLY IN PAIRS: this function, decode_practice_code in
 * backend/app/modules/stream/links.py, and BOTH copies of the vector. T-44
 * was opened because the comments were the only thing holding them together,
 * and the two had already drifted: Python accepted "+" and "/" (its decoder
 * translates - and _ into them and then accepts either spelling) where the
 * regex below rejects them. The backend now gates the alphabet explicitly.
 *
 * Exported for the vector test, which must exercise the CODEC rather than
 * the codec wrapped in parseStartParam's own route-shaped regex.
 */
export function decodePracticeCode(code: string): string | null {
  if (code.length !== 22) return null
  if (!/^[A-Za-z0-9_-]{22}$/.test(code)) return null
  try {
    const binary = atob(code.replace(/-/g, '+').replace(/_/g, '/') + '==')
    if (binary.length !== 16) return null
    const hex = Array.from(binary, (ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    return (
      `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
      `${hex.slice(16, 20)}-${hex.slice(20)}`
    )
  } catch {
    return null
  }
}

/**
 * The school invite token pattern (FE-18): ONE copy shared by parseStartParam
 * (route resolution) and isSchoolInviteParam (the FE-81 entry-gate deferral,
 * composables/useAuth.ts opensOnSchoolInvite),
 * so a startapp that counts as an invite for one counts for the other -- a
 * malformed token degrades to the plain new-user flow, never opens the app
 * around the gate. The browser's address of the same invite (FE-289,
 * isSchoolInvitePath) uses the same token pattern.
 */
const SCHOOL_INVITE_TOKEN = '[A-Za-z0-9_-]{16,128}'
const SCHOOL_INVITE_PARAM = new RegExp(`^school__(${SCHOOL_INVITE_TOKEN})$`)
const SCHOOL_INVITE_PATH = new RegExp(`^/schools/join/${SCHOOL_INVITE_TOKEN}/?$`)

/**
 * The startapp value of a verb the app knows that has no screen of its own
 * for this person: the app opens as usual, on the role's start screen.
 *
 * @remarks Told apart from "not a route" only for the browser link
 * (resolveOpenLink): a Telegram launch treats both the same way -- no
 * navigation, the dashboard -- which is why parseStartParam maps it to null.
 */
const START_HOME = 'home'

/**
 * Parse the Telegram startapp parameter into a router location.
 *
 * @returns Null if the parameter is absent or unrecognized.
 *
 * Supported formats:
 *   `open_practice__{uuid}       -> practice-detail (master: master-practice-detail)`
 *   `meeting__{code}             -> { name: 'practice-live', params: { practiceId } }` (T-35)
 *   `master_onboarding__{token}  -> { name: 'master-invite', params: { token } }`
 *   `group_invite__{token}       -> { name: 'group-join', params: { token } }` (P4, PROMPT №593)
 *   `students__{token}           -> { name: 'student-join', params: { token } }` (FE-443)
 *   `personal__{token}           -> { name: 'personal-link', params: { token } }` (FE-446)
 *   `school__{token}             -> { name: 'school-join', params: { token } }` (FE-18, Links)
 *   `open_thread__{uuid}         -> { name: 'user-chat' | 'master-chat', params: { id } }`
 *                                  (FE-103: Telegram twin of the bell's msg.* buttons)
 *   `open_support_rating__{uuid} -> the same chat route + ?rate=1`: the rating
 *                                  sheet on THAT resolved ticket (FE-107 /
 *                                  BE-162 delivery 3; the chat resolves the
 *                                  ticket id to the person's one support row)
 *   `open_admin_support__{uuid}  -> { name: 'console-support', query: { ticket: id } }, admin only`
 *                                  (FE-103/BE-172: the comms THREAD id -- owner
 *                                  ruling in the BE-172 fix)
 *   `open_admin_masters__{uuid}  -> { name: 'console-masters-detail' }, admin only`
 *                                  (FE-450: the applicant's user id in `params.id`)
 *   `notification_settings       -> { name: 'user-notifications' | 'master-notifications' }`
 *                                  (FE-286: the "unsubscribe" link of a mailing letter)
 *   `<action>[__{uuid}]          -> the bell's screen for that notification verb (Links)`;
 *                                  the session `role` picks the zone where bells differ
 *
 * T-35: meeting__ is ADDED, open_practice__ is NOT replaced. They are two
 * different actions, not two formats for one: open_practice__ means "show me
 * the practice card" and is the live contract of seven notification emitters
 * (core/events/reminders.py, bookings/service.py, cancel_service.py,
 * practices/service.py, waitlist/service.py), while meeting__ means "let me into
 * the call" and lands on the screen that can do that. Removing
 * open_practice__ would break the button in every notification already sent.
 */
export function parseStartParam(
  startParam: string | null,
  role: UserRole | null = null,
): DeepLinkTarget | null {
  const meaning = interpretStartParam(startParam, role)
  return meaning === START_HOME ? null : meaning
}

/**
 * The one reading of a startapp value: a router location, START_HOME for a
 * known verb with nothing to open, null for anything that is not a link.
 * parseStartParam (Mini App) and resolveOpenLink (browser) both go through it.
 */
function interpretStartParam(
  startParam: string | null,
  role: UserRole | null,
): DeepLinkTarget | typeof START_HOME | null {
  if (!startParam) return null
  // Links (3 October): a notification button carries no notification TYPE
  // and no viewer -- so roleRedirect parses it AFTER auth, with the session's
  // role, and the same verb lands where the matching bell would send it.
  const asMaster = role === 'master'
  const asAdmin = role === 'admin'

  const practiceMatch = startParam.match(/^open_practice__([0-9a-f-]{36})$/)
  if (practiceMatch?.[1]) {
    return asMaster
      ? { name: 'master-practice-detail', params: { id: practiceMatch[1] } }
      : { name: 'practice-detail', params: { id: practiceMatch[1] } }
  }

  // T-35: the public practice code, the same 22 characters that appear in
  // {PUBLIC_LINK_BASE}/z/{code}. One code, two places -- the landing page's
  // open-app button carries it straight through as startapp=meeting__<22>
  // (31 characters against Telegram's 64 limit), so a person who clicked a
  // channel link arrives here already pointed at the right practice.
  const meetingMatch = startParam.match(/^meeting__([A-Za-z0-9_-]{22})$/)
  if (meetingMatch?.[1]) {
    const practiceId = decodePracticeCode(meetingMatch[1])
    // A code of the right shape that does not decode is not a route.
    if (practiceId) {
      return { name: 'practice-live', params: { practiceId } }
    }
    return null
  }

  // Batch-INVITE (№258): one-time master invite link issued by an admin.
  // Token charset = secrets.token_urlsafe (url-safe base64); length-bounded
  // to match the backend's ClaimMasterInviteRequest (16..128).
  const inviteMatch = startParam.match(/^master_onboarding__([A-Za-z0-9_-]{16,128})$/)
  if (inviteMatch?.[1]) {
    return { name: 'master-invite', params: { token: inviteMatch[1] } }
  }

  // Group invite (P4, №593): a master's reusable group link. Same token
  // charset/length bound as above -- both are secrets.token_urlsafe(32)
  // outputs, matching JoinGroupRequest.token (groups_schemas.py: 16..128).
  const groupInviteMatch = startParam.match(/^group_invite__([A-Za-z0-9_-]{16,128})$/)
  if (groupInviteMatch?.[1]) {
    return { name: 'group-join', params: { token: groupInviteMatch[1] } }
  }

  // The master's link into his students (FE-443, BE-370): reusable like a
  // group's, the same token_urlsafe(32) charset and bounds
  // (JoinStudentInviteRequest.token, 16..128).
  const studentInviteMatch = startParam.match(/^students__([A-Za-z0-9_-]{16,128})$/)
  if (studentInviteMatch?.[1]) {
    return { name: 'student-join', params: { token: studentInviteMatch[1] } }
  }

  // The one-time link of a one-on-one session (FE-446, BE-368). The first
  // signed-in person who opens it spends it, so the landing screen asks the
  // server, not this parser. 64 is the server's bound (OneOnOneOpenRequest.token).
  const personalLinkMatch = startParam.match(/^personal__([A-Za-z0-9_-]{16,64})$/)
  if (personalLinkMatch?.[1]) {
    return { name: 'personal-link', params: { token: personalLinkMatch[1] } }
  }

  // School invite (FE-18): a school's reusable link. ONE kind
  // for BOTH flavours -- master and student links differ only in the token's
  // row, and which one this is comes from the SERVER's preview
  // (GET /schools/invites/{token}), never from anything parseable
  // here. Links (3 October): the kind is `school__` (owner) -- 8 + 43 = 51
  // characters; the former, longer kind made 65 against
  // Telegram's 64 and the link did not open.
  const schoolInviteMatch = startParam.match(SCHOOL_INVITE_PARAM)
  if (schoolInviteMatch?.[1]) {
    // FE-151: with the schools option off the link opens nothing.
    if (!isOptionEnabled('schools')) return START_HOME
    return { name: 'school-join', params: { token: schoolInviteMatch[1] } }
  }

  // Notification buttons (Links, 3 October): comms builds startapp as
  // `<action>` or `<action>__<one param>`. Each verb lands where the bell
  // sends it; where the bells differ by zone, the session role decides.
  const verb = startParam.match(/^([a-z_]+?)(?:__([0-9a-f-]{36}))?$/)
  // No verb is the empty verb: it falls to the default arm like any unknown one.
  const action = verb?.[1] ?? ''
  const id = verb?.[2]
  switch (action) {
    case 'open_feedback':
      return id ? { name: 'user-feedback', params: { practiceId: id } } : null
    case 'open_wallet': // bare (payouts, top-ups) or __<practice_id> (refunds)
      // tz-whitelabel §4: an instance with the payments option off (FE-151) has no
      // wallet route in ANY zone -- the master's finance screen and the
      // user's top-up are the same option (FE-112, FE-151) -- the tap degrades
      // to no navigation, not the 404.
      if (!isOptionEnabled('payments')) return START_HOME
      return asMaster ? { name: 'master-finance' } : { name: 'user-topup' }
    case 'confirm_waitlist':
      return id ? { name: 'waitlist-confirm', params: { id } } : null
    case 'open_school':
      // FE-151: the school verbs degrade like open_wallet with the option off.
      if (!isOptionEnabled('schools')) return START_HOME
      return id ? { name: asMaster ? 'master-school' : 'user-school', params: { id } } : null
    case 'open_master_offer':
      if (!isOptionEnabled('schools')) return START_HOME
      return id ? { name: 'school-master-offer', params: { id } } : null
    case 'open_master_application': // bare (BE-104) or __<school_id> (BE-59)
      // The Telegram button does not know the type, so a rejection lands on
      // the apply wizard (its guard decides) -- the reason is in the text.
      return { name: 'master-apply' }
    case 'open_master_zone':
      // Its role guard sends a role='user' account to /user/dashboard; the
      // switch-offer screen is the bell's route (master-pending).
      return id ? null : { name: 'master-dashboard' }
    case 'open_support':
      return id ? null : { name: asMaster ? 'master-support' : 'user-support' }
    case 'open_master_practices':
      return id ? null : { name: 'master-practices' }
    case 'notification_settings':
      // FE-286 / BE-276: the "unsubscribe" link of a mailing letter
      // (unsubscribe_url = <app address>/open/notification_settings) lands on
      // the notification settings, where the channel switches are. The same
      // screen the profile menu opens, one per zone like the bells; a person
      // with no session reaches it the way every other verb does (openLinkGuard
      // hands an anonymous address to the sign-in, OpenLinkView resolves it
      // once the person is in). Bare: the settings take no parameter. An admin
      // at a computer has no user zone: the access guard takes this address on
      // to the console's screen of the same settings (FE-428, userZoneGuard).
      return id ? null : { name: asMaster ? 'master-notifications' : 'user-notifications' }
    case 'open_thread':
      // FE-103: the Telegram twin of the bell's msg.* buttons -- the support
      // notification and the "translation unavailable" notice carry
      // `open_thread__<thread_id>`, and the SAME routes open it (the thread
      // screen learns it is support from the row's `channel`).
      return id ? { name: asMaster ? 'master-chat' : 'user-chat', params: { id } } : null
    case 'open_support_rating':
      // FE-107 / BE-162 delivery 3: the rating notification's title
      // (i18n:chat.rating.title) -- its button opens the rating sheet on
      // THAT ticket. The same chat route open_thread uses resolves the
      // ticket id to the person's one support row; ?rate=1 is what asks the
      // sheet to open on the ticket the link named (the route's own id).
      return id
        ? {
            name: asMaster ? 'master-chat' : 'user-chat',
            params: { id },
            query: { rate: '1' },
          }
        : null
    case 'open_admin_support':
      // FE-103 / BE-172: the per-admin Telegram signal about a support
      // message deep-links the admin detail screen by the comms THREAD id
      // (owner ruling in the BE-172 fix -- the opener's user_id would leave
      // the front to find the thread through the list). The console opens
      // it in the support module (FE-272). Bare (no id) has no destination
      // of its own.
      // A link to the admin's thread in another account: the app opens as usual.
      if (!id) return null
      return asAdmin ? { name: 'console-support', query: { ticket: id } } : START_HOME
    case 'open_admin_masters':
      // FE-450: the admins' notification about a new application carries the
      // applicant's user id (masters/service.py): it opens that master's
      // card, on a phone and at a computer. A link with no id, or in another
      // account: the app opens as usual.
      if (!id) return START_HOME
      return asAdmin ? { name: 'console-masters-detail', params: { id } } : START_HOME
    case 'open_notifications':
      // The backend sends it to admins (admin/router.py): there is no admin
      // bell -- the app opens as usual.
      return id ? null : START_HOME
    default:
      // Anything else (or no verb) is not a route.
      return null
  }
}

/**
 * Whether a startapp value is a school invite link (`school__<token>`, FE-18).
 *
 * @remarks The same pattern parseStartParam resolves to `school-join`, so the
 * App.vue entry gate (FE-81) and the router never disagree about one link.
 */
export function isSchoolInviteParam(startParam: string | null): boolean {
  return SCHOOL_INVITE_PARAM.test(startParam ?? '')
}

/**
 * Whether a browser path is a school invite's address (`/schools/join/<token>`,
 * FE-289): the route `school-join`, with a token of the startapp's form.
 *
 * @remarks The browser twin of isSchoolInviteParam. A sign-in or a sign-up
 * from this address ends on a fresh page load there. Outside Telegram there is
 * no startapp, so the address is the only sign that the app opens on an
 * invitation. A test holds the pattern to the route table.
 */
export function isSchoolInvitePath(path: string): boolean {
  return SCHOOL_INVITE_PATH.test(path)
}

/**
 * The form of a startapp value: one to 64 characters of [A-Za-z0-9_-], what
 * Telegram lets through (START_PARAM_MAX and the alphabet in the backend's
 * core/app_links.py). A Telegram launch can never carry anything else; an
 * address in a browser can.
 */
const OPEN_VALUE = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Whether a string has the form of a startapp value (OPEN_VALUE).
 *
 * @remarks The one check of an `/open/<value>` address: resolveOpenLink reads
 * the value of a link with it, and the web stub (views/auth/webStubParts.ts) hands
 * the same value on to the bot as `?startapp=`, so what the browser door
 * accepts and what Telegram carries never differ.
 */
export function isOpenValue(value: string): boolean {
  return OPEN_VALUE.test(value)
}

/** Where `/open/<value>` sends a person: a screen, or `/` (the role's start screen). */
export type OpenLinkDestination = DeepLinkTarget | { path: '/' }

/**
 * Resolve the `<value>` of an `/open/<value>` link (FE-287): the browser twin
 * of a Telegram launch with `startapp=<value>`.
 *
 * @remarks A notification e-mail's "Open" button carries the same value the
 * Mini App button carries, so it is read by the same parser
 * (interpretStartParam, behind parseStartParam) with the session role: the
 * same value lands on the same screen, and where the bells differ by zone
 * the role picks it. A known verb with no screen for this person (the admin
 * notification verbs, an option switched off) opens the app as usual, as in
 * Telegram: `/` hands the person to roleRedirect.
 *
 * @param value - The path segment after `/open/`, already decoded.
 * @param role - The session role.
 * @returns Where to go, or null when the value is no link: wrong characters
 *   or length, an unknown verb, a verb with a missing or malformed parameter.
 */
export function resolveOpenLink(value: string, role: UserRole | null): OpenLinkDestination | null {
  if (!isOpenValue(value)) return null
  const meaning = interpretStartParam(value, role)
  return meaning === START_HOME ? { path: '/' } : meaning
}
