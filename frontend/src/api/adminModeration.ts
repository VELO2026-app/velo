// =============================================================================
// VELO Frontend -- the file of a method-change request (FE-271, BE-258)
// =============================================================================
//
// INVENTED, NOT THE API'S: the `attachment` of a demo build. The API answers
// `document` (BE-258), a document of the master's card (title, institution,
// year, size): it has no file name and no address, the file is
// `GET /admin/masters/{user_id}/documents/{id}/file`. No screen reads it yet.
// Everything else of BE-258 and BE-227 (the names, the comment, the reason
// filter) comes from the API as it is.
//
// Until a screen shows `document`, only a demo build has a file
// (VITE_FINANCE_DEMO=true at build time), from a lazy module that a normal
// build does not contain.
// =============================================================================

import type { AdminMethodChangeItem, PaginatedMethodChangeRequestsResponse } from '@/api/types'

/** The invented file of a demo build's method-change request; the API answers `document`. */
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
