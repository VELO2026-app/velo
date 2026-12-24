// =============================================================================
// VELO Frontend -- Practices API (Phase F3.1, updated F4.1, F6)
// =============================================================================
//
// Typed wrappers over api methods for practice endpoints.
//
// Public endpoints (role=any):
//   GET /api/v1/practices          -- public feed (scheduled + live)
//   GET /api/v1/practices/{id}     -- single practice detail
//
// Master endpoints (role=master):
//   POST   /api/v1/practices              -- create practice
//   PATCH  /api/v1/practices/{id}         -- edit / status transition
//   DELETE /api/v1/practices/{id}         -- soft-delete (draft only -> deleted)
//   POST   /api/v1/practices/{id}/cancel  -- cancel with full refund
//   GET    /api/v1/practices/{id}/attendance -- attendance list + aggregates
//   GET    /api/v1/practices/{id}/reviews    -- paginated named reviews (E1)
//
// F4.1: buildQuery extracted to @/api/utils (shared with bookings.ts).
// F6:   master CRUD methods added.
// E1:   getPracticeReviews -- de-anonymised named reviews.
// =============================================================================

import { api } from '@/api/client'
import { buildQuery } from '@/api/utils'
import type {
  PaginatedPracticesResponse,
  PracticeFilters,
  PracticeResponse,
  CreatePracticeRequest,
  UpdatePracticeRequest,
  LateChangeConfirmation,
  MasterCancelPracticeRequest,
  AttendanceResponse,
  PaginatedReviewsResponse,
  PaginatedPracticeAnalyticsPairs,
  PaginatedPracticeAnalyticsReviews,
  PracticeAnalyticsResponse,
  AudiencePreviewRequest,
  AudiencePreviewResponse,
  EntryResolveResponse,
  MeetingEntryResponse,
  MoveMeetingRequest,
} from '@/api/types'
import { path, raw } from '@/api/path'

// ============================================================================
// Public
// ============================================================================

/**
 * Fetch paginated list of public practices.
 *
 * Maps PracticeFilters + pagination params to backend query params.
 * Backend uses `status` alias for the status filter query param.
 */
export function getPractices(
  filters: PracticeFilters = {},
  limit = 20,
  offset = 0,
): Promise<PaginatedPracticesResponse> {
  const query = buildQuery({
    limit,
    offset,
    practice_type: filters.practice_type,
    direction: filters.direction,
    difficulty: filters.difficulty,
    style: filters.style,
    duration_bucket: filters.duration_bucket,
    time_of_day: filters.time_of_day,
    language: filters.language,
    topic: filters.topic,
    gender: filters.gender,
    status: filters.status,
    master_id: filters.master_id,
    date_from: filters.date_from,
    date_to: filters.date_to,
    sort_by: filters.sort_by,
    sort_order: filters.sort_order,
  })
  return api.get<PaginatedPracticesResponse>(`/api/v1/practices${query}`)
}

/**
 * Fetch a single practice by ID.
 */
export function getPractice(id: string): Promise<PracticeResponse> {
  return api.get<PracticeResponse>(path`/api/v1/practices/${id}`)
}

// ============================================================================
// Master CRUD (role=master)
// ============================================================================

/**
 * Create a new practice (status defaults to 'draft' until published).
 *
 * Backend state machine: `draft -> scheduled` (via PATCH status='scheduled').
 * scheduled_at must be a future UTC ISO 8601 string.
 */
export function createPractice(body: CreatePracticeRequest): Promise<PracticeResponse> {
  return api.post<PracticeResponse>('/api/v1/practices', body)
}

/**
 * Edit practice fields and/or trigger a status transition.
 *
 * Status transitions allowed via PATCH:
 *   `draft -> scheduled` (publish)
 *
 * `scheduled -> live` and `live -> completed` are NO LONGER PATCH-able: they
 * are driven by the backend lifecycle worker by the clock (start at
 * scheduled_at, finish at scheduled_at + duration), not by the client.
 * "cancelled" is NOT reachable here -- use cancelPractice() instead.
 * `"deleted" -> use deletePractice()` (soft-delete, draft only).
 */
