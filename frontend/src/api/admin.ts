// =============================================================================
// VELO Frontend -- Admin API (Phase F8, updated F8-fix S-5)
// =============================================================================
//
// Typed wrappers for all admin endpoints.
// All types live in api/types.ts (S-5: consistent with project convention).
//
// ENDPOINTS:
//   GET  /api/v1/admin/stats
//   GET  /api/v1/admin/stats/overview        -- period-scoped growth + deltas (E7)
//   GET  /api/v1/admin/masters/pending
//   GET  /api/v1/admin/masters/list          -- search, direction, school (BE-254)
//   GET  /api/v1/admin/masters/counts        -- its tabs under the filters
//   GET  /api/v1/admin/masters/{id}          -- single master (W-1 fix)
//   POST /api/v1/admin/masters/{id}/verify
//   POST /api/v1/admin/masters/{id}/reject
//   GET  /api/v1/admin/reports
//   GET  /api/v1/admin/reports/{id}          -- single report (W-2 fix)
//   POST /api/v1/admin/reports/{id}/resolve
//   POST /api/v1/admin/reports/{id}/dismiss
//   GET  /api/v1/admin/metrics/check-in     -- engagement metric (E9)
//   GET  /api/v1/admin/metrics/feedback     -- engagement metric (E9)
//   GET  /api/v1/admin/metrics/return       -- engagement metric (E9)
//   GET  /api/v1/admin/participants         -- global participants list (E1)
//   GET  /api/v1/admin/users                 -- search, registration (BE-254)
//   GET  /api/v1/admin/users/counts          -- its tabs under the filters
//   GET  /api/v1/admin/practices            -- global practices list (E9)
//   GET  /api/v1/admin/practices/counts      -- its tabs under the filters
//   GET  /api/v1/admin/practices/{id}       -- practice detail + roster (E9)
//   GET  /api/v1/admin/practices/{id}/attendance -- the meeting's attendance,
//                                              Zoom's unmatched bucket (T21-1,
//                                              PROMPT №541; BE-401: meet too)
//   PATCH /api/v1/admin/bookings/{id}/outcome -- an admin's correction of a
//                                              session's outcome (BE-245)
//   POST /api/v1/admin/practices             -- a practice for a verified
//                                              master (BE-373, FE-451)
//   POST /api/v1/admin/masters/{id}/students-invite -- the master's link into
//                                              his students (BE-373)
//   POST /api/v1/admin/masters/{id}/documents -- an education document put on
//                                              the card or in another's place
//                                              (BE-137, FE-406)
//   GET  /api/v1/admin/masters/{id}/documents/{id}/file
//   PUT  /api/v1/admin/masters/{id}/documents/{id}/verified
//   DELETE /api/v1/admin/masters/{id}/documents/{id}
// =============================================================================

