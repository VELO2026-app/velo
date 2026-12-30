// =============================================================================
// VELO Frontend -- Notifications API (Phase 6 / T1; inbox added T-26 bell)
// =============================================================================
//
// Typed wrappers over the comms proxy (backend
// app/modules/comms_proxy/router.py). The backend authenticates the
// session and stamps recipient_id server-side -- the client never
// names a recipient.
//
// Backend endpoints used:
//   GET  /api/v1/notifications                  -- the bell feed: newest-
//       first page + the unread badge IN THE SAME response (comms
//       app/api/inbox.py:14-30 -- verified at the source, T-26 recon
//       №703). There is deliberately no separate unread-count wrapper
//       here: nothing in this app needs the badge without the list.
//   POST /api/v1/notifications/{id}/read         -- mark one read;
//       idempotent, returns the fresh badge.
//   POST /api/v1/notifications/read-all          -- mark every unread
//       read; returns the fresh badge (always 0).
//   GET  /api/v1/notifications/prefs -- E8 facade: category toggles +
//       DELIVERY-window schedule (the proxy already converted the
//       comms quiet-window semantics) + read-only timezone
//   PUT  /api/v1/notifications/prefs -- partial write: only the parts
//       sent change; schedule is a full replace when present; `channels` is
//       partial like `categories` (BE-276)
//
// Types are hand-written (not generated.ts): the shapes are the comms
// contracts passed through, owned by comms rather than the velo
// OpenAPI schema.
// =============================================================================

import { api } from '@/api/client'
import { path } from '@/api/path'

/** One bell item (comms app/api/inbox.py `_serialize_item`, frozen). Every
 *  key below is ALWAYS present on the wire; `action_data` and `read_at` are
 *  the two that may be null. `action_data` without an `action` opens nothing
 *  (the notice of a school's block, BE-113). It is the navigational intent,
 *  read by BOTH inbox deep-link maps (FE-11 + master parity 2026-09-08):
 *  the user inbox routes `open_practice / confirm_waitlist -> the practice page`,
 *  `open_feedback -> feedback`, `open_wallet -> top-up`,
 *  `open_thread -> that message dialog` (msg.* falls back to the messages
 *  list); the master inbox routes the same vocabulary into master-zone
 *  routes (MasterInboxView.vue). */
export interface NotificationItem {
  id: string
  type: string
  title: string
  body: string
  action_data: {
    action?: string
    params?: Record<string, unknown>
    /** The words' variables, beside them. */
    [variable: string]: unknown
  } | null
  priority: number
  sent_at: string
  read_at: string | null
  created_at: string
}

/** One page of the bell feed: items, next-page cursor and the unread badge in the same response. */
export interface NotificationList {
  items: NotificationItem[]
  /** Opaque keyset cursor for the next page. UNUSED in v1 -- the bell loads
   *  one page (comms default limit 20) and does not paginate; a "load more"
   *  is future scope, not an oversight. */
  next_cursor: string | null
  unread: number
}

/** The fresh unread badge, as returned by the mark-read calls. */
export interface NotificationUnread {
  unread: number
}

/** Fetch the bell feed: newest-first page plus the unread badge. */
export function listNotifications(cursor?: string): Promise<NotificationList> {
  const qs = new URLSearchParams()
  if (cursor) qs.set('cursor', cursor)
  const suffix = qs.toString() ? `?${qs}` : ''
  return api.get<NotificationList>(`/api/v1/notifications${suffix}`)
}

/** Mark one notification read (idempotent); returns the fresh badge. */
export function markNotificationRead(id: string): Promise<NotificationUnread> {
  return api.post<NotificationUnread>(path`/api/v1/notifications/${id}/read`, {})
}

/** Mark every unread notification read; the badge returns to zero. */
export function markAllNotificationsRead(): Promise<NotificationUnread> {
  return api.post<NotificationUnread>('/api/v1/notifications/read-all', {})
}

/** An outside channel the person can switch (BE-276). The bell is no outside channel and has no switch. */
export type NotificationChannel = 'telegram' | 'email'

/** The switches of the outside channels; a channel the person has no address on is absent. */
export type NotificationChannelSwitches = Partial<Record<NotificationChannel, boolean>>

/** Category keys the VELO profile declares (comms-profile/types.yaml).
 *  The facade emits one boolean per declared category; unknown future
 *  categories flow through untouched. */
export interface NotificationPrefsResponse {
  categories: Record<string, boolean>
  /** BE-276: only the outside channels the person has an address on (Telegram with a
   *  Telegram account, email with a confirmed address). A channel that is not here
   *  has no switch. The key is absent while comms does not send it. */
  channels?: NotificationChannelSwitches
  schedule: { from: string; to: string; days: string[] } | null
  timezone: string | null
}

/** Partial notification-prefs write: only the parts sent change; a present schedule replaces fully. */
export interface NotificationPrefsUpdate {
  categories?: Record<string, boolean>
  /** Only the channels named change. A channel with no address of the person is a 422 `channel_unavailable`. */
  channels?: NotificationChannelSwitches
  schedule?: { from: string; to: string; days: string[] } | null
}

/** Read the notification preferences: category toggles, delivery window, timezone. */
export function getNotificationPrefs(): Promise<NotificationPrefsResponse> {
  return api.get<NotificationPrefsResponse>('/api/v1/notifications/prefs')
}

/** Partially update the notification preferences; returns the full preferences. */
export function updateNotificationPrefs(
  body: NotificationPrefsUpdate,
): Promise<NotificationPrefsResponse> {
  return api.put<NotificationPrefsResponse>('/api/v1/notifications/prefs', body)
}
