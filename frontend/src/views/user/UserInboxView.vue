<!--
  VELO Frontend -- UserInboxView (FE-11 bell)

  The user dashboard's bell feed -- the user-zone mirror of the master's
  T-26 inbox (MasterInboxView.vue), reached by tapping the bell
  (UserDashboardView.vue's onBell). Same comms-proxy endpoints, same rows
  (NotificationRow), same copy: the title, empty state and read-all wording
  (i18n:user.screens.userInbox.readAll) was owner-confirmed for the master
  inbox (PROMPT №703) and carries
  over verbatim.

  DEEP LINKS (owner ruling, FE-11): a tap navigates AND marks the row read.
  The map follows velo's own action vocabulary (the emit sites name the
  intent): open_practice / confirm_waitlist -> the practice page,
  open_feedback -> the feedback screen, open_wallet -> top-up, open_thread
  -> THAT message dialog (msg.* emitted by comms' messaging engine; without
  a thread reference it falls back to the messages list). An unmapped action
  or a missing/malformed id falls back to mark-read-only -- honest, never a
  broken route. The MASTER inbox routes by the same vocabulary into
  master-zone routes (2026-09-08; the old T-26 tap=read boundary is
  lifted -- see MasterInboxView.vue).
  PAGINATION: deliberately absent -- one page (comms default limit 20);
  "load more" is future scope.

  TYPE SLIDER (owner ask): all / messages / events / other (i18n:common.all,
  i18n:user.screens.userInbox.filter.messages,
  i18n:user.screens.userInbox.filter.events, i18n:common.other), a
  client-side view filter over the ONE loaded page. Buckets follow velo's
  own emit vocabulary: msg.* = the messaging engine; booking.* / practice.* /
  waitlist.* = practice life; the "other" bucket (i18n:common.other) = the
  complement (finance and every
  future kind with no tab of its own) -- the vocabulary grows, so prefixes,
  not an enum. All four tabs are seen at once, sized by their labels, with no
  sideways swipe (FE-345, VSegmentTrack fit).

  Route: /user/notifications (name: 'user-inbox') -- deliberately NOT
  'user-notifications': that name is already the preference screen at
  profile/notifications (NotificationsView.vue).
-->

<template>
  <div class="user-inbox">
    <VHeader :title="t('user.screens.userInbox.title')" show-back @back="router.back()">
      <template v-if="unread > 0" #action>
        <button type="button" class="user-inbox__read-all" @click="markAll">
          {{ t('user.screens.userInbox.readAll') }}
        </button>
      </template>
    </VHeader>

    <!-- Skeleton rows held for a visible minimum, then crossfaded into
         whichever state lands (VLoadingSwap). -->
    <VLoadingSwap :pending="loading" memory-key="inbox">
      <template #skeleton>
        <div class="user-inbox__list">
          <VSkeletonRow v-for="i in skeletons" :key="i" />
        </div>
      </template>

      <div v-if="error" class="user-inbox__center">
        <VEmptyState :title="t('common.loadFailed')" :description="error">
          <template #icon>
            <IconBellPlain :size="48" />
          </template>
        </VEmptyState>
        <VButton size="sm" @click="load()">{{ t('common.retry') }}</VButton>
      </div>

      <VEmptyState v-else-if="items.length === 0" :title="t('user.screens.userInbox.empty.text')">
        <template #icon>
          <IconBellPlain :size="48" />
        </template>
      </VEmptyState>

      <template v-else>
        <!-- Type slider: a view filter, not a refetch -- one page is loaded and
             sliced locally. Only rendered when the feed itself has rows. -->
        <VSegmentTrack
          v-model="filter"
          :options="FILTER_OPTIONS"
          variant="tabs"
          fit
          class="user-inbox__filter"
          :aria-label="t('user.screens.userInbox.typeFilter.label')"
        />

        <div v-if="visibleItems.length === 0" class="user-inbox__center">
          <p class="user-inbox__filter-empty">{{ t('user.screens.userInbox.categoryEmpty') }}</p>
        </div>

        <div v-else class="user-inbox__list">
          <NotificationRow
            v-for="item in visibleItems"
            :key="item.id"
            :title="item.title"
            :body="item.body"
            :sent-at="item.sent_at"
            :unread="item.read_at === null"
            :icon="item.type.startsWith('msg.') ? 'message' : 'event'"
            :expandable="routeFor(item) === null"
            @open="onRow(item)"
          />
        </div>
      </template>
    </VLoadingSwap>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import { VButton, VEmptyState, VLoadingSwap, VSegmentTrack, VSkeletonRow } from '@/components/ui'
