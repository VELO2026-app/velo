// =============================================================================
// VELO Frontend -- Support API (B34; tickets since FE-104 / BE-162)
// =============================================================================
//
// Typed wrappers over the support proxy (backend app/modules/support/router.py).
//
// EVERY APPEAL THROUGH A FORM IS A TICKET (owner ruling BE-162): its own comms
// thread, a topic CODE (models.TOPICS), our own status. One call creates it
// with its first message; the client's Idempotency-Key names the appeal, so a
// repeat under the same key is the same ticket, not a second one.
//
// The person never reads support through this module: their tickets are one
// row in the Messages screen (i18n:user.screens.userMessages.title;
// api/chats.ts, `channel: 'support'`, `thread_ids`).
//
// ADMIN HALF: the ticket list (velo's own table; without a status filter every
// ticket but spam), one ticket by id, the status change (an OPEN ticket only),
// the handover -- assign / release / reopen (BE-162 delivery 2), the rating
// filter and the period statistics (BE-162 delivery 3) -- and --
// unchanged routes, keyed by the ticket id -- the feed, the reply and the
// claim. Claiming is what grants the right to reply: comms admits only
// the client or the assignee, so a reply on an unclaimed ticket is comms' own
// 403, forwarded (backend/app/core/comms.py forward_403).
//
// THE PERSON'S RATING (BE-162 delivery 3): the pending list that feeds the
// rating sheet and the one-write POST that rates a ticket.
//
// The request bodies' closed sets come from generated.ts (TicketIn, StatusIn)
// so a backend change of the sets shows up here at type-check time. The
// responses are hand-written: the routes return untyped dicts, generated.ts
// has no schema for them.
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import type { StatusIn, TicketIn } from '@/api/generated'
import { path, raw } from '@/api/path'
import type { UserRole } from '@/api/types'

/** A topic code of the support forms (backend models.TOPICS). The label is
 *  the front's, in the reader's language -- utils/supportTopics.ts. */
export type SupportTopicCode = TicketIn['topic']

/** Where an admin may move an OPEN ticket. */
export type SupportClosingStatus = StatusIn['status']

/** A ticket's status. Back to `open` only a person's message moves it. */
export type SupportTicketStatus = 'open' | SupportClosingStatus

/** Every status an admin may set, in the order the card offers them. */
export const SUPPORT_CLOSING_STATUSES: readonly SupportClosingStatus[] = [
  'resolved',
  'rejected',
  'duplicate',
  'spam',
]

/** A ticket's category: which form lane the appeal arrived through. */
export type SupportCategory =
  'tech' | 'practices' | 'payments' | 'complaint_master' | 'complaint_user' | 'other'

/** A person as velo knows them (P-1, same shape as ChatPeer in api/chats.ts).
 *  `name` is null when the account has no name. */
export interface SupportPerson {
  user_id: string
  name: string | null
  avatar_url: string | null
}

/** A ticket as the backend describes it -- codes, never labels. `id` is the
 *  ticket's comms thread id: the key of every admin route and of the
 *  `open_admin_support__<id>` deep link. */
export interface SupportTicket {
  id: string
  topic: SupportTopicCode
  category: SupportCategory
  status: SupportTicketStatus
  created_at: string
  status_changed_at: string
}

/** The person's rating of a resolved ticket (BE-162 delivery 3). The comment
 *  is AS WRITTEN -- the backend does not translate it (owner ruling; the
 *  translation is BE-175's); `comment_locale` is the person's interface
 *  language, so a screen can sign the comment's language; `rated_resolver` is
 *  the admin whose RESOLVED the rating is about (kept at rating time -- a
 *  later reopen and another admin's resolution do not move it). */
export interface SupportTicketRating {
  stars: number
  comment: string | null
  comment_locale: string | null
  rated_at: string | null
  rated_resolver: SupportPerson | null
}

/** A ticket as the admin list and the one-ticket read return it. `opener`
 *  is null when the person's row is gone; `history_thread_id` names the
 *  person's pre-ticket support conversation (read-only), when they have one. */