export function updatePractice(id: string, body: UpdatePracticeRequest): Promise<PracticeResponse> {
  return api.patch<PracticeResponse>(path`/api/v1/practices/${id}`, body)
}

/**
 * `POST /api/v1/practices/{id}/audience-preview` (owner Q15, PROMPT №613).
 * Read-only dry-run -- never saves anything.
 *
 * @returns How many of this practice's ACTIVE bookers would fall outside the
 *   proposed audience, so EditPracticeView can warn with a real count before
 *   an audience-narrowing save strands people who are already booked.
 */
export function previewAudienceChange(
  id: string,
  body: AudiencePreviewRequest,
): Promise<AudiencePreviewResponse> {
  return api.post<AudiencePreviewResponse>(path`/api/v1/practices/${id}/audience-preview`, body)
}

/**
 * Soft-delete a practice (`draft only -> status=deleted`).
 * Returns 204 No Content on success.
 */
export function deletePractice(id: string): Promise<void> {
  return api.delete(path`/api/v1/practices/${id}`)
}

/**
 * Cancel a practice with full refund to all participants.
 *
 * Allowed statuses: `scheduled, live -> cancelled`.
 * Backend triggers refund for all confirmed bookings atomically.
 *
 * @param scope - Selects how far the cancellation reaches for a SERIES
 *   practice: 'this' -- only this occurrence (default when omitted);
 *   'this_and_future' -- this occurrence and every later one in the series.
 *   A non-series practice has no siblings, so omitting scope behaves like
 *   'this'.
 * @param lateChange - The master's word for a late cancellation of a booked
 *   practice (BE-319). Without it, where the instance asks for one: 409
 *   `late_change_needs_reason`, nothing cancelled.
 */
export function cancelPractice(
  id: string,
  scope?: 'this' | 'this_and_future',
  lateChange?: LateChangeConfirmation,
): Promise<PracticeResponse> {
  const body: MasterCancelPracticeRequest = {
    ...(scope && { scope }),
    ...(lateChange && { late_change: lateChange }),
  }
  return api.post<PracticeResponse>(
    path`/api/v1/practices/${id}/cancel`,
    Object.keys(body).length > 0 ? body : undefined,
  )
}

/**
 * Fetch attendance list and aggregates for a specific practice.
 *
 * @returns Total, attended, no_show, pending counts + per-booking items.
 */
export function getAttendance(id: string): Promise<AttendanceResponse> {
  return api.get<AttendanceResponse>(path`/api/v1/practices/${id}/attendance`)
}

/**
 * Ask for the practice's meeting again: it was not made (`entry_state`
 * 'failed'), found no place ('no_place'), or was never asked for ('none', the
 * calls were off then). Its own master alone.
 *
 * @returns The practice; the meeting is made in the background, so its
 *   `entry_state` is 'pending' now.
 *
 * @throws ApiResponseError -- 400 meeting_not_failed: there is nothing to ask
 *   again of (made meanwhile, or the calls are off).
 */
export function retryMeeting(practiceId: string): Promise<PracticeResponse> {
  return api.post<PracticeResponse>(path`/api/v1/practices/${practiceId}/meeting/retry`)
}

/**
 * T-35: ask the SERVER how the current user enters this practice right now,
 * and whose screen shows the call (`connector`, calls/registry.ts).
 *
 * The answer -- personal entry, host, not booked (guest), or an honest
 * waiting/failed/cancelled state -- is a decision, and it deliberately does
 * not live here.
 * It used to: the client chose between a personal and a shared link, which made correctness a rule four entry points had to remember. This
 * endpoint is the same choice made where it can be made correctly, by the
 * only party that knows whether this person holds a booking attendance will
 * be written for.
 *
 * Keyed by practice id, not by the public `/z/{code}` code: this screen is
 * also reached by an ordinary tap from a dashboard, where no code exists.
 *
 * @throws ApiResponseError -- 404 when the practice does not exist or is
 *   draft/deleted; a well-formed deep link naming a deleted practice lands
 *   exactly here, and the caller must render an honest error rather than an
 *   empty screen.
 */
export function resolveEntry(practiceId: string): Promise<EntryResolveResponse> {
  return api.get<EntryResolveResponse>(path`/api/v1/practices/${practiceId}/entry`)
}

