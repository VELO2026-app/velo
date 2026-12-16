// =============================================================================
// VELO Frontend -- the message a master sends instead of a bare link (FE-454)
// =============================================================================
//
// The words and the order of the lines are a catalog message
// (i18n:masterScreens.shareMessage), so a brand's texts package re-words it.
// A practice's message takes the link as an argument: any link that leads to
// that practice goes into the same message. The link into a master's students
// has no day or time: its message says who invites.
// =============================================================================

import { t } from '@/locales'
import { formatCalendarDay, formatTime } from '@/utils/format'
import { formatUtcOffset } from '@/utils/practiceOptions'
import type { PracticeResponse, UserResponse } from '@/api/types'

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

/**
 * Who invites into their students, and the link.
 *
 * @remarks
 * The name is the account's first and last name: the one the join screen shows
 * to the person who follows the link. An account with neither gets a message
 * without a name.
 */
export function studentShareMessage(
  master: Pick<UserResponse, 'first_name' | 'last_name'> | null,
  link: string,
): string {
  const name = [master?.first_name, master?.last_name].filter(Boolean).join(' ').trim()
  return name
    ? t('masterScreens.shareMessage.students', { name, link })
    : t('masterScreens.shareMessage.studentsUnnamed', { link })
}