import { api } from '@/api/client'
import { documentForm, DOCUMENT_TIMEOUT_MS, type DocumentCaption } from '@/api/masters'
import { buildQuery } from '@/api/utils'
import {
  NO_MASTER_FILTERS,
  NO_PRACTICE_FILTERS,
  NO_USER_FILTERS,
  masterFilterParams,
  practiceFilterParams,
  userFilterParams,
  type MasterFilters,
  type PracticeFilters,
  type UserFilters,
} from '@/api/adminListFilters'
import type {
  AdminMasterCounts,
  AdminMasterInvite,
  AdminMasterInvitesPage,
  AdminPracticeCounts,
  AdminUserCounts,
  AdminStatsResponse,
  AdminStatsOverviewResponse,
  PaginatedMastersResponse,
  AdminMasterActionResponse,
  PaginatedMethodChangeRequestsResponse,
  MethodChangeActionResponse,
  AdminReportResponse,
  PaginatedReportsResponse,
  ReportStatusFilter,
  ReportTargetTypeFilter,
  AdminWithdrawalResponse,
  PaginatedAdminWithdrawalsResponse,
  WithdrawalStatus,
  CheckinMetricResponse,
  FeedbackMetricResponse,
  ReturnMetricResponse,
  PaginatedAdminPracticesResponse,
  AdminPracticeDetailResponse,
  CorrectOutcomeRequest,
  CorrectOutcomeResponse,
  InviteMasterResponse,
  PaginatedUsersResponse,
  AdminMasterDetail,
  AdminMasterDocumentResponse,
  AdminMasterProfileUpdate,
  AdminCreatePracticeRequest,
  AdminSchoolListItem,
  PaginatedAdminSchoolsResponse,
  PracticeResponse,
  StudentInviteResponse,
  MasterSchoolRightResponse,
  RevokeMasterAdvisory,
  PromoResponse,
  CreateCompanyPromoRequest,
} from '@/api/types'
// T5: AdminPromoResponse/AdminPaginatedPromosResponse are natively in
// generated.ts as of the b56944d regen -- imported directly from there
// (not api/types), same convention taxonomy.ts uses for its generated
// types. Field-checked against the hand-written stand-in this replaced:
// identical shape, nothing kept back.
import type { AdminPromoResponse, AdminPaginatedPromosResponse } from '@/api/generated'
// T21-1: AdminAttendanceResponse (+ its nested types) are natively in
// generated.ts as of the 9e1a309 regen -- same T5 convention as the promo
// types above, imported directly rather than via api/types.
import type { AdminAttendanceResponse } from '@/api/generated'

export type { AdminPromoResponse, AdminPaginatedPromosResponse }
export type { AdminAttendanceResponse }

/** Promo issuer filter for the admin promo list: company-wide or master promos. */
export type AdminPromoTypeFilter = 'company' | 'master'

// Re-export for views that import from api/admin.ts directly.
export type {
  AdminStatsResponse,
  AdminStatsOverviewResponse,
  AdminMasterListItem,
  AdminMasterDetail,
  AdminMasterProfileUpdate,
  AdminCreatePracticeRequest,
  AdminSchoolListItem,
  PracticeResponse,
  StudentInviteResponse,
  PaginatedMastersResponse,
  AdminMasterActionResponse,
  RevokeMasterAdvisory,
  PaginatedUsersResponse,
  AdminUserListItem,
  UserResponse,
  AdminMethodChangeItem,
  PaginatedMethodChangeRequestsResponse,
  MethodChangeActionResponse,
  AdminReportResponse,
  PaginatedReportsResponse,
  ReportStatusFilter,
  ReportTargetTypeFilter,
  AdminWithdrawalResponse,
  PaginatedAdminWithdrawalsResponse,
  WithdrawalStatus,
  PayoutDetails,
} from '@/api/types'
import { path } from '@/api/path'
import type { ReportReasonCode } from '@/utils/reportReasons'

// ============================================================================
// Stats
// ============================================================================

/** Fetch the cumulative admin counters that feed the shell and tab badges (GET /api/v1/admin/stats). */
export function getAdminStats(): Promise<AdminStatsResponse> {
  return api.get<AdminStatsResponse>('/api/v1/admin/stats')
}

/**
 * Period-scoped platform overview (E7): growth counts + percent deltas
 * + engagement rates for one calendar period. `offset` steps the window by whole
 * periods (0 = current, -1 = previous week/month, +1 = next) for the dashboard
 * stepper. Deltas are always vs the period immediately before the navigated one.
 */
export function getAdminStatsOverview(
  period: 'week' | 'month',
  offset = 0,
): Promise<AdminStatsOverviewResponse> {
  const query = buildQuery({ period, offset })
  return api.get<AdminStatsOverviewResponse>(`/api/v1/admin/stats/overview${query}`)
}

// ============================================================================
// Masters
// ============================================================================

/** List masters of one verification status that match the filters, paginated. */
export function getMastersList(
  status?: 'pending' | 'verified' | 'rejected',
  limit = 100,
  offset = 0,
  filters: MasterFilters = NO_MASTER_FILTERS,
): Promise<PaginatedMastersResponse> {
  const query = buildQuery({ limit, offset, status, ...masterFilterParams(filters) })
  return api.get<PaginatedMastersResponse>(`/api/v1/admin/masters/list${query}`)
}

