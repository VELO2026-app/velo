// =============================================================================
// VELO Frontend -- Taxonomy API (R5 stage 3a/3b/3c)
// =============================================================================
//
// GET /api/v1/taxonomy -- active-only direction/style catalog, any
// authenticated user (not admin-gated). Backs MethodTaxonomyPicker's DB-
// sourced options (R5 stage 3b), with the hardcoded practiceOptions.ts
// consts kept as the offline/error fallback.
//
// GET/POST/PATCH /api/v1/admin/taxonomy/* -- admin CRUD (R5 stage 3c),
// backs the console's catalog editor.
//
// Types sourced from generated.ts, re-exported under the item names existing
// consumers already import. The admin's answer carries the usage counts on top
// of the public one (BE-261), so its items have types of their own.
// =============================================================================

import { api } from '@/api/client'
import type {
  AdminTaxonomyDirectionResponse,
  AdminTaxonomyListResponse,
  AdminTaxonomyStyleResponse,
  UpdateDirectionRequest,
  TaxonomyDirectionResponse,
  TaxonomyStyleResponse,
  TaxonomyListResponse,
  CreateDirectionRequest,
  CreateStyleRequest,
  UpdateTaxonomyItemRequest,
} from '@/api/generated'
import { path } from '@/api/path'

/** One style row of the method taxonomy catalog, under its consumer-facing name. */
export type TaxonomyStyleItem = TaxonomyStyleResponse
/** One direction row of the method taxonomy catalog, under its consumer-facing name. */
export type TaxonomyDirectionItem = TaxonomyDirectionResponse
/** One style row of the admin's catalog: with its usage. */
export type AdminTaxonomyStyleItem = AdminTaxonomyStyleResponse
/** One direction row of the admin's catalog: with its usage. */
export type AdminTaxonomyDirectionItem = AdminTaxonomyDirectionResponse
export type {
  TaxonomyListResponse,
  CreateDirectionRequest,
  CreateStyleRequest,
  UpdateDirectionRequest,
  UpdateTaxonomyItemRequest,
}

/** Active-only catalog (is_active=true). Throws (ApiResponseError) on
 *  failure -- callers that need an offline fallback must catch. */
export function getActiveTaxonomy(): Promise<TaxonomyListResponse> {
  return api.get<TaxonomyListResponse>('/api/v1/taxonomy')
}

// -----------------------------------------------------------------------
// Admin CRUD (R5 stage 3c) -- admin-only, includes inactive rows.
// -----------------------------------------------------------------------

/** Full catalog, inactive rows and usage counts included (admin management view). */
export function getFullTaxonomy(): Promise<AdminTaxonomyListResponse> {
  return api.get<AdminTaxonomyListResponse>('/api/v1/admin/taxonomy')
}

/** Create a taxonomy direction (admin catalog management). */
export function createTaxonomyDirection(
  body: CreateDirectionRequest,
): Promise<TaxonomyDirectionItem> {
  return api.post<TaxonomyDirectionItem>('/api/v1/admin/taxonomy/directions', body)
}

/** Update a taxonomy direction (admin catalog management); an empty description clears it. */
export function updateTaxonomyDirection(
  directionId: string,
  body: UpdateDirectionRequest,
): Promise<TaxonomyDirectionItem> {
  return api.patch<TaxonomyDirectionItem>(
    path`/api/v1/admin/taxonomy/directions/${directionId}`,
    body,
  )
}

/** Create a style under one taxonomy direction (admin catalog management). */
export function createTaxonomyStyle(
  directionId: string,
  body: CreateStyleRequest,
): Promise<TaxonomyStyleItem> {
  return api.post<TaxonomyStyleItem>(
    path`/api/v1/admin/taxonomy/directions/${directionId}/styles`,
    body,
  )
}

/** Update one taxonomy style (admin catalog management). */
export function updateTaxonomyStyle(
  styleId: string,
  body: UpdateTaxonomyItemRequest,
): Promise<TaxonomyStyleItem> {
  return api.patch<TaxonomyStyleItem>(path`/api/v1/admin/taxonomy/styles/${styleId}`, body)
}