export interface AdminSupportTicket extends SupportTicket {
  opener: SupportPerson | null
  claimed_by: SupportPerson | null
  history_thread_id: string | null
  /** BE-162 delivery 3: the last admin who moved the ticket to resolved
   *  (i18n:adminScreens.adminSupport.statuses.resolved). */
  resolved_by: SupportPerson | null
  /** The person's rating, null while there is none. */
  rating: SupportTicketRating | null
}

/** The totals of the console's three ticket tabs (BE-391), exact. Under the
 *  list's category, rating and period filters and no other: not `status`, not
 *  `claimed_by_me`, not the page. `mine` is the OPEN tickets the calling admin
 *  holds; `closed` is resolved, rejected, duplicate and spam together. */
export interface SupportTabCounts {
  open: number
  mine: number
  closed: number
}

/** One page of the admin ticket list with the next-page cursor and the tabs'
 *  totals (the same on every page). */
export interface AdminSupportTicketList {
  tickets: AdminSupportTicket[]
  next_cursor: string | null
  counts: SupportTabCounts
}

/** What the side panel of one ticket says about the person who wrote
 *  (BE-391): facts of velo's own tables, read for one ticket only. */
export interface SupportOpenerContext {
  role: UserRole
  /** Practices they attended. */
  practices_count: number
  /** The start of their nearest confirmed practice from now on; null -- none. */
  next_practice_at: string | null
  /** What they paid for practices and have not been given back (pending and
   *  completed purchases), minor units of `currency`. */
  paid_cents: number
  /** The instance's currency, lowercase (`eur`, `uah`) like everywhere inside velo. */
  currency: string
  /** Their appeals, spam not counted (this ticket included, unless it is spam). */
  tickets_count: number
}

/** One ticket as the one-ticket read returns it: the list's row and
 *  `opener_context`, which the list's rows do not carry. null -- the person's
 *  account is gone. */
export interface AdminSupportTicketDetail extends AdminSupportTicket {
  opener_context: SupportOpenerContext | null
}

/** A translation's state: comms VariantState, a closed set of five --
 *  `ready` -- translated; `not_needed` -- already in the target language;
 *  `preparing` / `not_requested` -- on its way; `impossible` -- failed, or
 *  declined by the model (comms keeps a declined variant as `impossible`) --
 *  and one of velo's own (BE-409): `quota` -- a person's message over their
 *  day's quota, not translated; an admin may ask for it (`retryable`). */
export type SupportTranslationState =
  'ready' | 'not_needed' | 'preparing' | 'not_requested' | 'impossible' | 'quota'

/** BE-166: a message's translation as the admin feed describes it.
 *  On a person's message `locale` is the support language and `body` is the
 *  translation when `ready`, the original otherwise. On a reply to a person
 *  of another language `locale` is theirs and `variant_body` is what they
 *  read (when `ready`). `retryable` -- the job failed in transport, or the
 *  message was over its person's quota (BE-409), and POST
 *  .../translation/retry may ask (again). */
export interface SupportTranslation {
  locale: string
  state: SupportTranslationState
  source_locale: string | null
  retryable: boolean
  variant_body?: string | null
}

/** A message of the admin feed. `original` is the author's text (admins
 *  only); `translation` is null on a reply to a person of the support
 *  language. */
export interface SupportMessage {
  id: string
  thread_id: string
  sender: string
  body: string
  original: string
  translation: SupportTranslation | null
  created_at: string
}

/** A reply as the send answers it -- comms' message, without the admin
 *  feed's `original` / `translation` (those come with the next feed read). */
export type SupportSentMessage = Omit<SupportMessage, 'original' | 'translation'>

/** Answer of a translation retry: the job is preparing again, with its attempt number. */
export interface SupportRetryResult {
  message_id: string
  locale: string
  attempt: number
  state: 'preparing'
}

/** One page of the admin support feed with the next-page cursor. */
export interface SupportMessageList {
  messages: SupportMessage[]
  next_cursor: string | null
}

/** Ticket-creation answer: the new ticket plus its first message. */
export interface SupportTicketCreated {
  ticket: SupportTicket
  message: SupportMessage
}

// -- The person's rating (BE-162 delivery 3) -----------------------------------

/** A ticket waiting for the caller's rating (GET /support/ratings/pending):
 *  resolved and not rated, most recently resolved first. A ticket the person
 *  reopened with a message leaves the list until it is resolved again. */