import { IconBellPlain } from '@/components/icons'
import NotificationRow from '@/components/shared/NotificationRow.vue'
import { useToast } from '@/composables/useToast'
import { useRememberedCount } from '@/composables/useRememberedCount'
import { extractApiError } from '@/composables/useApiError'
import { useQueryCache } from '@pinia/colada'
import { applyUnread } from '@/composables/queries/notifications'
import { useAuthStore } from '@/stores/auth'
import { useInboxViewStore, type InboxFilter } from '@/stores/inboxView'
import { lastNavigationWasPop } from '@/router/viewTransition'
import { isOptionEnabled } from '@/platform/instance'
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationItem,
} from '@/api/notifications'

const router = useRouter()
const toast = useToast()
// The dashboard bell's presence dot (UserDashboardView) reads the badge
// entry (queries/notifications.ts); every server-confirmed badge below keeps it in step with this screen's
// actions.
const queryCache = useQueryCache()
const auth = useAuthStore()

// FE-481: after "Back" from an opened notification the tab and the last
// answer come back (the layout restores the scroll offset); a fresh visit
// starts on «All» and asks the server.
const memory = useInboxViewStore()
/** A remembered answer younger than this is shown as is, with no refetch. */
const FRESH_MS = 30_000
const generation = memory.currentGeneration()
const restored = lastNavigationWasPop() ? memory.snapshot : null
if (restored === null) memory.filter = 'all'
/** Fetch time of the rows on screen; only a successful answer sets it. */
let fetchedAt = restored?.at ?? 0
/** Whether the rows on screen are a server answer (a failed first load is not one). */
let hasAnswer = restored !== null

const loading = ref(restored === null)
const error = ref<string | null>(null)
const items = ref<NotificationItem[]>(restored ? restored.items.map((i) => ({ ...i })) : [])
// Skeleton in the size of the last answer (see useRememberedCount).
const skeletons = useRememberedCount(
  'inbox',
  () => items.value.length,
  () => !loading.value,
  {
    fallback: 5,
    max: 5,
  },
)
const unread = ref(restored?.unread ?? 0)

// -- Type slider (all / messages / events / other; labels via
// common.all / user.screens.userInbox.filter.messages /
// user.screens.userInbox.filter.events / common.other) -----------------------
// A client-side view filter. Buckets are PREFIX rules over velo's emit
// vocabulary (see header): msg.* = messages; booking.*/practice.*/waitlist.*
// = practice life; "other" = everything else (finance, future kinds).
const FILTER_OPTIONS: ReadonlyArray<{ value: InboxFilter; label: string }> = [
  { value: 'all', label: t('common.all') },
  { value: 'messages', label: t('user.screens.userInbox.filter.messages') },
  { value: 'events', label: t('user.screens.userInbox.filter.events') },
  { value: 'other', label: t('common.other') },
]
// The tab lives in the store (FE-481), so it survives leaving the screen.
const filter = computed<InboxFilter>({
  get: () => memory.filter,
  set: (value) => {
    memory.filter = value
  },
})

const EVENT_PREFIXES = ['booking.', 'practice.', 'waitlist.'] as const

function isEvent(type: string): boolean {
  return EVENT_PREFIXES.some((p) => type.startsWith(p))
}

const visibleItems = computed((): NotificationItem[] => {
  if (filter.value === 'messages') {
    return items.value.filter((i) => i.type.startsWith('msg.'))
  }
  if (filter.value === 'events') {
    return items.value.filter((i) => isEvent(i.type))
  }
  if (filter.value === 'other') {
    return items.value.filter((i) => !i.type.startsWith('msg.') && !isEvent(i.type))
  }
  return items.value
})

/** Keep the rows for a "Back"; never a failed load, never after the account changed. */
function remember(): void {
  if (!hasAnswer) return
  memory.remember(items.value, unread.value, fetchedAt, generation)
}

/** The account changed since this screen opened: its answers belong to nobody now. */
function stale(): boolean {
  return generation !== memory.currentGeneration()
}