/**
 * How many masters match the filters, per status. `all` holds the suspended
 * and the withdrawn too, so it is not the sum of the rest.
 */
export function getMastersCounts(filters: MasterFilters): Promise<AdminMasterCounts> {
  const query = buildQuery(masterFilterParams(filters))
  return api.get<AdminMasterCounts>(`/api/v1/admin/masters/counts${query}`)
}

// ============================================================================
// Users (all-users list + explicit make-master, PROMPT №292)
// ============================================================================

/**
 * List all users (any role) that match the filters, optionally only the active
 * or only the inactive ones. Limit clamped to the backend cap (le=100).
 */
export function getUsersList(
  role?: 'user' | 'master' | 'admin',
  limit = 100,
  offset = 0,
  isActive?: boolean,
  filters: UserFilters = NO_USER_FILTERS,
): Promise<PaginatedUsersResponse> {
  const query = buildQuery({
    limit,
    offset,
    role,
    is_active: isActive,
    ...userFilterParams(filters),
  })
  return api.get<PaginatedUsersResponse>(`/api/v1/admin/users${query}`)
}

/** How many users match the filters, per role. */
export function getUsersCounts(
  isActive: boolean | undefined,
  filters: UserFilters,
): Promise<AdminUserCounts> {
  const query = buildQuery({ is_active: isActive, ...userFilterParams(filters) })
  return api.get<AdminUserCounts>(`/api/v1/admin/users/counts${query}`)
}

/**
 * Explicitly promote a user to master (creates a verified MasterProfile if
 * missing). 409 already_master if they are already a master. Distinct from the
 * application-approval verify path.
 */
export function makeMaster(userId: string): Promise<AdminMasterActionResponse> {
  return api.post<AdminMasterActionResponse>(path`/api/v1/admin/users/${userId}/make-master`, {})
}

/**
 * Fetch a single master by user_id (the console's master card).
 */
export function getMasterById(userId: string): Promise<AdminMasterDetail> {
  return api.get<AdminMasterDetail>(path`/api/v1/admin/masters/${userId}`)
}

/**
 * Admin edits a master's methods during review (T3). Overwrites the flat method
 * list (min 1). Distinct from the master's own method-change request (M3).
 */
export function editMasterMethods(
  userId: string,
  methods: string[],
): Promise<AdminMasterActionResponse> {
  return api.patch<AdminMasterActionResponse>(path`/api/v1/admin/masters/${userId}/methods`, {
    methods,
  })
}

/**
 * Admin edits any master-authored profile field (batch H). Partial update:
 * only the keys present in `body` are applied — to both MasterProfile.data.profile
 * (display_name / bio / email / phone / methods / experience_years /
 * languages) and the User account name (first_name / last_name).
 * Works on a master in ANY status.
 */
export function editMasterProfile(
  userId: string,
  body: AdminMasterProfileUpdate,
): Promise<AdminMasterActionResponse> {
  return api.patch<AdminMasterActionResponse>(path`/api/v1/admin/masters/${userId}/profile`, body)
}

/**
 * Verify a pending master application. promote (PROMPT №505, mirrors
 * approveMethodChange below): optional custom method labels to add to the
 * taxonomy catalog -- absent/empty posts the same bare `{}` every existing
 * caller already sends, so nothing else changes.
 *
 * canCreateSchools (BE-18): may the freshly-verified master FOUND
 * schools? Sent only when true -- absent/false writes nothing at all on the
 * backend, and the right can be granted or taken back later through
 * setMasterSchoolRight without a second verification.
 */
