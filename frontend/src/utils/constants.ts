// =============================================================================
// VELO Frontend -- Shared Constants (NEW-1, TD-FE-W6)
// =============================================================================
//
// Single source of truth for magic numbers shared across multiple views.
// All values mirror their backend counterparts in config.py -- if a backend
// value changes, update it here too.
// =============================================================================

import { isOptionEnabled } from '@/platform/instance'

// ---------------------------------------------------------------------------
// Time window constants (NEW-1)
// Mirror: backend config.py checkin_window_hours / feedback_window_hours.
// If those change, update these too.
// Used by: UserDashboardView, PracticeDetailView
// ---------------------------------------------------------------------------

/**
 * Hours before scheduled_at during which check-in is allowed.
 * Mirrors backend config.py checkin_window_hours (24). Changed `3 -> 24`
 * (customer request 2026-06-03).
 */
export const CHECKIN_WINDOW_H = 24

/** Hours after practice ends during which feedback is allowed. */
export const FEEDBACK_WINDOW_H = 72

// ---------------------------------------------------------------------------
// Finance constants (TD-FE-W6)
// Mirror: backend config.py min_withdrawal_cents=5000, withdrawal_fee_cents=200
// Used by: MasterFinanceView
// ---------------------------------------------------------------------------

/** Minimum withdrawal amount in euros (backend: min_withdrawal_cents = 5000). */
export const MIN_WITHDRAWAL_EUROS = 50

/** Platform fee deducted per withdrawal in euros (backend: withdrawal_fee_cents = 200). */
export const WITHDRAWAL_FEE_EUROS = 2

// ---------------------------------------------------------------------------
// Voice input (transcription via our own backend) -- ONE condition for every mic
// Used by: DiaryComposer, ChatThreadScreen (both pass COMPOSER_VOICE_INPUT to the
// shared Composer); EntryView (edit-mode content field), ExternalActivityCreateView
// (thoughts VoiceTextarea), CheckinView (comment field, FE-305: TEXTAREA_VOICE_INPUT)
// ---------------------------------------------------------------------------

/**
 * Whether the transcription service behind the mics is connected (FE-326, FE-342).
 * TRUE (owner, 2026-12-04): the service is connected, a tap on a mic transcribes, so
 * the mics are back and the instance's `llm` option decides again
 * (voiceInputAvailable). It was FALSE from 2026-12-03 (FE-326): a tap on a mic ended
 * in "The transcription service is unavailable", so no mic was drawn anywhere.
 * `llm` alone cannot stand in for this flag: on the backend it also switches the
 * support translation (voice transcription and the translation retry share it), so
 * it cannot be turned off for the mics alone. If the service goes away again, FALSE
 * hides every mic in one place; nothing else changes.
 */
export const VOICE_TRANSCRIPTION_CONNECTED: boolean = true

/**
 * The one condition of every voice mic: the transcription service is connected AND
 * the instance turns `llm` on.
 *
 * @param llmOn - the instance's `llm` option (isOptionEnabled('llm'))
 * @param connected - whether the transcription service is connected; the build's
 *  VOICE_TRANSCRIPTION_CONNECTED (true since FE-342) unless a test passes its own
 * @returns true when the mics may be drawn
 */
export function voiceInputAvailable(
  llmOn: boolean,
  connected: boolean = VOICE_TRANSCRIPTION_CONNECTED,
): boolean {
  return connected && llmOn
}

/**
 * Real composer voice recording (tap mic `->` record `->` transcribe `->`
 * text in the field). Follows the instance's `llm` option (FE-163, PM-22
 * p.10: read once at module load -- /config.json is applied before the app
 * graph is imported) and the connection of the transcription service (FE-326).
 * FALSE is the kill-switch: the mic disc never renders and both composers
 * behave exactly as before the feature -- no call-site changes needed.
 * Transcription goes through POST /api/v1/ai/transcribe (GT-41); the
 * browser holds no provider key and talks to no third party.
 */
export const COMPOSER_VOICE_INPUT = voiceInputAvailable(isOptionEnabled('llm'))

