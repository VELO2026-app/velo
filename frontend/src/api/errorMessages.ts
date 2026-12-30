// =============================================================================
// VELO Frontend -- Backend error code -> phrase (B8)
// =============================================================================
//
// Owner ruling 2026-08-16: PLAIN RUSSIAN, nothing else. No key system, no
// locale files, no i18n library, no t() wrapper -- full multi-language is its
// own future task and gets solved there, once, with everything in view. This
// table is not a first step toward that; building it "i18n-ready" is the
// failure mode this ruling explicitly rejects.
//
// Every code the backend can raise (VeloError.code, backend/app/core/
// exceptions.py + one code="..." per module raise site) maps to ONE Russian
// sentence here. useApiError.ts's extractApiError()/errorMessage() consult
// this table before ever falling back -- e.detail (backend's raw English
// message) is never read, let alone shown on screen.
//
// RECONCILED (PROMPT №747): 24 distinct codes are genuinely raised today
// (`grep -rnHE '\bcode(:\s*str)?\s*=\s*"[a-z_]+"' backend/app --include=*.py`,
// comment lines excluded, word-boundary on `code` so "..._passcode = ..."
// stub literals of the call client of the day don't false-positive in). 22 of
// those 24 are here, phrase-shaped. 2 are deliberately NOT here --
// meeting_not_failed and practice_full -- neither is a "show this
// phrase" case: one is a silently-recovered race (shows an info toast, not
// an error), the other drives a full-screen sold-out state with no error
// text at all. Forcing either through a code->phrase table would be the
// wrong shape; their call sites are untouched. ONE further entry,
// practice_not_found, is NOT among the 24 -- it is raised nowhere, only
// named in exceptions.py's own usage-example comment (`№745`'s original "25
// distinct codes" figure counted that comment line; corrected here). Kept
// anyway, at zero cost, so a future raise site is covered without anyone
// needing to remember this table. ONE MORE, validation_error, is not a
// VeloError.code at all -- see its own comment below.
//
// RE-MEASURED (GT-15). The paragraph above is a snapshot of the №747
// reconciliation and has drifted twice since -- GT-14 added nine curator
// codes and GT-15 adds a tenth, neither round updating the totals. Today,
// re-running that same command at GT-15: 34 codes raised as a literal, 30
// of them here, 4 deliberately absent (practice_full and
// meeting_not_failed for the reasons above, plus invalid_cursor and
// too_many_requests, which no screen shows a phrase for). Total table size
// then: 34.
//
// RE-MEASURED AGAIN (BE-92), same command, with BE-92's three check-in
// codes in: 47 codes raised as a literal, 34 of them here, 13 absent -- the
// 4 above plus 9 that arrived after GT-15 without a phrase (audio_invalid,
// audio_too_large, curator_cannot_cancel_series, delivery_window_empty,
// recipient_override_not_allowed, speech_not_recognized,
// transcription_failed,
// transcription_unavailable -- recorded in the BE-92 report, not added
// here). Total table size: 38 (34 + the 2 constant-raised codes below +
// practice_not_found + validation_error).
//
// AND THAT COMMAND HAS A BLIND SPOT worth naming rather than repeating: it
// matches a STRING LITERAL after `code=`, so a code raised through a
// constant is invisible to it. Two are: school_name_taken
// (_NAME_TAKEN_CODE) and school_creation_not_allowed (_NO_CREATE_RIGHT_CODE),
// both in schools/service.py. Counting raise sites rather than
// literals put the real number at 36 at GT-15, and puts it at 49 at BE-92.
//
// FE-76 moves ONE code out of the absent list above: delivery_window_empty
// (comms 2.0.0 refuses from == to with it; the master notifications screen
// binds the phrase to the time row). Absent: 12, total table size: 39.
//
// SEEDED from the 7 call sites that already carried a hand-written Russian
// phrase for a specific code (verbatim, not re-worded -- those were written
// with a real screen in view): bot_url_not_configured, direction_not_confirmed,
// style_not_confirmed, the one of a meeting not started, group_in_use, invite_invalid,
// insufficient_balance. The other 15 genuinely-raised codes plus
// practice_not_found are new, written from each raise site's own message.
//
// tz-i18n 1.2 (the owner's "own future task" has started): the table itself
// moved to locales/ru/errors.json under the `errors` namespace -- keys
// errors.<code>, the phrases VERBATIM what the table above used to carry.
// errorMessage()/extractApiError() look the key up and fall back to
// errors.generic for a code the catalog does not know. ERROR_CODES below is
// the machine-readable list of what the catalog must contain; the CI key
// audit (tz-i18n §4.4) checks catalog <-> list. A listed code whose key is in
// locales/brand-keys.json is the exception: its phrase is the brands'.
// =============================================================================

