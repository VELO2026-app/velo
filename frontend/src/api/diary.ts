// =============================================================================
// VELO Frontend -- Diary API (Phase F9)
// =============================================================================
//
// Typed wrappers for all diary-related endpoints:
//
//   Check-in (F9.1):
//     POST /api/v1/practices/{id}/checkin          -- upsert (confirmed booking)
//     GET  /api/v1/users/me/checkins               -- paginated list
//
//   Feedback (F9.1):
//     POST /api/v1/practices/{id}/feedback         -- upsert (attended booking)
//     GET  /api/v1/users/me/feedbacks              -- paginated list
//
//   Reflection (BE-108):
//     POST /api/v1/practices/{id}/reflection       -- create once (no_show booking)
//
//   Diary entries (F9.2):
//     POST   /api/v1/diary                         -- create entry
//     GET    /api/v1/diary                         -- paginated list
//     GET    /api/v1/diary/{id}                    -- single entry
//     PATCH  /api/v1/diary/{id}                    -- update entry (clear_* sentinels)
//     DELETE /api/v1/diary/{id}                    -- hard delete
//
//   External activity (FE-70 / BE-27, custom-name hints FE-77 / BE-37):
//     POST /api/v1/diary/external-activities            -- create + project
//     GET  /api/v1/diary/external-activities/custom-names -- own past names
//
//   Insights (F9.3, master-facing):
//     GET /api/v1/practices/{id}/insights          -- aggregated distributions
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import { buildQuery } from '@/api/utils'
import type {
  CheckinRequest,
  CheckinResponse,
  PaginatedCheckinsResponse,
  FeedbackRequest,
  FeedbackResponse,
  PaginatedFeedbacksResponse,
  ReflectionRequest,
  ReflectionResponse,
  CreateDiaryEntryRequest,
  UpdateDiaryEntryRequest,
  DiaryEntryResponse,
  PaginatedDiaryEntriesResponse,
  DiaryFeedResponse,
  DiaryFeedFilters,
  CreateExternalActivityRequest,
  ExternalActivityResponse,
  CustomActivityNamesResponse,
  PracticeInsightsResponse,
} from '@/api/types'
import { path } from '@/api/path'

// ============================================================================
// Check-in
// ============================================================================

/**
 * Create or update a pre-practice check-in (upsert).
 *
 * Window: scheduled_at - 3h .. scheduled_at.
 * Requires booking.status == confirmed.
 * Repeated calls overwrite mood/comment.
 */
export function upsertCheckin(practiceId: string, body: CheckinRequest): Promise<CheckinResponse> {
  return api.post<CheckinResponse>(path`/api/v1/practices/${practiceId}/checkin`, body)
}

/** Filters of the check-ins list endpoint: practice, date window, pagination. */
export interface ListCheckinsParams {
  practice_id?: string
  date_from?: string
  date_to?: string
  limit?: number
  offset?: number
}

/**
 * Fetch current user's check-ins with optional filters.
 */
export function listMyCheckins(
  params: ListCheckinsParams = {},
): Promise<PaginatedCheckinsResponse> {
  const query = buildQuery({
    practice_id: params.practice_id,
    date_from: params.date_from,
    date_to: params.date_to,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
  })
  return api.get<PaginatedCheckinsResponse>(`/api/v1/users/me/checkins${query}`)
}

/**
 * Fetch a single check-in by ID (read-only detail).
 */
export function getCheckin(id: string): Promise<CheckinResponse> {
  return api.get<CheckinResponse>(path`/api/v1/users/me/checkins/${id}`)
}

// ============================================================================
// Feedback
// ============================================================================

/**
 * Create or update a post-practice feedback (upsert).
 *
 * Window: scheduled_at + duration_minutes .. + 72h.
 * Requires booking.status == attended AND practice.status == completed.
 * One feedback per (practice, user) -- repeated calls overwrite.
 */
export function upsertFeedback(
  practiceId: string,
  body: FeedbackRequest,
): Promise<FeedbackResponse> {
  return api.post<FeedbackResponse>(path`/api/v1/practices/${practiceId}/feedback`, body)
}