export function verifyMaster(
  userId: string,
  promote?: string[],
  masterOnly?: string[],
  canCreateSchools?: boolean,
): Promise<AdminMasterActionResponse> {
  const body: { promote?: string[]; master_only?: string[]; can_create_schools?: boolean } = {}
  if (promote && promote.length) body.promote = promote
  if (masterOnly && masterOnly.length) body.master_only = masterOnly
  if (canCreateSchools) body.can_create_schools = true
  return api.post<AdminMasterActionResponse>(path`/api/v1/admin/masters/${userId}/verify`, body)
}

/**
 * `PATCH /admin/masters/{user_id}/can-create-schools` -- grant or take back a
 * verified master's right to found schools (BE-18). ONE toggle, not a
 * grant/revoke pair: the thing is a single boolean and both directions are
 * the same idempotent write. Separate from verify because a master verified
 * yesterday is exactly who this is for. Revoking closes NEW schools only --
 * what this master already owns keeps living (that lever is revokeMaster).
 */
export function setMasterSchoolRight(
  userId: string,
  canCreateSchools: boolean,
): Promise<MasterSchoolRightResponse> {
  return api.patch<MasterSchoolRightResponse>(
    path`/api/v1/admin/masters/${userId}/can-create-schools`,
    {
      can_create_schools: canCreateSchools,
    },
  )
}

/** Reject a pending master application with a reason. */
export function rejectMaster(userId: string, reason: string): Promise<AdminMasterActionResponse> {
  return api.post<AdminMasterActionResponse>(path`/api/v1/admin/masters/${userId}/reject`, {
    reason,
  })
}

/**
 * Advisory signals shown in the revoke confirm dialog (A1, read-only): future
 * scheduled/live practices, balance, pending withdrawals — WARN-not-block.
 */
export function getRevokePreview(userId: string): Promise<RevokeMasterAdvisory> {
  return api.get<RevokeMasterAdvisory>(path`/api/v1/admin/masters/${userId}/revoke-preview`)
}

/**
 * Revoke a master's capability (A1, operator B): `role -> user` + profile
 * soft-frozen (status=suspended, is_accepting=false); all data preserved.
 * Re-grant via makeMaster (i18n:adminScreens.adminUsers.makeMaster). Never
 * blocks on the advisory.
 */
export function revokeMaster(userId: string): Promise<RevokeMasterAdvisory> {
  return api.post<RevokeMasterAdvisory>(path`/api/v1/admin/masters/${userId}/revoke`)
}

/**
 * Issue a generic one-time master invite link (Batch-INVITE). No target: the
 * link works for any authenticated opener until the first claim burns it.
 * 503 bot_url_not_configured if telegram_bot_url is unset on the server.
 */
export function inviteMaster(): Promise<InviteMasterResponse> {
  return api.post<InviteMasterResponse>('/api/v1/admin/masters/invite', {})
}

/** One page of the issued master invite links, in any state, newest first (BE-298). */
export function getMasterInvites(limit = 20, offset = 0): Promise<AdminMasterInvitesPage> {
  const query = buildQuery({ limit, offset })
  return api.get<AdminMasterInvitesPage>(`/api/v1/admin/masters/invites${query}`)
}

/**
 * Switch an active invite link off (BE-298). 409 `invite_closed` -- it was
 * used, revoked or ran out already; 404 `invite_not_found`.
 */
export function revokeMasterInvite(inviteId: string): Promise<AdminMasterInvite> {
  return api.post<AdminMasterInvite>(path`/api/v1/admin/masters/invites/${inviteId}/revoke`)
}

/**
 * Create a practice for a master (BE-373): the master's own create body plus
 * `master_id`; born published, one message to the master. A repeat within the
 * dedup window returns that practice with `deduplicated: true` -- a draft of
 * the master's included.
 *
 * @throws ApiResponseError 400 `admin_own_practice`,
 *   `curator_cannot_add_occurrence`, `master_not_verified`,
 *   `school_not_usable`, `master_not_in_school`
 */
export function createPracticeForMaster(
  body: AdminCreatePracticeRequest,
): Promise<PracticeResponse> {
  return api.post<PracticeResponse>('/api/v1/admin/practices', body)
}