/** Fetch the feed; `quiet` refreshes behind rows already on screen: no skeleton, and a failure keeps them. */
async function load(quiet = false): Promise<void> {
  if (!quiet) loading.value = true
  error.value = null
  try {
    const page = await listNotifications()
    if (stale()) return
    items.value = page.items
    unread.value = page.unread
    applyUnread(queryCache, page.unread)
    hasAnswer = true
    fetchedAt = Date.now()
    remember()
  } catch (e) {
    if (stale()) return
    if (!quiet) error.value = extractApiError(e, t('common.tryAgain'))
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  if (restored === null) {
    void load()
    return
  }
  if (Date.now() - restored.at >= FRESH_MS) void load(true)
})
onBeforeUnmount(remember)

// Optimistic: flip locally, revert on failure so the row never shows a state
// the server did not accept -- same shape as MasterInboxView.vue (T-26).
async function markOne(item: NotificationItem): Promise<void> {
  if (item.read_at !== null) return // already read -- nothing to mark, no call
  const previousReadAt = item.read_at
  const previousUnread = unread.value
  item.read_at = new Date().toISOString()
  unread.value = Math.max(0, unread.value - 1)
  try {
    const result = await markNotificationRead(item.id)
    if (stale()) return
    unread.value = result.unread
    applyUnread(queryCache, result.unread)
  } catch (e) {
    if (stale()) return
    item.read_at = previousReadAt
    unread.value = previousUnread
    toast.error(extractApiError(e, t('user.screens.userInbox.toast.markReadFailed')))
  }
  // After the screen is gone the snapshot must follow the confirmed state.
  remember()
}

async function markAll(): Promise<void> {
  const previous = items.value.map((i) => i.read_at)
  const previousUnread = unread.value
  const now = new Date().toISOString()
  items.value.forEach((i) => {
    if (i.read_at === null) i.read_at = now
  })
  unread.value = 0
  try {
    const result = await markAllNotificationsRead()
    if (stale()) return
    unread.value = result.unread
    applyUnread(queryCache, result.unread)
  } catch (e) {
    if (stale()) return
    items.value.forEach((i, idx) => {
      i.read_at = previous[idx] ?? null
    })
    unread.value = previousUnread
    toast.error(extractApiError(e, t('user.screens.userInbox.toast.markReadFailed')))
  }
  remember()
}

