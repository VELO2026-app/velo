// =============================================================================
// VELO Frontend -- the files of the demo build's method requests (FE-271)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminModeration.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. The requests are the
// real ones; the file is invented. Delete this file when the API carries it
// (BE-258).
// =============================================================================

import type { MethodChangeWithFile } from '@/api/adminModeration'
import type { PaginatedMethodChangeRequestsResponse } from '@/api/types'
import { DEMO_EXTRA, seedOf } from '@/components/console/demo/demoData'

/** The page with an invented file on two requests of three. */
export function demoAttachments(
  page: PaginatedMethodChangeRequestsResponse,
): PaginatedMethodChangeRequestsResponse {
  const items: MethodChangeWithFile[] = page.items.map((item) => ({
    ...item,
    attachment:
      seedOf(`${DEMO_EXTRA}${item.user_id}`) % 3 !== 1
        ? { file_name: 'certificate.pdf', size_bytes: 1_258_000, url: null }
        : null,
  }))
  return { ...page, items }
}