/**
 * The master's link into his students (BE-373), the one the master gets
 * himself: made if there is none, the same address on a repeat.
 *
 * @throws ApiResponseError 404 `master_not_found` (not a verified master),
 *   503 `bot_url_not_configured`
 */
export function getMasterStudentsLink(masterId: string): Promise<StudentInviteResponse> {
  return api.post<StudentInviteResponse>(path`/api/v1/admin/masters/${masterId}/students-invite`)
}

/**
 * Every active school and company of the platform, page by page. The API names
 * no school a given master belongs to (FE-451): the create form offers all of
 * them and the server refuses one that is not his.
 */
export async function getActiveSchools(): Promise<AdminSchoolListItem[]> {
  const items: AdminSchoolListItem[] = []
  for (;;) {
    const query = buildQuery({ is_active: true, limit: 100, offset: items.length })
    const page = await api.get<PaginatedAdminSchoolsResponse>(`/api/v1/admin/schools${query}`)
    items.push(...page.items)
    if (page.items.length === 0 || items.length >= page.total) return items
  }
}

// ============================================================================
// Method change-requests (M3, FLAT) — master methods moderation
// ============================================================================

/** List masters with a pending method change-request (newest first). */
export function getMethodChangeRequests(
  limit = 20,
  offset = 0,
): Promise<PaginatedMethodChangeRequestsResponse> {
  const query = buildQuery({ limit, offset })
  return api.get<PaginatedMethodChangeRequestsResponse>(
    `/api/v1/admin/masters/method-change-requests${query}`,
  )
}

/** Approve a master's pending method change-request (methods become live).
 *  promote (R5 stage 4, operator decision 3=B): optional custom method
 *  labels to add to the taxonomy catalog. `Omitted/empty -> no catalog write`,
 *  identical to pre-stage-4 behavior. */
export function approveMethodChange(
  userId: string,
  promote?: string[],
  masterOnly?: string[],
): Promise<MethodChangeActionResponse> {
  const body: { promote?: string[]; master_only?: string[] } = {}
  if (promote && promote.length) body.promote = promote
  if (masterOnly && masterOnly.length) body.master_only = masterOnly
  return api.post<MethodChangeActionResponse>(
    path`/api/v1/admin/masters/${userId}/method-change-request/approve`,
    body,
  )
}

/** Reject a master's pending method change-request (with a reason). */
export function rejectMethodChange(
  userId: string,
  reason: string,
): Promise<MethodChangeActionResponse> {
  return api.post<MethodChangeActionResponse>(
    path`/api/v1/admin/masters/${userId}/method-change-request/reject`,
    { reason },
  )
}

// ============================================================================
// Reports
// ============================================================================

/** List moderation reports filtered by status, target type and reason, paginated. */
export function getReports(
  status?: ReportStatusFilter,
  target_type?: ReportTargetTypeFilter,
  limit = 20,
  offset = 0,
  category?: ReportReasonCode,
): Promise<PaginatedReportsResponse> {
  const query = buildQuery({ status, target_type, limit, offset, category })
  return api.get<PaginatedReportsResponse>(`/api/v1/admin/reports${query}`)
}

/**
 * Fetch a single report by id (the console's complaint detail).
 */
export function getReportById(reportId: string): Promise<AdminReportResponse> {
  return api.get<AdminReportResponse>(path`/api/v1/admin/reports/${reportId}`)
}

/** Resolve a moderation report with a resolution note. */
export function resolveReport(
  reportId: string,
  resolutionNote: string,
): Promise<AdminReportResponse> {
  return api.post<AdminReportResponse>(path`/api/v1/admin/reports/${reportId}/resolve`, {
    resolution_note: resolutionNote,
  })
}

/** Dismiss a moderation report, optionally with a note. */
export function dismissReport(
  reportId: string,
  resolutionNote?: string,
): Promise<AdminReportResponse> {
  return api.post<AdminReportResponse>(path`/api/v1/admin/reports/${reportId}/dismiss`, {
    resolution_note: resolutionNote ?? null,
  })
}