export interface PendingRatingTicket {
  id: string
  topic: SupportTopicCode
  category: SupportCategory
  status_changed_at: string
}

/** The caller's tickets waiting for a rating, most recently resolved first. */
export interface PendingRatingList {
  tickets: PendingRatingTicket[]
}

/** The answer of a successful rating. */
export interface TicketRatingResult {
  id: string
  stars: number
  comment: string | null
  rated_at: string
}

/** The caller's tickets awaiting their rating, newest resolution first.
 *  An empty answer is `{tickets: []}`. */
export function listPendingRatings(): Promise<PendingRatingList> {
  return api.get<PendingRatingList>('/api/v1/support/ratings/pending')
}

/** Rate one's own RESOLVED ticket, once: 1..5 stars and, if they like, a
 *  comment (up to 1000 characters). 404 -- not the caller's ticket; 409 --
 *  not resolved (a reopen beat the rating) or rated already; 422 -- the body
 *  is wrong. The comment is sent as written, trimmed; empty is null. */
export function rateTicket(
  ticketId: string,
  stars: number,
  comment?: string,
): Promise<TicketRatingResult> {
  return api.post<TicketRatingResult>(path`/api/v1/support/tickets/${ticketId}/rating`, {
    stars,
    comment: comment?.trim() || null,
  })
}

/** An appeal through a support form: a NEW ticket and its first message.
 *  `idempotencyKey` names the appeal -- the caller keeps it across retries of
 *  the same (topic, body) and replaces it when either changes. 422 -- unknown
 *  code, empty or over-long body. */
export function createTicket(
  topic: SupportTopicCode,
  body: string,
  idempotencyKey: string,
): Promise<SupportTicketCreated> {
  return postIdempotent<SupportTicketCreated>(
    '/api/v1/support/tickets',
    { topic, body },
    idempotencyKey,
  )
}

// -- Admin --------------------------------------------------------------------

/** The filters of the admin ticket list. `categories` is "any of these"
 *  (repeatable `category`, BE-162 fix 2); `ratings` likewise (BE-162
 *  delivery 3): stars "1".."5" and "none" for a ticket nobody has rated.
 *  Without `status` the backend returns every ticket but spam. `createdFrom`
 *  inclusive, `createdTo` exclusive -- ISO with an offset (the backend
 *  refuses one without). */
export interface AdminTicketQuery {
  categories?: readonly SupportCategory[]
  ratings?: readonly SupportRatingFilter[]
  status?: SupportTicketStatus
  createdFrom?: string
  createdTo?: string
  /** BE-259: only the tickets the calling admin holds. */
  claimedByMe?: boolean
  cursor?: string
  limit?: number
}

/** The closed set the rating filter accepts: one star value at a time or
 *  "none" (no rating); repeatable on the wire, "any of these". */
export type SupportRatingFilter = '1' | '2' | '3' | '4' | '5' | 'none'

/** Tickets, newest appeal first, with the totals of the three tabs. */
export function listAdminTickets(query: AdminTicketQuery = {}): Promise<AdminSupportTicketList> {
  const qs = new URLSearchParams({ limit: String(query.limit ?? 20) })
  for (const c of query.categories ?? []) qs.append('category', c)
  for (const r of query.ratings ?? []) qs.append('rating', r)
  if (query.status) qs.set('status', query.status)
  if (query.createdFrom) qs.set('created_from', query.createdFrom)
  if (query.createdTo) qs.set('created_to', query.createdTo)
  if (query.claimedByMe) qs.set('claimed_by_me', 'true')
  if (query.cursor) qs.set('cursor', query.cursor)
  return api.get<AdminSupportTicketList>(`/api/v1/support/tickets?${qs}`)
}

/** The filters the tab totals count under: the list's category, rating and
 *  period -- never a status, the holder or a page. */
export type SupportCountsQuery = Pick<
  AdminTicketQuery,
  'categories' | 'ratings' | 'createdFrom' | 'createdTo'
>

/** The totals of the three ticket tabs under the filters: the `counts` of a
 *  one-row list read (the totals do not depend on the page or the status). */
