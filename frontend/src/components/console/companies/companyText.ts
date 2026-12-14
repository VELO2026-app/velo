// =============================================================================
// VELO Frontend -- wording shared by the console's company screens (FE-357)
// =============================================================================

import { formatPeriod } from '@/components/console/finance/reportFormat'
import { t } from '@/locales'
import type { SessionLimitPeriod, SessionLimitUsageResponse } from '@/api/types'

/** A Telegram name as it is written; empty -- the account has none. */
export function telegramHandle(username: string | null | undefined): string {
  return username ? `@${username}` : ''
}

/** A limit as words; both values null -- there is none. */
function sessionLimitText(limit: number | null, period: SessionLimitPeriod | null): string {
  if (limit === null || period === null) return t('console.companies.limit.none')
  // Zero has no period to speak of: the company's events are all it pays.
  if (limit === 0) return t('console.companies.limit.eventsOnly')
  return t(`console.companies.limit.per.${period}`, { count: limit })
}

/** A company's limit as words, with the period that runs now when the API names one. */
export function sessionLimitLine(
  held: Pick<SessionLimitUsageResponse, 'session_limit' | 'period' | 'period_start' | 'period_end'>,
): string {
  const words = sessionLimitText(held.session_limit, held.period)
  return held.period_start && held.period_end
    ? `${words} · ${formatPeriod(held.period_start, held.period_end)}`
    : words
}
