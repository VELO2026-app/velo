<!--
  VELO Frontend -- NotificationSettings (T-26; shared since FE-428)

  The notification preferences of the signed-in person: the master switch, the
  categories and the outside channels. Two screens draw it -- the student's
  NotificationsView on a phone, and the web console's own-notifications screen
  (views/console/ConsoleNotificationsView.vue) for an admin at a computer -- so
  the two can never differ in what they offer. The master's screen is its own
  (views/master/MasterNotificationsView.vue).

  Owner ruling 2026-08-13 (option A): THE SCREEN FOLLOWS THE MACHINE -- the rows
  ARE the categories the comms service can actually mute, and nothing on the
  screen is allowed to lie.

  WHAT CHANGED AND WHY. The four rows here used to be push /
  practice_reminders / master_messages / support_messages, saved into
  credentials["notifications"] on our own backend. Nothing downstream ever
  read that store, so a user who muted was not muted. Delivery is decided by
  comms, by CATEGORY, so the rows are now categories:

    reminders         -- booking reminders (3d / 24h / 1h / 10m) + the post-practice
                         feedback and review prompts
    bookings          -- confirmations, cancellations, reschedules, waitlist
    msg_participants  -- chat messages and thread-closed notices. The two old
                         message rows (master messages / support messages)
                         MERGED into one because they were always ONE category:
                         comms picks the category by which SIDE of a thread you
                         are on, and a student is always the client side.
    schools           -- announcements of the schools the person belongs to,
                         plus joins and appointment outcomes for a curator
                         (comms-profile/types.yaml). Drawn only where the
                         instance turns the `schools` option on.
    finance           -- wallet top-ups and withdrawal outcomes

  `push` was not deleted, it was REDEFINED. It could never work as a channel
  switch -- comms preferences have no channel axis at all -- so it became the
  master switch: silence everything.

  THE MASTER SWITCH IS DERIVED, NEVER STORED. There is no "mute all" flag in
  comms and a second place of truth is exactly what the ruling forbade, so its
  position is computed: it reads OFF exactly when every shown category is
  muted. Re-enabling one row therefore lifts it by itself -- ruled acceptable
  because it is TRUE ("everything is off right now"), and when that stops
  being true the switch must show it. Rows stay LIVE while silenced, so one
  category can come back without losing the rest.

  NOT EVERY CATEGORY. `msg_support` is a declared comms category but it reaches
  whoever OPERATES a thread -- a master -- never a student. It has no row and
  silence-everything does not touch it: a switch whose blast radius exceeds
  what it displays breaks "nothing lies" from the other side.

  BACKEND: GET/PUT /api/v1/notifications/prefs (api/notifications.ts) -> the
  comms proxy, which stamps recipient_id from the session. No mapping table --
  the rows already speak category names. credentials["notifications"] is gone.

  FE-286 (BE-276): under the categories, the switches of the outside channels
  (email, Telegram) -- components/shared/NotificationChannels.vue. It shows only
  the channels the read answer names, and it is drawn with the rest, so it has
  no loading or failed state of its own.

  The root is a column with the gap between the blocks; the screen that draws it
  adds its own padding or width.
-->

<template>
  <div class="notification-settings">
    <!-- Nothing below is drawn until the settings are read (FE-242, FE-258): a
         switch shown before the answer, or after a failed one, would be a default
         passing for the user's own setting, and a flip of it would overwrite the
         real one. -->
    <div v-if="loadStatus === 'loading'" class="notification-settings__loader">
      <VLoader size="md" />
    </div>
    <LoadErrorState v-else-if="loadStatus === 'failed'" variant="primary" @retry="loadPrefs" />
    <template v-else>
      <div class="notification-settings__row">
        <div class="notification-settings__text">
          <span class="notification-settings__label">{{
            t('user.screens.notifications.title')
          }}</span>
          <span class="notification-settings__sub">{{
            t('user.screens.notifications.muteHint')
          }}</span>
        </div>
        <VSwitch
          :model-value="anyEnabled"
          :disabled="!interactive || savingKey !== ''"
          :aria-label="t('user.screens.notifications.title')"
          @update:model-value="onMasterToggle"
        />
      </div>

      <div class="notification-settings__section">
        <h2 class="notification-settings__section-title">
          {{ t('user.screens.notifications.whatToSend') }}
        </h2>
        <div v-for="row in rows" :key="row.key" class="notification-settings__row">
          <div class="notification-settings__text">
            <span class="notification-settings__label">{{ row.label }}</span>
            <span class="notification-settings__sub">{{ row.sub }}</span>
          </div>
          <VSwitch
            :model-value="categories[row.key] ?? true"
            :disabled="!isControllable(row.key) || savingKey !== ''"
            :aria-label="row.label"
            @update:model-value="(value) => onRowToggle(row.key, value)"
          />
        </div>
      </div>

      <NotificationChannels :channels="channels" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted, reactive, ref } from 'vue'
import { VSwitch, VLoader } from '@/components/ui'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import NotificationChannels from '@/components/shared/NotificationChannels.vue'
import {
  getNotificationPrefs,
  updateNotificationPrefs,
  type NotificationChannelSwitches,
} from '@/api/notifications'

const toast = useToast()

type CategoryKey = 'reminders' | 'bookings' | 'msg_participants' | 'schools' | 'finance'

