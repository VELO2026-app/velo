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

import {
  getAdminPractices,
  getMethodChangeRequests,
  getReportById,
  getReports,
  getUsersList,
} from '@/api/admin'
import type { MethodChangePage, MethodChangeWithEvidence, NamedReport } from '@/api/adminModeration'
import type {
  AdminMethodChangeItem,
  PaginatedReportsResponse,
  ReportResponse,
  ReportStatusFilter,
} from '@/api/types'
import { DEMO_EXTRA, pageOf, readEveryRow, seedOf } from '@/components/console/demo/demoData'
import { t } from '@/locales'
import type { ReportReasonCode } from '@/utils/reportReasons'

/** The reason codes a stored reason starts with ("code, code — comment"). */
function reasonCodes(reason: string): string[] {
  return (reason.split(' — ')[0] ?? '').split(', ')
}

async function userNames(): Promise<Map<string, string>> {
  const users = await readEveryRow((limit, offset) => getUsersList(undefined, limit, offset))
  return new Map(
    users.map((u) => [u.id, [u.first_name, u.last_name].filter(Boolean).join(' ')] as const),
  )
}

async function practiceTitles(): Promise<Map<string, string>> {
  const practices = await readEveryRow((limit, offset) => getAdminPractices('all', limit, offset))
  return new Map(practices.map((p) => [p.id, p.title] as const))
}

/** The complaints with the names of both sides; a side that is not found stays null. */
async function withNames(reports: readonly ReportResponse[]): Promise<NamedReport[]> {
  if (reports.length === 0) return []
  const [users, practices] = await Promise.all([
    userNames(),
    // The practices are read only when a complaint is about one.
    reports.some((r) => r.target_type === 'practice')
      ? practiceTitles()
      : Promise.resolve(new Map<string, string>()),
  ])
  return reports.map((report) => ({
    ...report,
    reporter_name: users.get(report.reporter_id) || null,
    target_name:
      (report.target_type === 'practice' ? practices : users).get(report.target_id) || null,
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

function withEvidence(item: AdminMethodChangeItem): MethodChangeWithEvidence {
  // One request in three comes without a file.
  const attached = seedOf(`${DEMO_EXTRA}${item.user_id}`) % 3 !== 1
  return {
    ...item,
    comment: t('console.demo.methodComment'),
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