/**
 * Voice dictation on multiline FIELDS beyond the composer (FE-94 §11): the
 * transcript APPENDS to what is already written (appendTranscript), so the
 * mic stays available with text present. Same condition as the composer's
 * (FE-326: one for every mic). FALSE is the kill-switch: the mic disc never
 * renders and every voice-capable field behaves exactly as before the feature
 * -- no call-site changes needed. Same backend transcription as the composer
 * (POST /api/v1/ai/transcribe, GT-41).
 */
export const TEXTAREA_VOICE_INPUT = voiceInputAvailable(isOptionEnabled('llm'))

// ---------------------------------------------------------------------------
// Diary: the dream book tab of the alt layout (FE-325) -- kill-switch
// Used by: DiaryFeedView (the header switch of the `alt` layout and, through it, the
// Dreams chip of DiaryFilterModal)
// ---------------------------------------------------------------------------

/**
 * The dream book of the `alt` layout of the diary (FE-303), i.e. of Goodo: the header
 * switch between the diary and the dream book (i18n:diary.categories.entries /
 * i18n:diary.categories.dreams) and the Dreams chip of the filter (DiaryFilterModal).
 * The classic layout (gold, the core) never had the switch and keeps the chip, so
 * this flag does not touch it. FALSE (PM, 2026-12-03: the dream book is not ready
 * for Goodo yet, in the filter too): neither is drawn, the diary is the whole feed
 * and the composer can only write a note (diaryWriteTarget gets `dreams` from
 * nowhere). TRUE brings both back, code and tests as they were.
 */
export const DIARY_DREAMS_SWITCH: boolean = false

// ---------------------------------------------------------------------------
// Support: files attached to a ticket (FE-350) -- kill-switch
// Used by: MasterSupportView (the attach block, i18n:masterScreens.masterSupport.attachFile)
// ---------------------------------------------------------------------------

/**
 * Whether files picked in the support form reach support (FE-350). FALSE (owner,
 * 2026-12-04): nothing sends them yet, and a master who picked a screenshot believed
 * support had it. So the form draws no attach block at all: no title, no button
 * (i18n:masterScreens.masterSupport.addFile), no file input; a ticket is sent as
 * before. TRUE brings the block back, code and tests as they were. Turn it on only
 * together with the send itself (backend BE-288, frontend FE-347): the flag alone
 * restores a block that keeps the files on the device.
 */
export const SUPPORT_ATTACHMENTS_CONNECTED: boolean = false

// ---------------------------------------------------------------------------
// Master onboarding (WS-1, item 2)
// Used by: MasterApplyView (set), master store $reset (clear), masterPendingGuard (read)
// ---------------------------------------------------------------------------

/**
 * sessionStorage marker set on a successful master-application submit. The
 * `master-pending` route guard uses it to tell an actual applicant (who stays
 * role='user' until the backend promotes them) apart from a plain user who
 * navigated to the pending URL directly. Cleared on logout via master $reset.
 */
export const MASTER_APPLIED_KEY = 'velo:master-applied'

/**
 * localStorage marker key, PER-USER (W18 fix, PROMPT №408 -- was a flat
 * `MASTER_APPROVED_SEEN_KEY` constant that leaked across accounts on a shared
 * device, same class of bug masterRejectionSeenKey below was built to avoid
 * from the start). Set once the master has actually seen/entered through the
 * application-approved screen (i18n:masterScreens.masterPending.approved.title,
 * MasterPendingView.enterMasterMode).
 * RoleSwitchSection reads it to decide whether a `role='user'->master`
 * self-switch should detour through the approved screen first (not seen yet)
 * or go straight to the dashboard (already seen). Not cleared on logout -- it
 * is a one-time "have they ever seen this celebratory screen" fact about the
 * account/device, not per-session state; self-isolating per user via the key
 * name, so no explicit clear-on-logout is needed either.
 */
export function masterApprovedSeenKey(userId: string): string {
  return `velo:master-approved-seen:${userId}`
}

