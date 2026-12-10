// =============================================================================
// VELO Frontend -- Service kind API (FE-396, BE-318)
// =============================================================================
//
// A service kind is how a session is sold: a consultation, a webinar, a group
// therapy, a training. The catalog is the instance's own and the admin keeps
// it; a practice carries the `value` of one kind (or none).
//
// GET   /api/v1/service-kinds                          -- the active kinds, for the practice form
// GET   /api/v1/admin/service-kinds                    -- every kind, retired ones too
// POST  /api/v1/admin/service-kinds                    -- add a kind
// PATCH /api/v1/admin/service-kinds/{id}               -- name, order, billing, on / off (no delete)
// PATCH /api/v1/admin/practices/{id}/service-kind      -- the kind of one practice
//
// The types are the backend's own (generated.ts).
// =============================================================================

import { api } from '@/api/client'
import type {
  CreateServiceKindRequest,
  PracticeServiceKindResponse,
  ServiceKindListResponse,
  ServiceKindResponse,
  SetPracticeServiceKindRequest,
  UpdateServiceKindRequest,
} from '@/api/generated'
import { path } from '@/api/path'

export type {
  CreateServiceKindRequest,
  PracticeServiceKindResponse,
  ServiceKindListResponse,
  ServiceKindResponse,
  UpdateServiceKindRequest,
}

/** The kinds a practice may take now (active rows). An empty list: the instance has none, a practice carries none. */
export function getActiveServiceKinds(): Promise<ServiceKindListResponse> {
  return api.get<ServiceKindListResponse>('/api/v1/service-kinds')
}

/** The whole catalog, retired kinds included (the console's editor). */
export function getAdminServiceKinds(): Promise<ServiceKindListResponse> {
  return api.get<ServiceKindListResponse>('/api/v1/admin/service-kinds')
}

/** Add a kind. A `value` already in the catalog (retired or not) is a 400 `service_kind_exists`. */
export function createServiceKind(body: CreateServiceKindRequest): Promise<ServiceKindResponse> {
  return api.post<ServiceKindResponse>('/api/v1/admin/service-kinds', body)
}

/**
 * Rename, reorder, switch off or on, change the billing. The `value` is never
 * edited; a field sent as null is a 422. `billed_per_event` of a kind a
 * practice holds is a 409 `service_kind_in_use`, and nothing of the PATCH is
 * applied.
 */
export function updateServiceKind(
  id: string,
  body: UpdateServiceKindRequest,
): Promise<ServiceKindResponse> {
  return api.patch<ServiceKindResponse>(path`/api/v1/admin/service-kinds/${id}`, body)
}

/**
 * Set the kind of one practice.
 *
 * @param practiceId - the practice
 * @param serviceKind - the kind's `value`; null is "no kind", which the backend
 *   refuses while the catalog has an active kind (400 `service_kind_required`)
 */
export function setPracticeServiceKind(
  practiceId: string,
  serviceKind: string | null,
): Promise<PracticeServiceKindResponse> {
  const body: SetPracticeServiceKindRequest = { service_kind: serviceKind }
  return api.patch<PracticeServiceKindResponse>(
    path`/api/v1/admin/practices/${practiceId}/service-kind`,
    body,
  )
}
