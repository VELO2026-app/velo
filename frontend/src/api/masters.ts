// =============================================================================
// VELO Frontend -- Masters API (Phase F6, updated F7)
// =============================================================================
//
// Typed wrappers over api.get/post/patch for master endpoints.
//
// Backend endpoints:
//   POST   /api/v1/masters/apply           -- submit application (role=user)
//   DELETE /api/v1/masters/me/application  -- withdraw a pending application (F4)
//   GET    /api/v1/masters/me/documents    -- my education documents (BE-137)
//   POST   /api/v1/masters/me/documents    -- upload one, a draft until it is sent
//   DELETE /api/v1/masters/me/documents/{id}  -- delete a draft
//   GET    /api/v1/masters/me/documents/{id}/file    -- the file of mine
//   GET    /api/v1/masters/{id}/documents/{id}/file  -- a verified one, for a client
//   GET    /api/v1/masters/me              -- my master profile (role=master)
//   GET    /api/v1/masters/me/practices    -- my practices list (role=master)
//   PATCH  /api/v1/masters/me/bio          -- the About text of my master profile (BE-391)
//   PATCH  /api/v1/masters/me/payout       -- update payout details (F7)
//   PATCH  /api/v1/masters/me/gender       -- set my gender (BE-393)
//   PATCH  /api/v1/masters/me/topics       -- replace my shown topics (BE-314)
//   POST   /api/v1/masters/me/withdraw     -- create a PAYOUT withdrawal request (F7)
//   GET    /api/v1/masters/me/withdrawals  -- list my payout withdrawals (F7)
//   GET    /api/v1/masters/me/default-practice-price  -- a new paid practice's starting price (BE-344)
//
// NB: "withdraw" is two unrelated concepts here -- withdrawMasterApplication
// (F4, pull back an application) vs createWithdrawal (F7, request a payout).
// Named distinctly on purpose so they're never confused at the call site.
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import { buildQuery } from '@/api/utils'
import type {
  ClaimMasterInviteResponse,
  DefaultPracticePriceResponse,
  MasterApplyRequest,
  MasterApplyResponse,
  MasterDocumentListResponse,
  MasterDocumentResponse,
  MasterProfileResponse,
  MasterPublicResponse,
  PaginatedPracticesResponse,
  PayoutDetails,
  PaginatedWithdrawalsResponse,
  WithdrawalResponse,
  PaginatedStudentsResponse,
  StudentDetailResponse,
  StudentInviteResponse,
  JoinStudentInviteResponse,
  IncomeResponse,
  PaginatedTransactionsResponse,
  MasterStatsResponse,
  PaginatedMasterReviewsResponse,
  MasterAnalyticsResponse,
} from '@/api/types'
import { path } from '@/api/path'

/**
 * Submit a master application; the education documents uploaded before go with it.
 * Only callable by users with role='user'.
 */
export function applyMaster(body: MasterApplyRequest): Promise<MasterApplyResponse> {
  return api.post<MasterApplyResponse>('/api/v1/masters/apply', body)
}

/** The caption of an education document; every part is required. */
export interface DocumentCaption {
  title: string
  institution: string
  year: number
}

/** A 10 MB scan over a phone's link does not fit the default 15 seconds. */
export const DOCUMENT_TIMEOUT_MS = 120_000

/** The multipart form of an upload: the caption's fields and the file. */
export function documentForm(file: File, caption: DocumentCaption): FormData {
  const body = new FormData()
  body.append('title', caption.title)
  body.append('institution', caption.institution)
  body.append('year', String(caption.year))
  body.append('file', file)
  return body
}

/** My education documents with their statuses, drafts included (BE-137). */
export function getMyDocuments(): Promise<MasterDocumentListResponse> {
  return api.get<MasterDocumentListResponse>('/api/v1/masters/me/documents')
}

/**
 * Upload a diploma or a certificate: a draft until the application, or a
 * method change-request (BE-258), takes it.
 * The server reads the type from the content (PDF, JPEG, PNG) and refuses more
 * than 10 MB.
 */
