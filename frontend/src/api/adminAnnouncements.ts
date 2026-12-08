// =============================================================================
// VELO Frontend -- announcements of the web console: the data layer (FE-367)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `POST /admin/announcements` takes
// `audience` (all or masters), `title` and `body` and nothing else (api/admin.ts):
// no company or direction audience, no count of recipients, no choice of
// channels (the comms profile routes `system.announcement` itself), no button,
// no schedule and no test send. The types below are the frontend's proposal and
// are not part of generated.ts. The audience values the API has today keep
// their names, so a normal announcement stays what it was. Nor is there a list
// of the sent ones (BE-256). When the backend ships the rest, the functions
// here become HTTP requests.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented counts from a lazy module that a normal build does not contain, and
// nothing is sent to anybody. A normal build never calls these: its form sends
// through `sendAnnouncement` (api/admin.ts).
// =============================================================================

/** Who an announcement is for. */
export type AnnouncementAudience = 'all' | 'masters' | 'company' | 'direction'

/** Where an announcement reaches a person. */
export type AnnouncementChannel = 'telegram' | 'in_app'

/** The people and the channels: what the count of recipients depends on. */
export interface AnnouncementTarget {
  audience: AnnouncementAudience
  /** The company (api/adminCompanies.ts); for `company` only. */
  company_id?: string | undefined
  /** The direction of the method catalog (its `id`); for `direction` only. */
  direction_id?: string | undefined
  /** At least one. */
  channels: AnnouncementChannel[]
}

/** The button under the text. */
export interface AnnouncementButton {
  label: string
  /** A screen of the app (`/...`) or a page (`https://...`). */
  url: string
}

/** What the announcement says and where it shows up: all a test send needs. */
export interface AnnouncementContent {
  title: string
  body: string
  button: AnnouncementButton | null
  channels: AnnouncementChannel[]
}

/** One announcement: what it says and who gets it. */
export type ConsoleAnnouncement = AnnouncementContent & AnnouncementTarget

/** An announcement the server took. */
export interface AnnouncementAccepted {
  id: string
  /** When it will go, ISO 8601; null -- at once. */
  scheduled_at: string | null
}

/** How many people an announcement would reach now. */
export interface AnnouncementReach {
  recipients: number
}

/** One announcement that went out (BE-256, proposed). */
export interface SentAnnouncement {
  id: string
  title: string
  audience: AnnouncementAudience
  /** The company's or the direction's name; null -- none, or it is gone. */
  audience_name: string | null
  channels: AnnouncementChannel[]
  /** How many people got it. */
  recipients: number
  /** The admin who sent it. */
  sent_by_name: string
  /** ISO 8601. */
  sent_at: string
}

/** One page of the sent announcements, the latest first. */
export interface SentAnnouncementsPage {
  items: SentAnnouncement[]
  total: number
  limit: number
  offset: number
}

/** A normal build has no source of these. */
function noSource(): never {
  throw new Error('announcements: this build has no data source')
}

/** `GET /admin/announcements/reach` (proposed): how many people the target reaches. */
export async function getAnnouncementReach(target: AnnouncementTarget): Promise<AnnouncementReach> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoReach } = await import('@/components/console/mail/announcementDemo')
    return demoReach(target)
  }
  return noSource()
}

/**
 * `POST /admin/announcements` (the proposed fields): send now, or at
 * `scheduledAt` (ISO 8601). The API answers 409 `schedule_in_past` for a time
 * that has passed. As today, two requests are two announcements.
 */
export async function sendConsoleAnnouncement(
  announcement: ConsoleAnnouncement,
  scheduledAt: string | null,
): Promise<AnnouncementAccepted> {
  if (__FINANCE_DEMO__) {
    const { demoSend } = await import('@/components/console/mail/announcementDemo')
    return demoSend(announcement, scheduledAt)
  }
  return noSource()
}

/** `POST /admin/announcements/test` (proposed): to the signed-in admin alone. */
export async function sendTestAnnouncement(content: AnnouncementContent): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoSendTest } = await import('@/components/console/mail/announcementDemo')
    return demoSendTest(content)
  }
  return noSource()
}

/** `GET /admin/announcements?limit=&offset=` (proposed, BE-256): what was sent. */
export async function getSentAnnouncements(
  limit: number,
  offset: number,
): Promise<SentAnnouncementsPage> {
  if (__FINANCE_DEMO__) {
    const { demoSentAnnouncements } = await import('@/components/console/mail/announcementDemo')
    return demoSentAnnouncements(limit, offset)
  }
  return noSource()
}