// -- Deep links -----------------------------------------------------------------
// The routing key is action_data.action -- velo's emit sites NAME the intent
// (open_practice / open_feedback / confirm_waitlist / open_wallet), so the map
// is over actions, not notification types. IDs are narrowed from unknown at
// this boundary; a missing/malformed id means mark-read-only, never a push
// with an undefined param.
function routeFor(
  item: NotificationItem,
): { name: string; params?: Record<string, string>; query?: Record<string, string> } | null {
  // No verb is the empty verb: it falls to the default arm like any unknown one.
  const action = item.action_data?.action ?? ''
  const params = item.action_data?.params ?? {}
  const practiceId = typeof params.practice_id === 'string' ? params.practice_id : null

  // Links (3 October): every school notice carries open_school with
  // school_id and opens the school page -- the Telegram button does the same.
  // The one exception is the block notice: the school is closed to the
  // person it is about, so it stays mark-read only (BE-79 (2)).
  if (item.type === 'school.member_blocked') return null

  // BE-104: a rejection reads its verdict -- master-pending's rejected
  // screen shows the reason and the reapply path (-> master-apply).
  // The TYPE decides, as above: the same open_master_application verb from
  // BE-59 or master.application_submitted keeps the apply route below (its
  // guard sends a rejected applicant to the wizard, which has no reason).
  if (item.type === 'master.rejected' && action === 'open_master_application') {
    return { name: 'master-pending' }
  }

  switch (action) {
    case 'open_school':
      // FE-151: with the schools option off the row is mark-read only.
      if (!isOptionEnabled('schools')) return null
      return typeof params.school_id === 'string' && params.school_id
        ? { name: 'user-school', params: { id: params.school_id } }
        : null
    case 'open_master_offer':
      // Links: school.master_offered has its own verb now -- the
      // consent screen, by school_id (it used to be a type check on the
      // school-page verb).
      if (!isOptionEnabled('schools')) return null
      return typeof params.school_id === 'string' && params.school_id
        ? { name: 'school-master-offer', params: { id: params.school_id } }
        : null
    case 'open_practice':
      return practiceId ? { name: 'practice-detail', params: { id: practiceId } } : null
    case 'confirm_waitlist': {
      // Links: the spot-freed notification (kind waitlist.spot_available) --
      // its own confirm screen, by waitlist_id.
      const waitlistId = typeof params.waitlist_id === 'string' ? params.waitlist_id : null
      return waitlistId ? { name: 'waitlist-confirm', params: { id: waitlistId } } : null
    }
    case 'open_feedback':
      return practiceId ? { name: 'user-feedback', params: { practiceId } } : null
    case 'open_wallet':
      // tz-whitelabel §4: an instance with the payments option off (FE-151) has no
      // wallet route -- the tap degrades to no navigation, not the 404.
      return isOptionEnabled('payments') ? { name: 'user-topup' } : null
    case 'open_master_application':
      // BE-59: the «get verified» half of the master-appointment story --
      // the verb was named by the backend for exactly this mapping; the
      // apply wizard (and its applyGuard) owns what happens next.
      return { name: 'master-apply' }
    case 'open_master_zone':
      // BE-104 master.verified to a role='user' account: master-pending's
      // approved screen (i18n:masterScreens.masterPending.approved.title)
      // does the switch via its enter-cabinet CTA
      // (i18n:masterScreens.masterPending.enterCabinet).
      // Without the capability (revoked before the tap) there is no zone to
      // open -- mark-read-only.
      return auth.allowedRoles.includes('master') ? { name: 'master-pending' } : null
    case 'open_support':
      // BE-104 master.suspended: the decision was an admin's -- the next step
      // is a word with support, not a new application.
      return { name: 'user-support' }
    case 'open_thread': {
      // A message notification names ITS dialog. The action name/param are the
      // stand-stub contract for now -- the real comms msg.* vocabulary must be
      // confirmed against comms when it is reachable (FE follow-up note).
      const threadId = typeof params.thread_id === 'string' ? params.thread_id : null
      return threadId ? { name: 'user-chat', params: { id: threadId } } : null
    }
    case 'open_support_rating': {
      // FE-107 / BE-162 delivery 3: the rating question
      // (i18n:chat.rating.title) -- the rating sheet on
      // THAT resolved ticket. The chat route resolves the ticket id to the
      // person's one support row; ?rate=1 asks the sheet to open on the
      // ticket the notification named (the route's own id).
      const threadId = typeof params.thread_id === 'string' ? params.thread_id : null
      return threadId ? { name: 'user-chat', params: { id: threadId }, query: { rate: '1' } } : null
    }
    default:
      // msg.* without a thread reference: the messages list, one hop away.
      return item.type.startsWith('msg.') ? { name: 'user-messages' } : null
  }
}

/** Tap = navigate + mark read. Navigation always happens (a read row is a
 *  link too); the read-mark itself is idempotent via markOne's guard. */
function onRow(item: NotificationItem): void {
  void markOne(item)
  const target = routeFor(item)
  if (target) void router.push(target)
}
</script>

<style scoped>
.user-inbox {
  display: flex;
  flex-direction: column;
  margin: calc(-1 * var(--space-4));
}

.user-inbox__center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) 0;
}

/* Frosted track (owner ask): the tab-dock frost recipe (VTabBar -- white over
   blur+saturate) instead of the default blue tint. Scoped to THIS screen's
   slider only; VSegmentTrack keeps its approved look everywhere else. The
   extra .user-inbox ancestor lifts specificity above the component's own
   .v-segment-track[data-v] so the override cannot lose on style order. */
.user-inbox .user-inbox__filter {
  background: var(--velo-glass-white-25);
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
}

.user-inbox__filter {
  /* Top gap under the floating header island (owner 2026-10-01: the row sat
     pressed too hard against the island) -- the screen's own negative-margin
     container leaves the control row flush with the island otherwise. */
  margin: var(--space-4) var(--space-4) var(--space-3);
}

.user-inbox__filter-empty {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  text-align: center;
  padding: 0 var(--space-4);
}

.user-inbox__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--space-4) var(--space-8);
}

.user-inbox__read-all {
  background: none;
  border: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-primary);
  cursor: pointer;
  padding: var(--space-2);
}
</style>