export function uploadMyDocument(
  file: File,
  caption: DocumentCaption,
): Promise<MasterDocumentResponse> {
  return api.request<MasterDocumentResponse>('POST', '/api/v1/masters/me/documents', {
    body: documentForm(file, caption),
    timeoutMs: DOCUMENT_TIMEOUT_MS,
  })
}

/** The file of a document of mine, whatever its status (BE-137). */
export function getMyDocumentFile(documentId: string): Promise<Blob> {
  return api.request<Blob>('GET', path`/api/v1/masters/me/documents/${documentId}/file`, {
    blob: true,
    timeoutMs: DOCUMENT_TIMEOUT_MS,
  })
}

/**
 * The file of a master's verified document, for a client (BE-338).
 *
 * @throws ApiResponseError -- 404 `document_not_found` for every document a
 *   client may not see: not verified, taken back, the setting off.
 */
export function getPublicDocumentFile(masterId: string, documentId: string): Promise<Blob> {
  return api.request<Blob>('GET', path`/api/v1/masters/${masterId}/documents/${documentId}/file`, {
    blob: true,
    timeoutMs: DOCUMENT_TIMEOUT_MS,
  })
}

/** Delete a draft of mine; what was sent is changed through support (409). */
export function deleteMyDocument(documentId: string): Promise<void> {
  return api.delete(path`/api/v1/masters/me/documents/${documentId}`)
}

/**
 * Withdraw the caller's own PENDING master application (F4).
 * Status flip only -- the account stays a plain role='user'; re-applying
 * afterward works exactly like applying fresh.
 */
export function withdrawMasterApplication(): Promise<void> {
  return api.delete('/api/v1/masters/me/application')
}

/**
 * Claim a one-time master invite (deeplink master_onboarding__<token>).
 * Binds to the caller's own account; consumes the token on success
 * (Batch-INVITE, №258).
 */
export function claimMasterInvite(token: string): Promise<ClaimMasterInviteResponse> {
  return api.post<ClaimMasterInviteResponse>('/api/v1/masters/invite/claim', { token })
}

/**
 * Fetch the current master's profile.
 * Only callable by users with role='master'.
 * F7: response now includes payout field (null if not configured).
 */
export function getMyMasterProfile(): Promise<MasterProfileResponse> {
  return api.get<MasterProfileResponse>('/api/v1/masters/me')
}

/**
 * Submit a method change-request (M3, FLAT). The verified master proposes a
 * new flat method set; it is stored pending admin moderation and does NOT
 * change the live methods until approved. Returns the refreshed profile so
 * the caller sees method_change_request projected. 409 if one is pending.
 *
 * @param proposedMethods - the whole set the master asks for
 * @param comment - what the master tells the admin, up to 1000 characters
 *   (BE-258); a blank one is not sent
 * @param documentId - the education document that goes with it (BE-258), a
 *   draft or one sent before; null -- none
 * @throws ApiResponseError -- 404 `document_not_found`: no such document of mine
 */
export function submitMethodChangeRequest(
  proposedMethods: string[],
  comment = '',
  documentId: string | null = null,
): Promise<MasterProfileResponse> {
  const text = comment.trim()
  return api.post<MasterProfileResponse>('/api/v1/masters/me/method-change-request', {
    proposed_methods: proposedMethods,
    ...(text ? { comment: text } : {}),
    ...(documentId ? { document_id: documentId } : {}),
  })
}

/**
 * Replace the master's languages (E16, freely editable — no moderation).
 * Returns the refreshed profile. Empty array clears the set.
 */
export function updateMasterLanguages(languages: string[]): Promise<MasterProfileResponse> {
  return api.patch<MasterProfileResponse>('/api/v1/masters/me/languages', { languages })
}

