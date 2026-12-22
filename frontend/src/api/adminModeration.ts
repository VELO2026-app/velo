// =============================================================================
// VELO Frontend -- the file of a method-change request (FE-271, BE-258)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API: a method-change request carries the
// master's `attachment`. Everything else of BE-258 and BE-227 (the names, the
// comment, the reason filter) is in the API. The screen reads the field as
// optional, so an answer without it shows no file.
//
// Until the API ships only a demo build answers (VITE_FINANCE_DEMO=true at
// build time) from a lazy module that a normal build does not contain.
// =============================================================================

import type { AdminMethodChangeItem, PaginatedMethodChangeRequestsResponse } from '@/api/types'

/** The file a master attached to a method-change request. */
export interface MethodChangeAttachment {
  file_name: string
  size_bytes: number
  /** Where the file can be opened; null -- nowhere. */
  url: string | null
}

/** A method-change request with the file, where the build has one. */
export type MethodChangeWithFile = AdminMethodChangeItem & {
  attachment?: MethodChangeAttachment | null
}

/**
 * A page of method-change requests with the files; a normal build gives the
 * page back as it came.
 *
 * @param page - the page as the API answered it
 */
export async function withAttachments(
  page: PaginatedMethodChangeRequestsResponse,
): Promise<PaginatedMethodChangeRequestsResponse> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoAttachments } = await import('@/components/console/requests/moderationDemo')
    return demoAttachments(page)
  }
  return page
}