// The comms categories this screen governs, in display order. This list is
// ALSO the definition of "everything" for the master switch -- msg_support is
// deliberately absent (see the header). A computed, so the words follow a
// change of the app's language while the screen is open.
// PROVISIONAL WORDING -- proposed, NOT ruled by the owner. He answered the
// behavioural questions on 2026-08-13 and said nothing about the strings,
// and silence is not approval. Every label below is a one-line edit; keep
// it that way and do not treat any of them as final.
const rows = computed<{ key: CategoryKey; label: string; sub: string }[]>(() => [
  {
    key: 'reminders',
    label: t('user.screens.notifications.practiceReminders'),
    sub: t('user.screens.notifications.practiceRemindersHint'),
  },
  {
    key: 'bookings',
    label: t('user.screens.notifications.bookings'),
    sub: t('user.screens.notifications.bookingsHint'),
  },
  {
    key: 'msg_participants',
    label: t('user.screens.notifications.messages'),
    sub: t('user.screens.notifications.messagesHint'),
  },
  ...(isOptionEnabled('schools')
    ? [
        {
          key: 'schools' as const,
          // The tab's own word: a skin that calls them groups renames both.
          label: t('tabs.schools'),
          sub: t('user.screens.notifications.schoolsHint'),
        },
      ]
    : []),
  {
    key: 'finance',
    label: t('user.screens.notifications.wallet'),
    sub: t('user.screens.notifications.walletHint'),
  },
])

// Server state. Empty until the first successful load; a category the server
// does not report is one we cannot honestly control, so its row is disabled
// rather than shown as a working switch.
const categories = reactive<Record<string, boolean>>({})
// The outside channels the person has an address on (FE-286); the block that
// draws them is drawn only with the rest, after the first read.
const channels = ref<NotificationChannelSwitches>()
/**
 * Where the first read stands: no rows are drawn until it answers (see the
 * template), and a failed one is retried through `loadPrefs`.
 */
const loadStatus = ref<'loading' | 'ready' | 'failed'>('loading')
const savingKey = ref<string>('')

// A row is controllable only when comms actually reported its category.
function isControllable(key: string): boolean {
  return key in categories
}

// The rows we may write: shown AND reported. Writing a category comms does not
// declare would be a 422, and writing one we do not show would exceed the
// switch's blast radius.
const writable = computed(() => rows.value.filter((row) => isControllable(row.key)))

// The master switch, derived rather than stored: ON while anything is still
// enabled, OFF exactly when every shown category is muted.
const anyEnabled = computed(() => writable.value.some((row) => categories[row.key]))

const interactive = computed(() => writable.value.length > 0)

async function loadPrefs(): Promise<void> {
  loadStatus.value = 'loading'
  try {
    const prefs = await getNotificationPrefs()
    for (const row of rows.value) {
      const enabled = prefs.categories[row.key]
      if (enabled !== undefined) {
        categories[row.key] = enabled
      }
    }
    channels.value = prefs.channels
    loadStatus.value = 'ready'
  } catch (error) {
    // comms down (502/504) or this recipient not synced yet (404). No row is
    // drawn: the defaults were never the user's settings, and a flip of them
    // would overwrite the real ones. The error state offers Retry. (The master
    // screen differs on purpose: it keeps its switches live on a failed read,
    // an owner decision that stands.)
    loadStatus.value = 'failed'
    toast.error(t('user.screens.notifications.toast.loadFailed'))
    console.warn('notification prefs load failed', error)
  }
}
onMounted(loadPrefs)

async function persist(
  next: Partial<Record<CategoryKey, boolean>>,
  previous: Partial<Record<CategoryKey, boolean>>,
  key: string,
): Promise<void> {
  // Optimistic: apply now, revert on failure, so the switch never shows a
  // state the server did not accept.
  Object.assign(categories, next)
  savingKey.value = key
  try {
    await updateNotificationPrefs({ categories: next })
  } catch (error) {
    Object.assign(categories, previous)
    toast.error(t('user.screens.notifications.toast.saveFailed'))
    console.warn('preference save failed', error)
  } finally {
    savingKey.value = ''
  }
}

function snapshot(shown: readonly { key: CategoryKey }[]): Partial<Record<CategoryKey, boolean>> {
  const out: Partial<Record<CategoryKey, boolean>> = {}
  for (const row of shown) {
    const v = categories[row.key]
    if (v !== undefined) out[row.key] = v
  }
  return out
}

function onRowToggle(key: CategoryKey, value: boolean): void {
  if (!isControllable(key) || savingKey.value) return
  void persist({ [key]: value }, { [key]: categories[key] }, key)
}

function onMasterToggle(value: boolean): void {
  if (!interactive.value || savingKey.value) return
  const shown = writable.value
  const next: Partial<Record<CategoryKey, boolean>> = {}
  for (const row of shown) next[row.key] = value
  void persist(next, snapshot(shown), '__master__')
}
</script>

<style scoped>
.notification-settings {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.notification-settings__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-5) 0;
}

.notification-settings__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.notification-settings__section-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.notification-settings__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: 51px;
  padding: var(--space-3) var(--velo-inset-row);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
}

.notification-settings__text {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-3);
  min-width: 0;
}

.notification-settings__label {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.notification-settings__sub {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
  line-height: 1.25;
}
</style>