/**
 * Set the About text of the master's profile, the one clients read (BE-391, no
 * moderation). The server cuts the edges and stores an empty one as null.
 * Returns the refreshed profile. The person's own About (`PATCH /users/me`)
 * is another field.
 */
export function updateMasterBio(bio: string): Promise<MasterProfileResponse> {
  return api.patch<MasterProfileResponse>('/api/v1/masters/me/bio', { bio })
}

/**
 * Set the master's name -- the one his practices, notifications and students'
 * chats carry (BE-127, no moderation). The server cuts the edges and refuses
 * an empty one. Returns the refreshed profile. The account's name
 * (`PATCH /users/me`) is another field.
 */
export function updateMasterDisplayName(displayName: string): Promise<MasterProfileResponse> {
  return api.patch<MasterProfileResponse>('/api/v1/masters/me/display-name', {
    display_name: displayName,
  })
}

/**
 * Set the master's gender (BE-393, freely editable — no moderation). There is
 * no clearing it. Returns the refreshed profile.
 */
export function updateMasterGender(
  gender: NonNullable<MasterProfileResponse['gender']>,
): Promise<MasterProfileResponse> {
  return api.patch<MasterProfileResponse>('/api/v1/masters/me/gender', { gender })
}

/**
 * Replace the shown part of the master's topics (BE-314, freely editable — no
 * moderation); the hidden ones he holds stay. Returns the refreshed profile.
 *
 * @throws ApiResponseError -- 422 `topic_unavailable` for a topic hidden since
 *   the list was read, 422 `topics_required` for none where the instance asks
 *   for topics.
 */
export function updateMasterTopics(topicIds: string[]): Promise<MasterProfileResponse> {
  return api.patch<MasterProfileResponse>('/api/v1/masters/me/topics', { topic_ids: topicIds })
}

/**
 * Fetch a verified master's PUBLIC profile (S-4).
 * Callable by any authenticated user. Only verified masters resolve;
 * pending / rejected / non-master ids return 404. Carries no financial
 * or contact data -- safe public subset + practices_count / reviews_count.
 */
export function getPublicMaster(userId: string): Promise<MasterPublicResponse> {
  return api.get<MasterPublicResponse>(path`/api/v1/masters/${userId}`)
}

/**
 * Fetch paginated list of practices owned by the current master.
 * Only callable by users with role='master'.
 *
 * bucket (T22-3/T22-5, PROMPT №561): "upcoming" (draft/scheduled/live, nearest
 * first) or "past" (completed, most-recent first) -- the server now owns both
 * the filter and the ordering per tab, replacing the old single futures-first
 * cursor the client used to split and re-sort itself.
 */
export function getMyPractices(
  bucket: 'upcoming' | 'past',
  limit = 20,
  offset = 0,
): Promise<PaginatedPracticesResponse> {
  const query = buildQuery({ bucket, limit, offset })
  return api.get<PaginatedPracticesResponse>(`/api/v1/masters/me/practices${query}`)
}

// =============================================================================
// F7: Finance endpoints
// =============================================================================

/**
 * Update master's payout details (bank transfer, PayPal, Revolut).
 *
 * @param body - `details` is freeform -- depends on method:
 *   `bank_transfer -> { iban, bank_name?, account_holder?, swift? }`
 *   `paypal        -> { email }`
 *   `revolut       -> { tag? } or { phone? }`
 *   `card          -> { card_number, account_holder? }`
 *
 * @returns The stored PayoutDetails on success.
 */
export function updatePayoutDetails(body: PayoutDetails): Promise<PayoutDetails> {
  return api.patch<PayoutDetails>('/api/v1/masters/me/payout', body)
}

/**
 * Clear the master's configured payout method (M3). Idempotent server-side
 * (204 even when nothing is configured). The profile's `payout` then reads
 * null — the caller updates its local profile state.
 */
export function deletePayout(): Promise<void> {
  return api.delete('/api/v1/masters/me/payout')
}