/**
 * Record a no-show reflection (BE-108). Once per (practice, user), no time
 * window; requires booking.status == no_show. An empty comment is valid --
 * the server stores blank as null. 404 reflection_not_available /
 * 409 reflection_already_submitted.
 */
export function createReflection(
  practiceId: string,
  body: ReflectionRequest,
): Promise<ReflectionResponse> {
  return api.post<ReflectionResponse>(path`/api/v1/practices/${practiceId}/reflection`, body)
}

/** Filters of the feedbacks list endpoint: practice, rating, date window, pagination. */
export interface ListFeedbacksParams {
  practice_id?: string
  /** Raw 1..10 score (the endpoint's `rating` query is an int). */
  rating?: number
  date_from?: string
  date_to?: string
  limit?: number
  offset?: number
}

/**
 * Fetch current user's feedbacks with optional filters.
 */
export function listMyFeedbacks(
  params: ListFeedbacksParams = {},
): Promise<PaginatedFeedbacksResponse> {
  const query = buildQuery({
    practice_id: params.practice_id,
    rating: params.rating,
    date_from: params.date_from,
    date_to: params.date_to,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
  })
  return api.get<PaginatedFeedbacksResponse>(`/api/v1/users/me/feedbacks${query}`)
}

/**
 * Fetch a single feedback by ID (read-only detail).
 */
export function getFeedback(id: string): Promise<FeedbackResponse> {
  return api.get<FeedbackResponse>(path`/api/v1/users/me/feedbacks/${id}`)
}

// ============================================================================
// Diary entries
// ============================================================================

/**
 * Create a new diary entry.
 *
 * content is required (1-10000 chars).
 * title, mood, practice_id are optional.
 *
 * `idempotencyKey` (optimistic composer): one key per logical entry, reused
 * on a retry of the same text -- the chat send's convention (the
 * `Idempotency-Key` header, api/idempotent.ts). The backend answers a repeat
 * of the key with the first entry (BE-243).
 */
export function createDiaryEntry(
  body: CreateDiaryEntryRequest,
  idempotencyKey?: string,
): Promise<DiaryEntryResponse> {
  if (!idempotencyKey) return api.post<DiaryEntryResponse>('/api/v1/diary', body)
  return postIdempotent<DiaryEntryResponse>('/api/v1/diary', body, idempotencyKey)
}

/** Filters of the diary-entries list endpoint: practice, mood, date window, pagination. */
export interface ListDiaryEntriesParams {
  practice_id?: string
  /** Raw 1..10 score (the endpoint's `mood` query is an int). */
  mood?: number
  date_from?: string
  date_to?: string
  limit?: number
  offset?: number
}

/**
 * Fetch current user's diary entries with optional filters.
 */
export function listDiaryEntries(
  params: ListDiaryEntriesParams = {},
): Promise<PaginatedDiaryEntriesResponse> {
  const query = buildQuery({
    practice_id: params.practice_id,
    mood: params.mood,
    date_from: params.date_from,
    date_to: params.date_to,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
  })
  return api.get<PaginatedDiaryEntriesResponse>(`/api/v1/diary${query}`)
}

// ============================================================================
// Diary feed (unified timeline)
// ============================================================================

/** Unified diary feed request: the feed filters plus cursor pagination. */
export interface ListDiaryFeedParams extends DiaryFeedFilters {
  // occurred_at of the last item from the previous page; the next page
  // returns events strictly older than this. Omit for the first page.
  cursor?: string
  limit?: number
}

/**
 * Fetch the unified diary timeline (cursor-paginated).
 *
 * Aggregates every projected activity (bookings, practice outcomes,
 * check-ins, feedbacks, notes/dreams) newest-first. Filter chips map to
 * `category` (repeated param); `search` is a case-insensitive text match.
 *
 * Pagination is cursor-based: pass `cursor` = previous response's
 * `next_cursor` to load the next page. `next_cursor === null` means the
 * end of the feed.
 */
