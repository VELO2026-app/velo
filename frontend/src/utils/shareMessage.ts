// =============================================================================
// VELO Frontend -- the message a master sends instead of a bare link (FE-454)
// =============================================================================
//
// The words and the order of the lines are a catalog message
// (i18n:masterScreens.shareMessage), so a brand's texts package re-words it.
// A practice's message takes the link as an argument: any link that leads to
// that practice goes into the same message.
// =============================================================================

import { t } from '@/locales'
import { formatCalendarDay, formatTime } from '@/utils/format'
import { formatUtcOffset } from '@/utils/practiceOptions'
import type { PracticeResponse } from '@/api/types'

/**
 * The practice's title, its day and time, and the link.
 *
 * @remarks
 * The day and the time are the practice's own timezone's, as the master reads
 * them on the practice's screen. The reader of a forwarded message may live
 * elsewhere, so the offset is written too -- the one in force on that day.
 */
export function practiceShareMessage(
  practice: Pick<PracticeResponse, 'title' | 'scheduled_at' | 'timezone'>,
  link: string,
): string {
  const { title, scheduled_at, timezone } = practice
  return t('masterScreens.shareMessage.practice', {
    title,
    date: formatCalendarDay(scheduled_at, timezone),
    time: formatTime(scheduled_at, timezone),
    zone: formatUtcOffset(timezone, new Date(scheduled_at)),
    link,
  })
}