/**
 * Create a withdrawal request. Resolves with the request: a new one (201), or
 * the one this key made before (200), as it stands now.
 *
 * @param amount_cents - Freezes amount_cents from available balance until
 *   admin decision. The minimum is the profile's min_withdrawal_cents.
 * @param idempotencyKey - One key per attempt (createAttemptKeys): a retry
 *   after a lost answer passes it again, so the money is asked for once.
 *
 * @throws ApiResponseError -- 400 when payout details are not configured
 *   first; 409 `idempotency_conflict` when the key asked for another amount
 *   before.
 */
export function createWithdrawal(
  amount_cents: number,
  idempotencyKey: string,
): Promise<WithdrawalResponse> {
  return postIdempotent<WithdrawalResponse>(
    '/api/v1/masters/me/withdraw',
    { amount_cents },
    idempotencyKey,
  )
}

/**
 * Fetch paginated list of my withdrawal requests (newest first).
 * Only callable by users with role='master'.
 */
export function getMyWithdrawals(limit = 20, offset = 0): Promise<PaginatedWithdrawalsResponse> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedWithdrawalsResponse>(`/api/v1/masters/me/withdrawals${query}`)
}

// =============================================================================
// E5: Students / CRM endpoints
//   GET /api/v1/masters/me/students       -- paginated list (needs_attention)
//   GET /api/v1/masters/me/students/{id}  -- per-student aggregate
// =============================================================================

/**
 * Fetch one page of the master's students — everyone who attended their
 * practices. The screens read every page (utils/readAllPages.ts) and search
 * client-side over them. Only callable by users with role='master'. A
 * `signal` lets the caller drop a read it no longer needs (the request is
 * then not shared).
 */
export function getStudents(
  limit = 50,
  offset = 0,
  signal?: AbortSignal,
): Promise<PaginatedStudentsResponse> {
  const url = `/api/v1/masters/me/students${buildQuery({ limit, offset })}`
  return signal
    ? api.request<PaginatedStudentsResponse>('GET', url, { signal })
    : api.get<PaginatedStudentsResponse>(url)
}

/** `POST /api/v1/masters/me/students/invite` (BE-370) -- the master's one
 *  reusable link into his students: made on the first call, the same url after. */
export function getStudentInvite(): Promise<StudentInviteResponse> {
  return api.post<StudentInviteResponse>('/api/v1/masters/me/students/invite')
}

/** `POST /api/v1/masters/me/students/invite/reset` (BE-370) -- a new link; the
 *  old one stops working, people who already came by it stay. */
export function resetStudentInvite(): Promise<StudentInviteResponse> {
  return api.post<StudentInviteResponse>('/api/v1/masters/me/students/invite/reset')
}

/**
 * `POST /api/v1/masters/students/join` (BE-370) -- become a student of the
 * master whose link carries `token`. Any signed-in person; the same answer on a
 * repeat.
 *
 * @throws ApiResponseError -- 404 for a link that does not work, 403 when the
 *   master has restricted the person, 409 `own_invite` for the master himself.
 */
export function joinStudentInvite(token: string): Promise<JoinStudentInviteResponse> {
  return api.post<JoinStudentInviteResponse>('/api/v1/masters/students/join', { token })
}

/**
 * Fetch one student's aggregate (practices_count, hours, satisfaction_pct,
 * recent check-ins and feedbacks) over THIS master's practices, and whether the
 * student can be added to one of the master's groups (`can_add_to_group`, BE-185).
 * Note: the response carries no name/avatar — the calling list passes those.
 */
export function getStudent(id: string): Promise<StudentDetailResponse> {
  return api.get<StudentDetailResponse>(path`/api/v1/masters/me/students/${id}`)
}

// =============================================================================
// E2: Finance — income (by period) + transaction feed
//   GET /api/v1/masters/me/income?period=week|month  -- gross booked turnover
//   GET /api/v1/masters/me/transactions              -- paginated ledger feed
// =============================================================================