/**
 * localStorage marker key, PER-USER (bug 1, PROMPT №405 -- operator device
 * testing 2026-07-15): set once a rejected applicant has actually seen the
 * rejection screen (MasterPendingView), read by roleRedirect to decide whether
 * a returning role='user' rejected applicant is routed to /master/pending
 * (not yet seen) or straight to /user/dashboard (already seen -- operator
 * decision: show once, then treat them as an ordinary user; rejection is not
 * captivity). Scoped by userId in the key itself -- W18 (unscoped
 * localStorage) is what made the old flat MASTER_APPROVED_SEEN_KEY a trap
 * that leaked across accounts on a shared device; embedding userId avoids
 * that from the start rather than reproducing it. Not cleared on logout,
 * same lifetime-fact semantics as masterApprovedSeenKey above -- self-
 * isolating per user via the key name, so no explicit clear-on-logout is
 * needed either.
 */
export function masterRejectionSeenKey(userId: string): string {
  return `velo:master-rejection-seen:${userId}`
}

// ---------------------------------------------------------------------------
// Keyboard / visual-viewport (keyboard-aware layout)
// ---------------------------------------------------------------------------

/**
 * Visual-viewport shrink (px) past which we treat the soft keyboard as open.
 * Single source for useKeyboardOpen (tab-bar hide) AND useBackgroundStabilizer
 * (the `html.is-keyboard-open` class that gates the keyboard-aware layout in
 * global.css), so the two detections never drift. iOS / Telegram keyboards
 * shrink the visual viewport well past this.
 */
export const KEYBOARD_VIEWPORT_THRESHOLD = 150

// ---------------------------------------------------------------------------
// External activity (FE-70)
// ---------------------------------------------------------------------------

/**
 * The my-state block on the external-activity form
 * (i18n:user.screens.externalActivityCreate.section.moodAfter). FALSE (PM-9
 * branch 1, owner 2026-10-12): the FE-85 unified MoodSlider (1..10, five
 * faces) renders on the form, standing on the visible DEFAULT_SCORE like
 * Check-in/Feedback, and the feed card shows the exact «· N/10» suffix.
 * ONE flag drives BOTH surfaces so the form and the card can never
 * disagree. TRUE is the 2026-09-10..2026-10-12 interim (picker hidden,
 * the neutral centre 6 silently submitted, suffix suppressed) and stays
 * reachable as the kill-switch for that exact emergency re-hide.
 */
export const EXTERNAL_ACTIVITY_MOOD_HIDDEN: boolean = false

// ---------------------------------------------------------------------------
// School media upload (tz-curator.md §1.5, deferred-tasks §7.1 №4) -- kill-switch
// ---------------------------------------------------------------------------

/**
 * The school's own media: avatar circle + banner on the create form
 * (SchoolAvatarPicker / SchoolBannerPicker). FALSE is the kill-switch: there
 * is NO upload backend yet (no endpoint, no storage, no limits -- the BE task
 * sits in tz-curator.md §7.1 №4), so the blocks do not render at all and
 * the create form is exactly the name+description flow of phase 1. The
 * pickers only hold a LOCAL object-URL preview -- flipping this to true alone
 * would show a picker that cannot persist anything; flip it together with the
 * BE contract landing.
 */
export const SCHOOL_MEDIA_UPLOAD_ENABLED: boolean = false

// ---------------------------------------------------------------------------
// School analytics card (tz-curator.md §1.6, step 3 of the TZ) -- kill-switch
// ---------------------------------------------------------------------------

/**
 * The school page's analytics card (i18n:user.screens.schoolPage.tabs.analytics).
 * FALSE is the kill-switch: the metrics specification is PM-blocked
 * (tz-curator.md §6, blocker PM-2) and no BE contract exists, so the card
 * does not render at all -- a disabled card on every school page would only
 * teach people to ignore it. Flip together with the §6 slice landing
 * (BE + screen); until then the page simply ends after the journal.
 */
export const SCHOOL_ANALYTICS_ENABLED: boolean = false
