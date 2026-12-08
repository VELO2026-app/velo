// =============================================================================
// VELO Frontend -- invented answers for the announcement form (FE-367)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminAnnouncements.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: nothing is sent to anybody. The counts of all participants, of the
// masters and of a direction are invented; a company's count is the number of
// employees of the invented companies demo (finance/financeCompaniesDemo.ts).
// The history (BE-256) is a few invented announcements and, above them, what
// was "sent" from this page until it reloads or the session ends; a
// direction's name is the real catalog's. Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import type {
  AnnouncementAccepted,
  AnnouncementChannel,
  AnnouncementContent,
  AnnouncementReach,
  AnnouncementTarget,
  ConsoleAnnouncement,
  SentAnnouncement,
  SentAnnouncementsPage,
} from '@/api/adminAnnouncements'
import { getFullTaxonomy, type TaxonomyDirectionItem } from '@/api/taxonomy'
import { pageOf } from '@/components/console/demo/demoData'
import { demoSchool, demoSchools } from '@/components/console/finance/financeCompaniesDemo'
import { onSessionEnd } from '@/platform/session'
import { directionDisplayLabel } from '@/utils/practiceOptions'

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

/** The invented admin every announcement of the demo is signed by. */
const SENDER = 'Olena Kovalchuk'

/** One announcement of the history before its names are looked up. */
interface Kept {
  id: string
  title: string
  target: AnnouncementTarget
  sent_at: string
}

/** What was "sent" from this page, the earliest first. */
const sent: Kept[] = []
// What one account sent is not the next one's.
onSessionEnd(() => {
  sent.length = 0
})

let accepted = 0

/** Take an announcement, now or for later; a time that has passed is refused. */
export function demoSend(
  announcement: ConsoleAnnouncement,
  scheduledAt: string | null,
): AnnouncementAccepted {
  if (scheduledAt !== null && Date.parse(scheduledAt) <= Date.now()) {
    throw new ApiResponseError(409, 'announcements demo: schedule_in_past', 'schedule_in_past')
  }
  accepted += 1
  const id = `demo-announcement:${accepted}`
  // A scheduled one has not gone out: it is not among the sent.
  if (scheduledAt === null) {
    sent.push({
      id,
      title: announcement.title,
      target: announcement,
      sent_at: new Date().toISOString(),
    })
  }
  return { id, scheduled_at: scheduledAt }
}

/** A test send to the admin: nothing happens. */
export function demoSendTest(_content: AnnouncementContent): void {}

/** The announcements that were there before: titles in the language on screen. */
function earlier(): Kept[] {
  const ago = (days: number): string =>
    DateTime.utc().minus({ days }).set({ hour: 9, minute: 30, second: 0 }).toISO() ?? ''
  const both: AnnouncementChannel[] = ['telegram', 'in_app']
  const company = demoSchools({ kind: 'company', limit: 1, offset: 0 }).items[0]?.id
  return [
    {
      id: 'demo-announcement:promo',
      title: t('console.mail.history.demo.promo'),
      target: { audience: 'all', channels: both },
      sent_at: ago(12),
    },
    {
      id: 'demo-announcement:zoom',
      title: t('console.mail.history.demo.zoom'),
      target: { audience: 'masters', channels: ['telegram'] },
      sent_at: ago(18),
    },
    {
      id: 'demo-announcement:course',
      title: t('console.mail.history.demo.course'),
      target: { audience: 'direction', channels: ['in_app'] },
      sent_at: ago(30),
    },
    {
      id: 'demo-announcement:survey',
      title: t('console.mail.history.demo.survey'),
      target: { audience: 'company', company_id: company, channels: ['telegram'] },
      sent_at: ago(35),
    },
  ]
}

/** The direction asked for; the earlier announcement names none and takes the first. */
function directionName(
  directions: readonly TaxonomyDirectionItem[],
  id: string | undefined,
): string | null {
  const found = id === undefined ? directions[0] : directions.find((d) => d.id === id)
  return found ? directionDisplayLabel(found.value, found.label) : null
}

function nameOf(
  target: AnnouncementTarget,
  directions: readonly TaxonomyDirectionItem[],
): string | null {
  if (target.audience === 'company') return demoSchool(target.company_id ?? '').name
  if (target.audience === 'direction') return directionName(directions, target.direction_id)
  return null
}

/** One page of what was sent, the latest first. */
export async function demoSentAnnouncements(
  limit: number,
  offset: number,
): Promise<SentAnnouncementsPage> {
  const page = pageOf([...sent].reverse().concat(earlier()), limit, offset)
  // The catalog is asked only for a page that names a direction; without it
  // such a row says its audience and no name.
  const directions = page.items.some((row) => row.target.audience === 'direction')
    ? await getFullTaxonomy().then(
        (catalog) => catalog.directions,
        () => [],
      )
    : []
  return {
    ...page,
    items: page.items.map(({ id, title, target, sent_at }): SentAnnouncement => ({
      id,
      title,
      audience: target.audience,
      audience_name: nameOf(target, directions),
      channels: target.channels,
      recipients: demoReach(target).recipients,
      sent_by_name: SENDER,
      sent_at,
    })),
  }
}
