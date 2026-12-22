// =============================================================================
// VELO Frontend -- an admin acting for a master on a practice (FE-492, BE-398)
// =============================================================================
//
// The admin's routes of a master's practice (backend
// admin/practices/router.py): the read of its whole record (BE-404), edit, the
// preview of a narrower audience, cancel, delete a draft, the price (BE-346),
// the master's students a personal practice picks from, and the master's
// groups an audience of groups picks from (BE-404). Only the web console calls
// them: the module stays out of api/admin.ts, which other chunks of the app
// import.
//
// Every act refuses the admin's own practice (400 admin_own_practice): he acts
// on it in his master mode, on the master's path. The read answers it.
// =============================================================================

import { api } from '@/api/client'
import { path } from '@/api/path'
import { buildQuery } from '@/api/utils'
import type {
  AdminUpdatePracticeRequest,
  AudiencePreviewRequest,
  AudiencePreviewResponse,
  GroupListResponse,
  PaginatedStudentsResponse,
  PracticePriceResponse,
  PracticeResponse,
  SetPracticePriceRequest,
} from '@/api/types'

/**
 * `GET /admin/practices/{id}/record` (BE-404): the whole practice as an admin's
 * edit, cancel and delete need it -- every stored field and the real status
 * (`GET /admin/practices/{id}` carries neither: its status is only upcoming or
 * past), for any audience and for a draft, with the addressee's name of a
 * personal one. A read: the backend writes nothing and takes no lock.
 *
 * @throws ApiResponseError 404 when the practice does not exist or is deleted
 */
export function getAdminPracticeRecord(practiceId: string): Promise<PracticeResponse> {
  return api.get<PracticeResponse>(path`/api/v1/admin/practices/${practiceId}/record`)
}

/**
 * `PATCH /admin/practices/{id}`: the master's edit done by an admin. Only the
 * fields sent change; the status, the price and the service kind are not of
 * this body (422). The master is told when the edit wrote something.
 *
 * @throws ApiResponseError 400 `admin_own_practice` and the master's own
 *   refusals (audience, capacity below the booked, direction not confirmed);
 *   409 `addressee_locked`
 */
export function editPracticeForMaster(
  practiceId: string,
  body: AdminUpdatePracticeRequest,
): Promise<PracticeResponse> {
  return api.patch<PracticeResponse>(path`/api/v1/admin/practices/${practiceId}`, body)
}

/** `POST /admin/practices/{id}/audience-preview`: how many bookers a new audience leaves out. */
export function previewAudienceForMaster(
  practiceId: string,
  body: AudiencePreviewRequest,
): Promise<AudiencePreviewResponse> {
  return api.post<AudiencePreviewResponse>(
    path`/api/v1/admin/practices/${practiceId}/audience-preview`,
    body,
  )
}

/**
 * `POST /admin/practices/{id}/cancel`: the master's cancellation with the same
 * refunds and the same words to the participants; the master is told.
 *
 * @param scope - for a series: this occurrence, or this and every later one
 */
export function cancelPracticeForMaster(
  practiceId: string,
  scope: 'this' | 'this_and_future',
): Promise<PracticeResponse> {
  return api.post<PracticeResponse>(path`/api/v1/admin/practices/${practiceId}/cancel`, { scope })
}

/** `DELETE /admin/practices/{id}`: delete a master's draft; the master is told. */
export function deletePracticeForMaster(practiceId: string): Promise<void> {
  return api.delete(path`/api/v1/admin/practices/${practiceId}`)
}

/**
 * `PATCH /admin/practices/{id}/price` (BE-346): free or paid and the amount;
 * the master is told.
 *
 * @throws ApiResponseError 400 with an active booking, 409 `payments_unavailable`
 */
export function setPracticePriceForMaster(
  practiceId: string,
  body: SetPracticePriceRequest,
): Promise<PracticePriceResponse> {
  return api.patch<PracticePriceResponse>(path`/api/v1/admin/practices/${practiceId}/price`, body)
}

/**
 * `GET /admin/masters/{id}/groups` (BE-404): the master's groups, the list the
 * master sees (`GET /masters/me/groups`) -- the students, the master's own
 * groups, the deleted ones last. The practice names its groups by name only
 * (`audience_group_names`), and a master's own group may be called like a
 * virtual one: match a name against the `kind === 'custom'` items alone.
 *
 * @throws ApiResponseError 404 `master_not_found` (not a verified master)
 */
export function getMasterGroupsForAdmin(masterId: string): Promise<GroupListResponse> {
  return api.get<GroupListResponse>(path`/api/v1/admin/masters/${masterId}/groups`)
}

/**
 * `GET /admin/masters/{id}/students`: one page of the master's students, the
 * list the master sees. A `signal` lets the caller drop the read.
 *
 * @throws ApiResponseError 404 `master_not_found` (not a verified master)
 */
export function getMasterStudentsForAdmin(
  masterId: string,
  limit: number,
  offset: number,
  signal?: AbortSignal,
): Promise<PaginatedStudentsResponse> {
  const url = path`/api/v1/admin/masters/${masterId}/students` + buildQuery({ limit, offset })
  return signal
    ? api.request<PaginatedStudentsResponse>('GET', url, { signal })
    : api.get<PaginatedStudentsResponse>(url)
}