/**
 * Fetch the master's gross booked turnover for the current calendar period
 * plus the previous-period total and the signed delta_pct (null when the
 * previous period had no net-positive turnover).
 */
export function getIncome(period: MasterAnalyticsPeriod = 'week'): Promise<IncomeResponse> {
  const query = buildQuery({ period })
  return api.get<IncomeResponse>(`/api/v1/masters/me/income${query}`)
}

/**
 * Fetch the master's transaction feed (title-tagged master_ledger rows,
 * newest first). amount_cents is signed: + sale, − commission/refund.
 */
export function getTransactions(limit = 20, offset = 0): Promise<PaginatedTransactionsResponse> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedTransactionsResponse>(`/api/v1/masters/me/transactions${query}`)
}

/**
 * The price a new paid practice starts with in its form (BE-344): the admin's
 * default, holding on the instance's today. `amount_cents` is null when none
 * holds, and 0 when the admin switched the starting value off. Closed with the
 * option `payments` (404); verified masters only, others get 403.
 */
export function getDefaultPracticePrice(): Promise<DefaultPracticePriceResponse> {
  return api.get<DefaultPracticePriceResponse>('/api/v1/masters/me/default-practice-price')
}

// =============================================================================
// E7: Period-scoped dashboard stats
//   GET /api/v1/masters/me/stats?period=week|month|quarter
//   (`quarter` went live with BE-28's third calendar period; the dashboard
//   toggle offers all three -- see MasterDashboardView PERIOD_OPTIONS)
// =============================================================================

/**
 * Fetch the master's period-scoped dashboard stats: practices_count and
 * participants_count for the selected calendar period, each with a signed
 * *_delta_pct vs the previous period (null when the previous period was
 * non-positive). income_cents is also returned but rendered on Finance /
 * Analytics, not the dashboard.
 */
export function getMasterStats(
  period: 'week' | 'month' | 'quarter' = 'week',
): Promise<MasterStatsResponse> {
  const query = buildQuery({ period })
  return api.get<MasterStatsResponse>(`/api/v1/masters/me/stats${query}`)
}

// =============================================================================
// #3: Cross-practice named reviews feed
//   GET /api/v1/masters/me/reviews
// =============================================================================

/**
 * Fetch the master's cross-practice named reviews feed (newest first). Each
 * item carries the reviewer name/avatar, the rating bucket, the comment, and
 * the practice_title the review belongs to.
 *
 * `period` (BE-228) keeps the reviews of the practices of the master's own
 * calendar period -- the same window and practices as `getMasterAnalytics`.
 * `total` of the answer counts the whole narrowed feed. Leave `limit` out and
 * the server picks the page: 20 without a period, the largest page (100) with
 * one.
 */
export function getMasterReviews(
  limit?: number,
  offset = 0,
  attention = false,
  period?: MasterAnalyticsPeriod,
): Promise<PaginatedMasterReviewsResponse> {
  // attention=true narrows the feed to ratings 1-4 (zones bad and low,
  // BE-77) server-side (E1) so the needs-attention block
  // (i18n:masterScreens.analytics.sections.attention) sees a full page of
  // them, not only those that fall in the first mixed page.
  const query = buildQuery({ limit, offset, attention: attention || undefined, period })
  return api.get<PaginatedMasterReviewsResponse>(`/api/v1/masters/me/reviews${query}`)
}

// =============================================================================
// Analytics for one calendar period (BE-34, BE-222)
// =============================================================================

/** The analytics slider's vocabulary -- the three values core/periods.py bounds server-side. */
export type MasterAnalyticsPeriod = 'week' | 'month' | 'quarter'

/** The signed-in master's analytics for one calendar period (their own timezone). */
export function getMasterAnalytics(
  period: MasterAnalyticsPeriod = 'week',
): Promise<MasterAnalyticsResponse> {
  const query = buildQuery({ period })
  return api.get<MasterAnalyticsResponse>(`/api/v1/masters/me/analytics${query}`)
}