/**
 * An entry for THIS person into the practice's meeting, made by the server on
 * this press and stored nowhere. A new one is asked for on every press and on
 * every reconnection.
 *
 * `data` is for the screen of `connector` alone (calls/<connector>/): it
 * carries credentials -- hand it to the call library and drop it, never store
 * it, never log it.
 *
 * @throws ApiResponseError -- 409 entry_not_joinable: the entry is not this
 *   person's any more; 409 meeting_too_early (`extra.opens_at`), 409
 *   meeting_closed, 409 meeting_full (`extra.max_participants`); 503
 *   meeting_unavailable; 502 meeting_host_unavailable: the service gave the
 *   master no way to start; 429: too many entries in a minute.
 */
export function enterMeeting(practiceId: string): Promise<MeetingEntryResponse> {
  return api.post<MeetingEntryResponse>(path`/api/v1/practices/${practiceId}/meeting/entry`)
}

/** The server makes a meeting at the next service meanwhile: longer than an ordinary request. */
const MOVE_TIMEOUT_MS = 45_000

/**
 * The practice's own master moves it to the next service (BE-407, BE-422),
 * before it or during it. There is no way back.
 *
 * @param generation - `meeting_generation` of the meeting the button was
 *   pressed on: a second press on the same one moves nothing further and
 *   answers the same.
 * @returns The caller's own entry, as resolveEntry() gives it, into the new
 *   meeting.
 * @throws ApiResponseError -- 409 service_busy: the next service is taken now;
 *   409 move_in_progress; 503 service_unreachable: it did not answer, nothing
 *   moved. For good: 403, 404, 409 no_next_service / no_meeting /
 *   practice_over / practice_cancelled.
 */
export function moveMeeting(practiceId: string, generation: number): Promise<EntryResolveResponse> {
  const body: MoveMeetingRequest = { meeting_generation: generation }
  return api.request<EntryResolveResponse>(
    'POST',
    path`/api/v1/practices/${practiceId}/meeting/move`,
    { body, timeoutMs: MOVE_TIMEOUT_MS },
  )
}

/**
 * Fetch paginated named reviews for a practice (E1).
 *
 * The de-anonymised counterpart to the anonymous rating distribution: each
 * item carries the reviewer's name, avatar and comment. `rating` arrives
 * pre-mapped to its zone (ScoreZone, BE-77) by the backend -- the same five
 * moodScale.ts keys the anonymous distribution counts.
 */
export function getPracticeReviews(
  id: string,
  limit = 20,
  offset = 0,
): Promise<PaginatedReviewsResponse> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedReviewsResponse>(path`/api/v1/practices/${id}/reviews${raw(query)}`)
}

// ============================================================================
// BE-78: practice analytics (i18n:shared.analytics.title)
// ============================================================================
//
// Readers: the leading master; for a school's practice also its curator and
// its verified masters. Anyone else gets 404 -- not 403: the endpoints take
// any signed-in user (a curator may hold role='user') and mask the practice.
// An entitled reader of a practice that is not completed gets 400. Scores
// arrive as zones (ScoreZone) only; every "X of N" counter
// (i18n:shared.analytics.outOf) uses N = `attended`.

/** Header + both zone distributions + the two list totals. */
export function getPracticeAnalytics(id: string): Promise<PracticeAnalyticsResponse> {
  return api.get<PracticeAnalyticsResponse>(path`/api/v1/practices/${id}/analytics`)
}

/** Came-left pairs (i18n:shared.analytics.cameLeft): attendees with a PRE
 *  check-in AND a review, by name. */
export function getPracticeAnalyticsPairs(
  id: string,
  limit = 20,
  offset = 0,
): Promise<PaginatedPracticeAnalyticsPairs> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedPracticeAnalyticsPairs>(
    path`/api/v1/practices/${id}/analytics/pairs${raw(query)}`,
  )
}

/** Reviews with text, newest first. */
export function getPracticeAnalyticsReviews(
  id: string,
  limit = 20,
  offset = 0,
): Promise<PaginatedPracticeAnalyticsReviews> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedPracticeAnalyticsReviews>(
    path`/api/v1/practices/${id}/analytics/reviews${raw(query)}`,
  )
}
