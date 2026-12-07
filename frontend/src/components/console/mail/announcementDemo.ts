// =============================================================================
// VELO Frontend -- invented answers for the announcement form (FE-367)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminAnnouncements.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: nothing is sent to anybody and nothing is kept. The counts of all
// participants, of the masters and of a direction are invented; a company's
// count is the number of employees of the invented companies demo
// (finance/financeCompaniesDemo.ts).
// Delete this file when the API ships.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import type {
  AnnouncementAccepted,
  AnnouncementContent,
  AnnouncementReach,
  AnnouncementTarget,
  ConsoleAnnouncement,
} from '@/api/adminAnnouncements'
import { demoSchool } from '@/components/console/finance/financeCompaniesDemo'

const PARTICIPANTS = 1362
const MASTERS = 38
/** The share of people who have Telegram: the reach without the in-app channel. */
const WITH_TELEGRAM = 0.9

/** A small number that stays the same for one id. */
function seedOf(id: string): number {
  let seed = 0
  for (const char of id) seed = (seed * 31 + char.charCodeAt(0)) % 997
  return seed
}

function audienceSize(target: AnnouncementTarget): number {
  if (target.audience === 'all') return PARTICIPANTS
  if (target.audience === 'masters') return MASTERS
  if (target.audience === 'company') return demoSchool(target.company_id ?? '').employees_count
  return 20 + (seedOf(target.direction_id ?? '') % 400)
}

/** How many people the target reaches; nobody without a channel. */
export function demoReach(target: AnnouncementTarget): AnnouncementReach {
  const size = audienceSize(target)
  if (target.channels.includes('in_app')) return { recipients: size }
  const withTelegram = target.channels.includes('telegram') ? WITH_TELEGRAM : 0
  return { recipients: Math.floor(size * withTelegram) }
}

let accepted = 0

/** Take an announcement, now or for later; a time that has passed is refused. */
export function demoSend(
  _announcement: ConsoleAnnouncement,
  scheduledAt: string | null,
): AnnouncementAccepted {
  if (scheduledAt !== null && Date.parse(scheduledAt) <= Date.now()) {
    throw new ApiResponseError(409, 'announcements demo: schedule_in_past', 'schedule_in_past')
  }
  accepted += 1
  return { id: `demo-announcement:${accepted}`, scheduled_at: scheduledAt }
}

/** A test send to the admin: nothing happens. */
export function demoSendTest(_content: AnnouncementContent): void {}