import i18n from '@/locales'
import { appSettings } from '@/utils/appSettings'

/** Machine-readable list of backend error codes the errors catalog must cover (checked by the key audit). */
export const ERROR_CODES = [
  // BE-368: the one-time link of a personal practice and the request by it.
  // All 409: the link is not due (wrong format, not open, an addressee, a
  // request waiting), or the request is no longer there to answer.
  'not_one_on_one',
  'practice_not_open',
  'addressee_set',
  'request_open',
  'request_decided',
  'request_expired',
  'bot_url_not_configured',
  'direction_not_confirmed',
  'style_not_confirmed',
  'group_in_use',
  'invite_invalid',
  'insufficient_balance',
  'entry_not_joinable',
  'meeting_unavailable',
  'meeting_host_unavailable',
  'already_master',
  // BE-202: 409 when an admin action or the CLI would take the admin role
  // from its last holder -- the support roster in comms would empty.
  'last_admin',
  'master_offer_not_found',
  'blocked_by_master',
  'master_profile_not_found',
  'master_profile_not_verified',
  'method_change_pending',
  'not_a_student',
  'not_in_audience',
  'practice_completed',
  'practice_not_found',
  // BE-424: 409 on a practice, or a series being published, taking the slot of
  // another living practice of the master (same title and time). BE-428: 409 /
  // 422 on a rename in the admin's catalog. Their words are the brands'
  // (locales/brand-keys.json): none in the core catalogs.
  'practice_slot_taken',
  'series_slot_taken',
  'taxonomy_label_taken',
  'taxonomy_label_separator',
  // BE-121: 409 on a curator or an admin creating a practice for a master whose
  // own draft holds the slot (same title, time and recurrence). A brand code too.
  'practice_exists_as_draft',
  'role_not_allowed',
  'no_active_booking',
  'checkin_window_closed',
  'checkin_window_not_open',
  'school_name_taken',
  'school_creation_not_allowed',
  'curator_cannot_leave',
  'own_school',
  'master_required',
  'blocked_by_curator',
  'blocked_in_school',
  'cannot_block_curator',
  'master_id_requires_school',
  'master_not_in_school',
  'curator_only',
  'curator_cannot_add_occurrence',
  'school_not_usable',
  'transfer_pending',
  'invite_not_found',
  'transfer_not_found',
  'transfer_target_not_member',
  'reflection_not_available',
  'reflection_already_submitted',
  'mcp_token_limit_reached',
  'mcp_token_not_found',
  'mcp_token_name_taken',
  'delivery_window_empty',
  // BE-276: 422 when a notification channel is switched that the person has no address on.
  'channel_unavailable',
  // FE-151: 409 on a practice becoming paid (created paid, or edited from
  // free to paid) while the instance's «payments» option is off (BE-182).
  'payments_unavailable',
  // BE-296: 503 on every top-up until velpay is connected -- Stripe and the
  // stub left velo, no payment service works on any server.
  'no_payment_service',
  // BE-318: the practice's service kind. 400 when a practice takes none while
  // the catalog has an active kind, or takes one that is not active; and, for
  // the admin's catalog, 400 on a value that is already in it.
  'service_kind_required',
  'service_kind_not_active',
  'service_kind_exists',
  // BE-323: 409 on changing how a kind is billed while a practice holds it.
  'service_kind_in_use',
  // BE-312 / FE-379: the top-up options and invoice. 503 when velpay has no
  // available channel, 422 for an amount outside the limits or a missing
  // Idempotency-Key, 409 for the same key with another amount, 404 for an
  // invoice that is not the person's.
  'no_payment_method',
  'amount_out_of_range',
  'idempotency_key_invalid',
  'idempotency_conflict',
  'topup_invoice_not_found',
  // BE-368: the addressee of a personal practice. 400 on a pick the server does
  // not take, 409 on a change once the addressee is booked or the practice has
  // started, 409 on a change of format to or from personal outside a draft.
  'addressee_is_master',
  'addressee_not_student',
  'addressee_unavailable',
  'addressee_locked',
  'one_on_one_type_locked',
  'unauthorized',
  'not_found',
  'forbidden',
  'conflict',
  'bad_request',
  'internal_error',
  'validation_error',
  // FE-192: a 5xx refusal -- raised by auth for comms or Redis (502/503), and
  // assigned by api/client.ts to any 5xx in FastAPI's `{detail}` shape.
  'service_unavailable',
] as const