export function listDiaryFeed(params: ListDiaryFeedParams = {}): Promise<DiaryFeedResponse> {
  const query = buildQuery({
    // categories[] -> repeated `category` query params (FastAPI list[...]).
    category: params.categories,
    date_from: params.date_from,
    date_to: params.date_to,
    search: params.search,
    cursor: params.cursor,
    limit: params.limit,
  })
  return api.get<DiaryFeedResponse>(`/api/v1/diary/feed${query}`)
}

/**
 * Fetch a single diary entry by ID.
 */
export function getDiaryEntry(id: string): Promise<DiaryEntryResponse> {
  return api.get<DiaryEntryResponse>(path`/api/v1/diary/${id}`)
}

/**
 * Update a diary entry (partial update).
 *
 * Use clear_mood / clear_title / clear_practice sentinel flags to
 * explicitly set nullable fields to null (omitting them leaves unchanged).
 */
export function updateDiaryEntry(
  id: string,
  body: UpdateDiaryEntryRequest,
): Promise<DiaryEntryResponse> {
  return api.patch<DiaryEntryResponse>(path`/api/v1/diary/${id}`, body)
}

/**
 * Soft-delete a diary entry (hidden from the feed, recoverable via restore).
 * Returns 204 No Content.
 */
export function deleteDiaryEntry(id: string): Promise<void> {
  return api.delete(path`/api/v1/diary/${id}`)
}

/**
 * Restore a soft-deleted diary entry (undo delete). Returns the entry.
 */
export function restoreDiaryEntry(id: string): Promise<DiaryEntryResponse> {
  return api.post<DiaryEntryResponse>(path`/api/v1/diary/${id}/restore`)
}

// ============================================================================
// External activity (FE-70 / BE-27)
// ============================================================================

/**
 * Record an activity that happened OUTSIDE velo (a home meditation, a massage).
 *
 * Resolves with the activity: a new one (201), or the one this key recorded
 * before (200). `idempotencyKey` names the attempt (createAttemptKeys): a
 * retry after a lost answer passes it again. The same key with another body
 * is refused: 409 `idempotency_conflict`.
 *
 * The backend writes the activity AND its diary event in one transaction, so a
 * successful response means the NEXT GET /api/v1/diary/feed already includes
 * it -- callers refresh the feed afterwards instead of inserting anything by
 * hand.
 *
 * Field-level 422s (future occurred_at, custom-name rules, length caps) arrive
 * as FastAPI loc arrays; api/client.ts keeps them on ApiResponseError.validation.
 */
export function createExternalActivity(
  body: CreateExternalActivityRequest,
  idempotencyKey: string,
): Promise<ExternalActivityResponse> {
  return postIdempotent<ExternalActivityResponse>(
    '/api/v1/diary/external-activities',
    body,
    idempotencyKey,
  )
}

/**
 * The person's OWN previously typed custom activity names (FE-77 / BE-37),
 * most recently used first, at most eight. No parameters by design -- the
 * scope is the caller, the count is the owner's product decision; neither
 * belongs in the query string.
 *
 * An EMPTY items list is the normal "never used «custom»" state, not an
 * error; the only coded failure is 401, which the client handles globally.
 * Case-only spelling variants are already folded server-side.
 */
export function getExternalActivityCustomNames(): Promise<CustomActivityNamesResponse> {
  return api.get<CustomActivityNamesResponse>('/api/v1/diary/external-activities/custom-names')
}

// ============================================================================
// Practice insights (master-facing)
// ============================================================================

/**
 * Fetch aggregated anonymous insights for a completed practice.
 *
 * Master-only: only the practice owner can call this.
 * Returns mood distribution, rating distribution, participant count,
 * and feedback comments count. No individual user data exposed.
 */
export function getPracticeInsights(practiceId: string): Promise<PracticeInsightsResponse> {
  return api.get<PracticeInsightsResponse>(path`/api/v1/practices/${practiceId}/insights`)
}
