// =============================================================================
// VELO Frontend -- what moderation waits for from the API (FE-271)
// =============================================================================
//
// Names: the API answers `reporter_name`, `target_name` and a request's
// `comment` and `document` (BE-258); the screens show the names, the comment only
// in a demo build yet. The API's `document` is a document of the master's card
// (title, institution, year, size) and not the `attachment` invented below for
// the demo: it has no file name and no address, the file is
// `GET /admin/masters/{user_id}/documents/{id}/file`.
// PROPOSED CONTRACT, NOT AN EXISTING API, for the rest:
//   BE-227  `GET /admin/reports?category=`: here a category is one of the
//           reason codes of the report sheet (utils/reportReasons.ts), the only
//           classification a complaint has.
// The screens read the new fields as optional, so a build whose API answers
// without them shows what it shows today.
//
// Until the API ships only a demo build answers (VITE_FINANCE_DEMO=true at
// build time) from a lazy module that a normal build does not contain.
// =============================================================================

import type {
  AdminMethodChangeItem,
  PaginatedReportsResponse,
  ReportResponse,
  ReportStatusFilter,
} from '@/api/types'
import type { ReportReasonCode } from '@/utils/reportReasons'

/** A complaint with the names of the two sides, when the API gives them. */
export type NamedReport = ReportResponse & {
  /** Who complained; null -- the account is gone. */
  reporter_name?: string | null
  /** Who or what the complaint is about; null -- it is gone. */
  target_name?: string | null
}

/** One page of the complaints with their names. */
export type NamedReportsPage = Omit<PaginatedReportsResponse, 'items'> & { items: NamedReport[] }

/** The invented file of a demo build's method-change request; the API answers `document`. */
export interface MethodChangeAttachment {
  file_name: string
  size_bytes: number
  /** Where the file can be opened; null -- nowhere. */
  url: string | null
}

/** A method-change request with what the master said and showed. */
export type MethodChangeWithEvidence = AdminMethodChangeItem & {
  comment?: string | null
  attachment?: MethodChangeAttachment | null
}

/** One page of method-change requests with their evidence. */
export interface MethodChangePage {
  items: MethodChangeWithEvidence[]
  total: number
  limit: number
  offset: number
}

/** A normal build has no source of these fields. */
function noSource(): never {
  throw new Error('moderation: this build has no data source')
}

/**
 * One page of the complaints of a status, with names.
 *
 * @param category - only complaints with this reason; empty -- every reason
 */
export async function searchReports(
  status: ReportStatusFilter | undefined,
  category: ReportReasonCode | '',
  limit: number,
  offset: number,
): Promise<NamedReportsPage> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoSearchReports } = await import('@/components/console/requests/moderationDemo')
    return demoSearchReports(status, category, limit, offset)
  }
  return noSource()
}

/** One complaint with names. */
export async function getNamedReport(reportId: string): Promise<NamedReport> {
  if (__FINANCE_DEMO__) {
    const { demoNamedReport } = await import('@/components/console/requests/moderationDemo')
    return demoNamedReport(reportId)
  }
  return noSource()
}

/** One page of the pending method-change requests with their evidence. */
export async function getMethodChangesWithEvidence(
  limit: number,
  offset: number,
): Promise<MethodChangePage> {
  if (__FINANCE_DEMO__) {
    const { demoMethodChanges } = await import('@/components/console/requests/moderationDemo')
    return demoMethodChanges(limit, offset)
  }
  return noSource()
}
