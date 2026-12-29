// =============================================================================
// VELO Frontend -- the sessions a company pays, the employee's read (FE-387)
// =============================================================================
//
//   GET /api/v1/company-sessions/me    limit, period, used and remaining in
//                                      every company the caller is an employee
//                                      of now; none -- an empty list
//
// The numbers are the server's: nothing is counted here. What a booking will
// cost is a different question, the price preview's (api/bookings.ts).
// =============================================================================

import { api } from '@/api/client'
import type { CompanySessionsItem, CompanySessionsResponse } from '@/api/types'

/** The companies of the caller with what is left of each limit; empty for a non-employee. */
export async function getMyCompanySessions(): Promise<CompanySessionsItem[]> {
  const answer = await api.get<CompanySessionsResponse | null>('/api/v1/company-sessions/me')
  // An answer without a list reads as "no company", never as a crash.
  return answer?.items ?? []
}