export async function getSupportTabCounts(
  query: SupportCountsQuery = {},
): Promise<SupportTabCounts> {
  const { categories, ratings, createdFrom, createdTo } = query
  const page = await listAdminTickets({
    ...(categories ? { categories } : {}),
    ...(ratings ? { ratings } : {}),
    ...(createdFrom ? { createdFrom } : {}),
    ...(createdTo ? { createdTo } : {}),
    limit: 1,
  })
  return page.counts
}

/** One ticket by its id -- the list's row plus `opener_context` (BE-391),
 *  spam included. 404 -- no such ticket (a person's history thread included). */
export function getAdminTicket(ticketId: string): Promise<AdminSupportTicketDetail> {
  return api.get<AdminSupportTicketDetail>(path`/api/v1/support/tickets/${ticketId}`)
}

/** Move an OPEN ticket to a closing status. Returns the ticket without the
 *  admin-only fields (opener, claimed_by, history_thread_id). 409 -- the
 *  ticket is no longer open or changed meanwhile: read it again. */
export function setTicketStatus(
  ticketId: string,
  status: SupportClosingStatus,
): Promise<SupportTicket> {
  return api.post<SupportTicket>(path`/api/v1/support/tickets/${ticketId}/status`, { status })
}

// -- The handover (BE-162 delivery 2) -----------------------------------------
//
// All three answer the ticket's FULL row -- the same as GET /tickets/{id},
// admin fields included -- so the card takes the answer as its new truth
// without a second read (unlike setTicketStatus, whose answer is thin).

/** Hand the ticket to another admin. `assignee` is the admin's user id.
 *  422 -- the assignee is not an admin; 409 -- the ticket changed hands
 *  meanwhile or is a history thread; 404 -- not a ticket. */
export function assignTicket(ticketId: string, assignee: string): Promise<AdminSupportTicket> {
  return api.post<AdminSupportTicket>(path`/api/v1/support/tickets/${ticketId}/assign`, {
    assignee,
  })
}

/** Return the ticket to the pool (nobody holds it; every admin may reply
 *  again). 409 -- changed hands meanwhile or a history thread; 404 -- not a
 *  ticket. */
export function releaseTicket(ticketId: string): Promise<AdminSupportTicket> {
  return api.post<AdminSupportTicket>(path`/api/v1/support/tickets/${ticketId}/release`)
}

/** Back to OPEN: reopen (i18n:adminScreens.adminSupportDetail.menu.reopen)
 *  from resolved / rejected / duplicate, not-spam
 *  (i18n:adminScreens.adminSupportDetail.menu.notSpam) from spam within the
 *  retention -- one route for both. 409 -- open already, spam past the
 *  retention, or changed meanwhile; 404 -- gone (the spam bin emptied it). */
export function reopenTicket(ticketId: string): Promise<AdminSupportTicket> {
  return api.post<AdminSupportTicket>(path`/api/v1/support/tickets/${ticketId}/reopen`)
}

/** How long a spam verdict keeps the ticket recoverable. The backend reads
 *  a SETTING (support_spam_retention_days, owner ruling: 30) that is on no
 *  wire -- exposing it would be a contract change -- so this mirrors the
 *  ruling. Should the backend ever retune it, the front's offer drifts but
 *  nothing breaks: the route's own 409 ("past the retention") is the
 *  authority, and its refusal edge matches this constant's edge exactly
 *  (`status_changed_at <= cutoff` there, strictly-newer here). */
export const SUPPORT_SPAM_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** May this spam ticket still come back (not-spam,
 *  i18n:adminScreens.adminSupportDetail.menu.notSpam)? True while the verdict
 *  is STRICTLY younger than the retention -- the backend refuses a verdict
 *  exactly at the cutoff (`status_changed_at <= cutoff` is a 409), so the
 *  offer disappears on the same edge. */
export function spamWithinRetention(statusChangedAt: string, now: number = Date.now()): boolean {
  const changed = Date.parse(statusChangedAt)
  return Number.isFinite(changed) && changed > now - SUPPORT_SPAM_RETENTION_MS
}

/** A support thread's feed, newest-first: a ticket, or a person's history.
 *  Read access is universal for admins -- no claim required. 404s if
 *  `threadId` does not name a known support thread. A `signal` lets the
 *  caller drop a read it no longer needs (the request is then not shared). */
