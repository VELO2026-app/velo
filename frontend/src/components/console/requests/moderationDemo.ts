// =============================================================================
// VELO Frontend -- moderation of the demo build (FE-271)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminModeration.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend of BE-227 and BE-258: the complaints are the real ones, their names
// are joined here from the users and practices lists, the reason filter is
// applied here. A master's comment and attachment are invented. Delete this
// file when the API ships.
// =============================================================================

import { getMethodChangeRequests, getReportById, getReports } from '@/api/admin'
import type { MethodChangePage, MethodChangeWithEvidence, NamedReport } from '@/api/adminModeration'
import type {
  AdminMethodChangeItem,
  PaginatedReportsResponse,
  ReportResponse,
  ReportStatusFilter,
} from '@/api/types'
import { DEMO_EXTRA, pageOf, readEveryRow, seedOf } from '@/components/console/demo/demoData'
import { demoPracticeTitles, demoUsers } from '@/components/console/demo/lookups'
import type { ReportReasonCode } from '@/utils/reportReasons'

/** The reason codes a stored reason starts with ("code, code — comment"). */
function reasonCodes(reason: string): string[] {
  return (reason.split(' — ')[0] ?? '').split(', ')
}

/** The complaints with the names of both sides; a side that is not found stays null. */
async function withNames(reports: readonly ReportResponse[]): Promise<NamedReport[]> {
  if (reports.length === 0) return []
  const about = reports.filter((r) => r.target_type === 'practice')
  const [users, practices] = await Promise.all([
    demoUsers.find(
      reports.flatMap((r) =>
        r.target_type === 'practice' ? [r.reporter_id] : [r.reporter_id, r.target_id],
      ),
    ),
    // The practices are asked only when a complaint is about one.
    demoPracticeTitles.find(about.map((r) => r.target_id)),
  ])
  return reports.map((report) => ({
    ...report,
    reporter_name: users.get(report.reporter_id)?.name || null,
    target_name:
      (report.target_type === 'practice'
        ? practices.get(report.target_id)
        : users.get(report.target_id)?.name) || null,
  }))
}

/** The complaints of a status, optionally of one reason, with names. */
export async function demoSearchReports(
  status: ReportStatusFilter | undefined,
  category: ReportReasonCode | '',
  limit: number,
  offset: number,
): Promise<PaginatedReportsResponse> {
  if (!category) {
    const page = await getReports(status, undefined, limit, offset)
    return { ...page, items: await withNames(page.items) }
  }
  const all = await readEveryRow((l, o) => getReports(status, undefined, l, o))
  const page = pageOf(
    all.filter((r) => reasonCodes(r.reason).includes(category)),
    limit,
    offset,
  )
  return { ...page, items: await withNames(page.items) }
}

/** One complaint with names. */
export async function demoNamedReport(reportId: string): Promise<NamedReport> {
  const [named] = await withNames([await getReportById(reportId)])
  // One complaint in, one out.
  return named as NamedReport
}

/** What an invented request says: a master's own words, so not interface copy. */
const DEMO_COMMENT = 'I completed the training for the new method. The certificate is attached.'

function withEvidence(item: AdminMethodChangeItem): MethodChangeWithEvidence {
  // One request in three comes without a file.
  const attached = seedOf(`${DEMO_EXTRA}${item.user_id}`) % 3 !== 1
  return {
    ...item,
    comment: DEMO_COMMENT,
    attachment: attached
      ? { file_name: 'certificate.pdf', size_bytes: 1_258_000, url: null }
      : null,
  }
}

/** The pending method-change requests with an invented comment and attachment. */
export async function demoMethodChanges(limit: number, offset: number): Promise<MethodChangePage> {
  const page = await getMethodChangeRequests(limit, offset)
  return { ...page, items: page.items.map(withEvidence) }
}