/** A backend error code the errors catalog covers. */
type ErrorCode = (typeof ERROR_CODES)[number]

/** What a catalog phrase needs filled in: its named placeholders and its plural case. */
interface PhraseValues {
  /** Values of the `{name}` placeholders in the phrase. */
  readonly named: Readonly<Record<string, number>>
  /** The number that picks the plural case of a `a | b` phrase (a phrase without cases ignores it). */
  readonly plural: number
}

/**
 * Values a code's catalog phrase takes (placeholders such as `{hours}`),
 * read when the phrase is shown.
 *
 * @remarks
 * Every path that shows a catalog phrase reads it through
 * knownErrorMessage(), so a placeholder is filled here once and never
 * reaches the screen raw. Keyed by ErrorCode: a misspelled code is a type
 * error, not a table row that never matches. `checkin_window_not_open`
 * carries the check-in window in hours (i18n:errors.checkin_window_not_open);
 * its en phrase has a singular and a plural case, so the same number also
 * picks the case. The admin sets the window and the error carries no number,
 * so it is the instance's setting as the app last read it (utils/appSettings).
 */
const ERROR_PARAMS: Readonly<Partial<Record<ErrorCode, () => PhraseValues>>> = {
  checkin_window_not_open: () => {
    const hours = appSettings().checkin_window_hours
    return { named: { hours }, plural: hours }
  },
}

/** Whether the catalog carries a phrase for this backend code. */
export function hasErrorMessage(code: string): boolean {
  const key = `errors.${code}`
  // The seed catalog (ru) is the complete one: check it first, then the
  // active locale (an instance overlay may cover a code the seed does not).
  return i18n.global.te(key, 'ru') || i18n.global.te(key)
}

/**
 * The catalog phrase for a backend code with its placeholders filled, or
 * null when the catalog has no phrase for the code.
 *
 * @remarks
 * The one place a phrase is read from the `errors` catalog by code:
 * errorMessage() and extractApiError() both use it, so a placeholder
 * phrase (see ERROR_PARAMS) is filled on every path.
 */
export function knownErrorMessage(code: string): string | null {
  if (!hasErrorMessage(code)) return null
  // `code` is any string the backend sent, the table is keyed by ErrorCode.
  const byCode: Readonly<Partial<Record<string, () => PhraseValues>>> = ERROR_PARAMS
  const values = byCode[code]?.()
  if (!values) return i18n.global.t(`errors.${code}`)
  return i18n.global.t(`errors.${code}`, values.named, values.plural)
}

/**
 * Look up a known backend error code's phrase directly, with no caught
 * exception and no caller-supplied fallback.
 *
 * PROMPT №747: replaces the `ERROR_MESSAGES.some_code!` non-null-assertion
 * pattern the 7 migrated point-branches used -- that assertion SILENCED
 * `noUncheckedIndexedAccess` instead of answering it. This function answers
 * it: a code with a catalog entry returns its phrase; anything else (a typo,
 * a future code the catalog hasn't caught up with yet) returns
 * errors.generic, never `undefined`, so the type is `string` everywhere
 * without an assertion at any call site.
 */
export function errorMessage(code: string): string {
  return knownErrorMessage(code) ?? i18n.global.t('errors.generic')
}