export function getAdminSupportMessages(
  threadId: string,
  limit = 50,
  cursor?: string,
  signal?: AbortSignal,
): Promise<SupportMessageList> {
  const qs = new URLSearchParams({ limit: String(limit) })
  if (cursor) qs.set('cursor', cursor)
  const url = path`/api/v1/support/threads/${threadId}/messages?${raw(qs.toString())}`
  return signal
    ? api.request<SupportMessageList>('GET', url, { signal })
    : api.get<SupportMessageList>(url)
}

/**
 * Reply as this admin, in a ticket.
 *
 * @remarks
 * `idempotencyKey` names the SEND ATTEMPT (createAttemptKeys): a repeat of
 * the same attempt -- a double tap, a retry after a lost answer -- is one
 * reply.
 *
 * @throws ApiResponseError -- 403, via useApiError, when the caller has not
 * claimed the ticket; comms' own refusal.
 */
export function sendAdminSupportReply(
  threadId: string,
  body: string,
  idempotencyKey: string,
): Promise<SupportSentMessage> {
  return postIdempotent<SupportSentMessage>(
    path`/api/v1/support/threads/${threadId}/messages`,
    { body },
    idempotencyKey,
  )
}

/** Take a ticket -- the act that grants the right to reply. A repeat of your
 *  own claim is 200 again. The answer (comms' thread) is not read: the card
 *  reads the ticket again (getAdminTicket), so who holds it is always velo's
 *  `claimed_by`.
 *
 *  @throws ApiResponseError -- `held by another admin -> 409`. */
export function claimSupportThread(threadId: string): Promise<unknown> {
  return api.post<unknown>(path`/api/v1/support/threads/${threadId}/claim`, {})
}

/** Ask again for a message whose translation job failed in transport
 *  (`translation.retryable`). 409 -- nothing to retry (in progress, done,
 *  declined); 404 -- the message is not in the pages the backend searches. */
export function retrySupportTranslation(
  threadId: string,
  messageId: string,
): Promise<SupportRetryResult> {
  return api.post<SupportRetryResult>(
    path`/api/v1/support/threads/${threadId}/messages/${messageId}/translation/retry`,
    {},
  )
}

// -- Statistics (BE-162 delivery 3) --------------------------------------------

/** The rating columns of one statistics row: how many rated, the average
 *  (two decimals) and the share of 4-5 star ratings (0..1, three decimals);
 *  both null when nothing was rated -- no rating is not a zero. */
export interface SupportStatsFigures {
  rated: number
  average: number | null
  share_4_5: number | null
}

/** One category row -- all six are always present, zeros included. Spam is
 *  not a category: it left the rows and stands as its own figure. */
export interface SupportStatsCategory extends SupportStatsFigures {
  category: SupportCategory
  tickets: number
}

/** Per admin a rating is about (the resolver it named at rating time). */
export interface SupportStatsResolver extends SupportStatsFigures {
  admin: SupportPerson | null
}

/** BE-260: the appeals opened on one day of the admin's own time zone. */
export interface SupportStatsDay {
  /** The day, `YYYY-MM-DD`. */
  date: string
  tickets: number
}

/** Period statistics of support appeals: per-category figures, spam, per-resolver ratings. */
export interface SupportStats {
  period: { created_from: string; created_to: string; timezone?: string }
  /** BE-260: every day of the period, oldest first, spam not counted. */
  by_day?: SupportStatsDay[]
  categories: SupportStatsCategory[]
  total: number
  spam: number
  resolvers: SupportStatsResolver[]
}

/** Support over a period of APPEALS -- tickets created in
 *  [createdFrom, createdTo), the list's own date filter, so the categories
 *  add up to the list for the same period. Both edges are required and must
 *  carry a time zone (the backend refuses one without); `createdFrom` is
 *  inclusive, `createdTo` exclusive. */
export function getSupportStats(createdFrom: string, createdTo: string): Promise<SupportStats> {
  const qs = new URLSearchParams({ created_from: createdFrom, created_to: createdTo })
  return api.get<SupportStats>(`/api/v1/support/stats?${qs}`)
}
