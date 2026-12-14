// =============================================================================
// VELO Frontend -- wording shared by the console's company screens (FE-357)
// =============================================================================

import { t } from '@/locales'
import type { SessionLimitPeriod } from '@/api/types'

/** A Telegram name as it is written; empty -- the account has none. */
export function telegramHandle(username: string | null | undefined): string {
  return username ? `@${username}` : ''
}

/** A company's limit as words; both values null -- there is none. */
export function sessionLimitText(limit: number | null, period: SessionLimitPeriod | null): string {
  if (limit === null || period === null) return t('console.companies.limit.none')
  // Zero has no period to speak of: the company's events are all it pays.
  if (limit === 0) return t('console.companies.limit.eventsOnly')
  return t(`console.companies.limit.per.${period}`, { count: limit })
}