// ============================================================================
// Withdrawals (payout approval)
// ============================================================================

/** List master payout withdrawals filtered by status, paginated. */
export function getAdminWithdrawals(
  status?: WithdrawalStatus,
  limit = 20,
  offset = 0,
): Promise<PaginatedAdminWithdrawalsResponse> {
  const query = buildQuery({ limit, offset, status })
  return api.get<PaginatedAdminWithdrawalsResponse>(`/api/v1/admin/withdrawals${query}`)
}

/** Approve a payout withdrawal, optionally with a note. */
export function approveWithdrawal(
  withdrawalId: string,
  note?: string,
): Promise<AdminWithdrawalResponse> {
  return api.post<AdminWithdrawalResponse>(
    path`/api/v1/admin/withdrawals/${withdrawalId}/approve`,
    {
      note: note ?? null,
    },
  )
}

/** Reject a payout withdrawal with a note. */
export function rejectWithdrawal(
  withdrawalId: string,
  note: string,
): Promise<AdminWithdrawalResponse> {
  return api.post<AdminWithdrawalResponse>(path`/api/v1/admin/withdrawals/${withdrawalId}/reject`, {
    note,
  })
}

// ============================================================================
// Engagement metrics (E9). Per-distinct-practice rates (D4/D5), period + offset
// scoped (0 = current, -1 = previous week/month) — same window as the dashboard
// stepper. Omitting the args = current week (drill-in views).
// ============================================================================

/** Check-in engagement rate for one period window (per distinct practice). */
export function getCheckinMetric(
  period: 'week' | 'month' = 'week',
  offset = 0,
): Promise<CheckinMetricResponse> {
  const query = buildQuery({ period, offset })
  return api.get<CheckinMetricResponse>(`/api/v1/admin/metrics/check-in${query}`)
}

/** Feedback engagement rate for one period window (per distinct practice). */
export function getFeedbackMetric(
  period: 'week' | 'month' = 'week',
  offset = 0,
): Promise<FeedbackMetricResponse> {
  const query = buildQuery({ period, offset })
  return api.get<FeedbackMetricResponse>(`/api/v1/admin/metrics/feedback${query}`)
}

/** Return (repeat attendance) engagement rate for one period window. */
export function getReturnMetric(
  period: 'week' | 'month' = 'week',
  offset = 0,
): Promise<ReturnMetricResponse> {
  const query = buildQuery({ period, offset })
  return api.get<ReturnMetricResponse>(`/api/v1/admin/metrics/return${query}`)
}

// ============================================================================
// Oversight: practices (list + detail/roster) (E9)
// ============================================================================

/**
 * Scope filter for the global practices list (backend: ?scope=). `all`,
 * `upcoming` and `past` list the published practices; `draft` (BE-404) lists
 * the drafts of every master only, newest created first, each item's `status`
 * being `"draft"` (elsewhere it is upcoming or past by time).
 */
export type AdminPracticeScope = 'all' | 'upcoming' | 'past' | 'draft'

/** The practices of one scope that match the filters, paginated. */
export function getAdminPractices(
  scope: AdminPracticeScope = 'all',
  limit = 20,
  offset = 0,
  filters: PracticeFilters = NO_PRACTICE_FILTERS,
): Promise<PaginatedAdminPracticesResponse> {
  const query = buildQuery({ scope, limit, offset, ...practiceFilterParams(filters) })
  return api.get<PaginatedAdminPracticesResponse>(`/api/v1/admin/practices${query}`)
}

/** How many practices match the filters, per scope. `all` holds no drafts. */
export function getAdminPracticesCounts(filters: PracticeFilters): Promise<AdminPracticeCounts> {
  const query = buildQuery(practiceFilterParams(filters))
  return api.get<AdminPracticeCounts>(`/api/v1/admin/practices/counts${query}`)
}

/** Practice detail with its roster for the admin oversight view. */
export function getAdminPracticeDetail(id: string): Promise<AdminPracticeDetailResponse> {
  return api.get<AdminPracticeDetailResponse>(path`/api/v1/admin/practices/${id}`)
}

/**
 * Correct the outcome of one booking's session (BE-245): the new outcome and
 * the reason, kept with an audit row. 404 -- no such booking; 409
 * `outcome_not_decided` -- the system has not decided it yet.
 */
export function correctBookingOutcome(
  bookingId: string,
  body: CorrectOutcomeRequest,
): Promise<CorrectOutcomeResponse> {
  return api.patch<CorrectOutcomeResponse>(path`/api/v1/admin/bookings/${bookingId}/outcome`, body)
}

/** T21-1 (PROMPT №541): meeting status, per-booking minutes present, and the
 * unmatched bucket -- schema existed since E21 step G with zero consumers
 * until now (PROMPT №540 audit). BE-401: one route for Zoom and meet (it was
 * .../zoom-attendance); `meeting_platform` says which. */
export function getAdminAttendance(practiceId: string): Promise<AdminAttendanceResponse> {
  return api.get<AdminAttendanceResponse>(path`/api/v1/admin/practices/${practiceId}/attendance`)
}

// ============================================================================
// Promos (T5) -- admin sees + deactivates every master's promos, plus its own
// company-wide ones, and creates a company promo (FE-267).
// ============================================================================

/** Every promo (company-wide and master) for the admin oversight list, paginated. */
export function getAdminPromos(
  type?: AdminPromoTypeFilter,
  isActive?: boolean,
  limit = 20,
  offset = 0,
): Promise<AdminPaginatedPromosResponse> {
  const query = buildQuery({ type, is_active: isActive, limit, offset })
  return api.get<AdminPaginatedPromosResponse>(`/api/v1/admin/promos${query}`)
}

/** Deactivate a promo from the admin oversight list. */
export function deactivateAdminPromo(promoId: string): Promise<PromoResponse> {
  return api.patch<PromoResponse>(path`/api/v1/admin/promos/${promoId}/deactivate`)
}

/** Create a company-wide promo (platform-paid discount; the code is uppercased by the server). */
export function createCompanyPromo(body: CreateCompanyPromoRequest): Promise<PromoResponse> {
  return api.post<PromoResponse>('/api/v1/admin/promos', body)
}

// -- Education documents of a master (FE-406, BE-137) --

/**
 * Put a document on a master's card, or a new file in the place of another
 * one. The new file is always "on review": the check was of the old one.
 *
 * @param replaces - id of the document the new one takes the place of
 */
export function uploadMasterDocument(
  userId: string,
  file: File,
  caption: DocumentCaption,
  replaces?: string,
): Promise<AdminMasterDocumentResponse> {
  const body = documentForm(file, caption)
  if (replaces) body.append('replaces', replaces)
  return api.request<AdminMasterDocumentResponse>(
    'POST',
    path`/api/v1/admin/masters/${userId}/documents`,
    { body, timeoutMs: DOCUMENT_TIMEOUT_MS },
  )
}

/** The file of a master's document. */
export function getMasterDocumentFile(userId: string, documentId: string): Promise<Blob> {
  return api.request<Blob>(
    'GET',
    path`/api/v1/admin/masters/${userId}/documents/${documentId}/file`,
    { blob: true, timeoutMs: DOCUMENT_TIMEOUT_MS },
  )
}

/** Mark a master's document checked, or take the mark back. */
export function setMasterDocumentVerified(
  userId: string,
  documentId: string,
  verified: boolean,
): Promise<AdminMasterDocumentResponse> {
  return api.put<AdminMasterDocumentResponse>(
    path`/api/v1/admin/masters/${userId}/documents/${documentId}/verified`,
    { verified },
  )
}

/** Delete a master's document with its file. */
export function deleteMasterDocument(userId: string, documentId: string): Promise<void> {
  return api.delete(path`/api/v1/admin/masters/${userId}/documents/${documentId}`)
}
