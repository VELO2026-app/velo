<!--
  VELO Frontend -- MasterNotificationsView (Phase-3 Master DS)

  Master-side notification preferences, reached from the master profile hub
  (i18n:masterScreens.masterProfile.menu.notifications). Operator decision
  2026-06-13 (B1=B): this is a SEPARATE master-only screen, NOT the shared
  user NotificationsView. The master design is
  far richer (bookings / schools / messages + a delivery schedule); the user
  view stays untouched (user role is frozen).

  Grouped on/off rows (label + optional sub + VSwitch) plus the delivery
  schedule block (i18n:masterScreens.masterNotifications.schedule): a
  from/to delivery window (VSelect) and a VDayPicker.

  BACKEND (Phase 6 / T1): the CATEGORY toggles and the schedule now read and
  write the comms service through the velo proxy
  (GET/PUT /api/v1/notifications/prefs, api/notifications.ts). Mapping, per
  the locked grid §3 (Velo-Comms-Integration-Design.md):
    new_booking + booking_cancelled -> category `bookings` (ONE category --
        the two rows flip together; the split is a profile edit later)
    reminder                        -> category `reminders`
    msg_participants / msg_support  -> their own categories
    schedule                        -> comms quiet hours (the proxy converts
        the delivery-window semantics both ways)
  The former stub rows (new_checkin /
  new_feedback / ai_summary / monthly_report: no comms types, a disabled
  switch and a "soon" badge) were removed by owner decision (FE-261); when
  comms gets their types, add them back as ordinary category rows.

  FE-76 (comms schedule 2.0.0, BE-36): the wire contract is unchanged, but
  an unticked day now means TOTAL silence for that day (owner decision
  2026-09-16: "a ticked day is when messages come, not when they DON'T").
  Three screen-side consequences, all below: the DEFAULT is all seven days
  (a master who never opened this screen must not silently lose the
  weekend), a hint under the day card spells out what an unticked day
  means, and the proxy's 400 `delivery_window_empty` (from == to) is shown
  AT the time row (VFieldError) instead of the generic save toast.

  FE-286 (BE-276): between the categories and the schedule, the switches of the
  outside channels (email, Telegram), components/shared/NotificationChannels.vue.

  Route: /master/profile/notifications (name 'master-notifications',
  meta.hideTabBar — back-nav settings sub-screen, no tab bar per the design).
-->
<template>
  <div class="master-notifications">
    <VHeader
      :title="t('masterScreens.masterNotifications.title')"
      show-back
      @back="backOrHome(router, 'master-dashboard')"
    />

    <div class="master-notifications__content">
      <section v-for="group in groups" :key="group.title" class="mn-section">
        <h2 class="mn-section__title">{{ group.title }}</h2>
        <div v-for="row in group.rows" :key="row.key" class="mn-card">
          <div class="mn-card__text">
            <span class="mn-card__title">{{ row.label }}</span>
            <span v-if="row.sub" class="mn-card__sub">{{ row.sub }}</span>
          </div>
          <VSwitch
            :model-value="isOn(row.key)"
            :aria-label="row.label"
            @update:model-value="(v) => onToggle(row.key, v)"
          />
        </div>
      </section>

      <!-- FE-286: the block draws nothing until a read named channels; a failed read names none. -->
      <NotificationChannels :channels="channels" />

      <!-- Delivery schedule -->
      <section class="mn-section">
        <h2 class="mn-section__title">
          {{ t('masterScreens.masterNotifications.schedule') }}
        </h2>
        <!-- FE-528: a save replaces the whole schedule, so none of it is offered until it is read. -->
        <div v-if="loadStatus === 'loading'" class="mn-loader">
          <VLoader size="md" />
        </div>
        <LoadErrorState v-else-if="loadStatus === 'failed'" @retry="loadPrefs" />
        <template v-else>
          <p class="mn-section__sub">
            {{ t('masterScreens.masterNotifications.receiveFrom') }}
          </p>
          <div class="mn-sched">
            <button
              type="button"
              class="mn-sched__field velo-field-trigger"
              :aria-invalid="!!scheduleTimeError || undefined"
              :aria-describedby="scheduleTimeError ? 'err-sched-time' : undefined"
              @click="openTimePicker('from', $event)"
            >
              {{ schedule.from }}
            </button>
            <span class="mn-sched__sep">{{ t('masterScreens.masterNotifications.to') }}</span>
            <button
              type="button"
              class="mn-sched__field velo-field-trigger"
              :aria-invalid="!!scheduleTimeError || undefined"
              :aria-describedby="scheduleTimeError ? 'err-sched-time' : undefined"
              @click="openTimePicker('to', $event)"
            >
              {{ schedule.to }}
            </button>
          </div>
          <VFieldError id="err-sched-time" :message="scheduleTimeError" />
          <div class="mn-days-card">
            <VDayPicker
              :model-value="schedule.days"
              :aria-label="t('masterScreens.masterNotifications.deliveryDays')"
              @update:model-value="onScheduleDays"
            />
          </div>
          <p class="mn-days-hint">
            {{ t('masterScreens.masterNotifications.daysHint') }}
          </p>
        </template>
      </section>
    </div>

    <TimePickerSheet
      :open="timePickerOpen"
      :model-value="schedule[timePickerEdge]"
      :title="t('masterScreens.masterNotifications.deliveryTime')"
      @update:model-value="onTimePicked"
      @close="timePickerOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { backOrHome } from '@/router/backOrHome'
import { t } from '@/locales'
import { computed, onMounted, onScopeDispose, reactive, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import { VSwitch, VDayPicker, VFieldError, VLoader } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import TimePickerSheet from '@/components/shared/TimePickerSheet.vue'
import NotificationChannels from '@/components/shared/NotificationChannels.vue'
import {
  getNotificationPrefs,
  updateNotificationPrefs,
  type NotificationChannelSwitches,
} from '@/api/notifications'
import { ApiResponseError } from '@/api/client'
import { errorMessage } from '@/api/errorMessages'
import { useToast } from '@/composables/useToast'
import { focusPressedTrigger } from '@/utils/focusPressedTrigger'
import { queuedWritesSettled, writeInTurn } from './notificationWriteTurns'

const router = useRouter()
const toast = useToast()

// --- Toggle rows -----------------------------------------------------------
// Forward-looking keys (not yet in the typed NotificationSettings contract; see
// the file header), grouped exactly as the operator design.
type ToggleKey =
  'new_booking' | 'booking_cancelled' | 'reminder' | 'msg_participants' | 'msg_support' | 'schools'

interface Row {
  key: ToggleKey
  label: string
  sub?: string
}
interface Group {
  title: string
  rows: Row[]
}

// A computed, so the words follow a change of the app's language while the
// screen is open.
const groups = computed<Group[]>(() => [
  {
    title: t('masterScreens.masterNotifications.category.practices'),
    rows: [
      {
        key: 'new_booking',
        label: t('masterScreens.masterNotifications.events.newBooking'),
        sub: t('masterScreens.masterNotifications.events.someoneBooked'),
      },
      {
        key: 'booking_cancelled',
        label: t('masterScreens.masterNotifications.events.bookingCancelled'),
        sub: t('masterScreens.masterNotifications.events.someoneCancelled'),
      },
      {
        key: 'reminder',
        label: t('masterScreens.masterNotifications.events.reminder'),
        sub: t('masterScreens.masterNotifications.events.reminderText'),
      },
    ],
  },
  {
    title: t('masterScreens.masterNotifications.category.schools'),
    // FE-67 (BE-25): the schools comms category -- member_joined plus
    // both school-master appointment outcomes (comms-profile/types.yaml).
    rows: [
      {
        key: 'schools',
        label: t('masterScreens.masterNotifications.events.schoolEvents'),
        sub: t('masterScreens.masterNotifications.events.joinsAndAppointments'),
      },
    ],
  },
  {
    title: t('masterScreens.masterNotifications.category.messages'),
    // P-2 (H-T2-UI): labels follow the RECEIVER side of the msg.* axis
    // (comms app/notifier.py:214-232): a thread's OPERATOR -- the master --
    // receives students' chat messages as msg.support_message -> category
    // msg_support, REGARDLESS of thread form; msg_participants reaches the
    // master only where they are the CLIENT of somebody else's thread. The
    // old labels ("From participants" / "From support") said the opposite
    // of what the toggles do. msg_support first: it is the one that matters
    // to a master. Texts approved by Master-chat (T-10); wording is the
    // boss's to replay after the show -- a two-line edit here.
    rows: [
      {
        key: 'msg_support',
        label: t('masterScreens.masterNotifications.events.studentMessages'),
        sub: t('masterScreens.masterNotifications.events.newMessages'),
      },
      {
        key: 'msg_participants',
        label: t('masterScreens.masterNotifications.events.supportReplies'),
        sub: t('masterScreens.masterNotifications.events.chatsYouAuthor'),
      },
    ],
  },
])

type Category = 'bookings' | 'reminders' | 'msg_participants' | 'msg_support' | 'schools'

// toggle key -> comms category (T1).
const CATEGORY_BY_KEY: Record<ToggleKey, Category> = {
  new_booking: 'bookings',
  booking_cancelled: 'bookings',
  reminder: 'reminders',
  msg_participants: 'msg_participants',
  msg_support: 'msg_support',
  schools: 'schools',
}

// What the server holds, as far as the screen knows: a read, or a write it accepted.
// Defaults mirror the operator-approved design (all on).
const confirmed = reactive<Record<Category, boolean>>({
  bookings: true,
  reminders: true,
  msg_participants: true,
  msg_support: true,
  schools: true,
})
/** The category writes still in flight, oldest first. */
const writes = shallowRef<readonly { category: Category; value: boolean }[]>([])
/** Categories with a write accepted since the current read started: its answer may be older. */
const writtenSinceRead = new Set<Category>()

/** A switch shows its latest press while that is being written, else what the server holds. */
function isOn(key: ToggleKey): boolean {
  const category = CATEGORY_BY_KEY[key]
  const pending = writes.value.filter((write) => write.category === category).at(-1)
  return pending?.value ?? confirmed[category]
}

/** Where the read stands; the schedule block is drawn for `ready` only. */
const loadStatus = ref<'loading' | 'ready' | 'failed'>('loading')

// --- Outside channels (FE-286, BE-276) ---------------------------------------
// The channels the person has an address on, from the read. Unset until a read
// answered: unlike the toggles above, a switch for an address is never drawn
// from a default -- a failed read leaves the block out.
const channels = ref<NotificationChannelSwitches>()

// --- Delivery schedule -----------------------------------------------------
// FE-76: ALL SEVEN days on by default. Since comms 2.0.0 an unticked day is
// total silence (owner decision 2026-09-16), so a Mon-Fri default would mute
// the weekend of every master who never opened this screen -- a choice nobody
// made. The defaults are drawn only after a read that answered with no saved
// schedule; a saved one always replaces them wholesale.
const schedule = reactive<{ from: string; to: string; days: string[] }>({
  from: '08:00',
  to: '22:00',
  days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
})

// Wheel time-picker (operator 2026-06-19: switch the from/to dropdowns to the same
// scroll-wheel sheet as the practice form). One sheet, reused for both edges.
const timePickerOpen = ref(false)
const timePickerEdge = ref<'from' | 'to'>('from')

function openTimePicker(edge: 'from' | 'to', event: MouseEvent): void {
  focusPressedTrigger(event)
  timePickerEdge.value = edge
  timePickerOpen.value = true
}
function onTimePicked(value: string): void {
  schedule[timePickerEdge.value] = value
  timePickerOpen.value = false
  persistSchedule()
}

// --- Comms persistence (Phase 6 / T1) --------------------------------------
// Category toggles + schedule live in comms; loading merges the server state
// over the local defaults. A failed load
// (comms down -> 502/504, or the recipient not yet synced -> 404) leaves the
// category switches live on their defaults (owner decision, FE-258): each one
// writes its own category only. The schedule block offers Retry instead, as a
// save from its defaults would overwrite the whole saved schedule (FE-528).
async function loadPrefs(): Promise<void> {
  loadStatus.value = 'loading'
  writtenSinceRead.clear()
  try {
    const prefs = await getNotificationPrefs()
    for (const category of Object.values(CATEGORY_BY_KEY)) {
      // noUncheckedIndexedAccess: read once, narrow on the value --
      // an `in` guard does not narrow indexed access.
      const enabled = prefs.categories[category]
      if (enabled !== undefined && !writtenSinceRead.has(category)) {
        confirmed[category] = enabled
      }
    }
    channels.value = prefs.channels
    if (prefs.schedule) {
      schedule.from = prefs.schedule.from
      schedule.to = prefs.schedule.to
      schedule.days = prefs.schedule.days
    }
    loadStatus.value = 'ready'
  } catch (error) {
    loadStatus.value = 'failed'
    // H-R2 (3.6): a silent load failure left the screen showing defaults
    // the server never confirmed -- surface it (same tone as the
    // category handler below).
    toast.error(t('masterScreens.masterNotifications.toast.loadFailed'))
    console.warn('notification prefs load failed', error)
  }
}

// FE-528: a write an earlier visit left in the queue would land after this read, and
// this screen knows nothing of it, so the first read waits for the queue. Retry does
// not: by then the queue holds this screen's own writes, which it tracks.
let isLeft = false
onScopeDispose(() => {
  isLeft = true
})
onMounted(async () => {
  await queuedWritesSettled()
  // Left while waiting (a sign-out too): a read now could only toast over another screen.
  if (!isLeft) await loadPrefs()
})

// FE-76 §3.1: the proxy refuses from == to with 400 `delivery_window_empty`.
// That answer is ABOUT the times, so it goes to the from/to row as a
// VFieldError -- not to the generic save toast above the form.
const scheduleTimeError = ref('')

function persistSchedule(): void {
  // A fresh attempt clears the row; a repeated from == to brings it back.
  scheduleTimeError.value = ''
  updateNotificationPrefs({
    schedule: { from: schedule.from, to: schedule.to, days: [...schedule.days] },
  }).catch((error) => {
    if (error instanceof ApiResponseError && error.code === 'delivery_window_empty') {
      scheduleTimeError.value = errorMessage('delivery_window_empty')
      console.warn('schedule save rejected', error)
      return
    }
    // H-R2 (3.6): the schedule save failing silently meant the picker
    // showed a schedule the server never accepted.
    toast.error(t('masterScreens.masterNotifications.toast.scheduleSaveFailed'))
    console.warn('schedule save failed', error)
  })
}

// --- Handlers --------------------------------------------------------------
// Optimistic: the switch flips at once and, on a refusal, falls back to what the
// server holds (the screen must not lie about whether a category is muted).
// ONE `bookings` category is behind two rows, so they move together. The writes
// of one category go in turn (notificationWriteTurns.ts).
async function onToggle(key: ToggleKey, value: boolean): Promise<void> {
  const write = { category: CATEGORY_BY_KEY[key], value }
  writes.value = [...writes.value, write]
  try {
    await writeInTurn(write.category, () =>
      updateNotificationPrefs({ categories: { [write.category]: value } }),
    )
    confirmed[write.category] = value
    writtenSinceRead.add(write.category)
  } catch (error) {
    toast.error(t('masterScreens.masterNotifications.toast.saveFailed'))
    console.warn('preference save failed', error)
  } finally {
    writes.value = writes.value.filter((other) => other !== write)
  }
}
function onScheduleDays(days: string[]): void {
  schedule.days = days
  persistSchedule()
}
</script>

<style scoped>
.master-notifications {
  display: flex;
  flex-direction: column;
  /* Break out of the layout's content padding so VHeader spans full width —
     mirrors the sibling settings screens (NotificationsView/LanguageTimezone). */
  margin: calc(-1 * var(--space-4));
}

.master-notifications__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  /* Extra bottom space so the delivery schedule block
     (i18n:masterScreens.masterNotifications.schedule) isn't glued to the
     bottom edge (operator 2026-06-19). */
  padding: 0 var(--space-4) var(--space-8);
}

.mn-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.mn-section__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.mn-section__sub {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
  margin: calc(-1 * var(--space-1)) 0 0;
}

.mn-card {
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

.mn-card__text {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-3);
  min-width: 0;
}

.mn-card__title {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.mn-card__sub {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
  line-height: 1.25;
}

.mn-loader {
  display: flex;
  justify-content: center;
  padding: var(--space-5) 0;
}

.mn-sched {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

/* Tappable time field — white plate that opens the wheel sheet (mirrors a select). */
.mn-sched__field {
  flex: 1;
  /* A field: the VInput height and rim (FE-249). */
  height: var(--velo-size-44);
  padding: 0 calc(var(--space-4) + var(--velo-border-width));
  display: flex;
  align-items: center;
  background: var(--velo-bg-card-solid);
  border: var(--velo-border-width) solid var(--velo-border-input-rest);
  border-radius: var(--velo-radius-badge);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  cursor: pointer;
  transition: border-color var(--transition-base);
}

.mn-sched__sep {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
}

/* Day-of-week pills sit on a white plate (operator 2026-06-19). */
.mn-days-card {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--velo-inset-row);
}

/* FE-76: an unticked day is TOTAL silence now -- say so under the card
   (same secondary-text shape as .mn-section__sub / .mn-card__sub). */
.mn-days-hint {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
  line-height: 1.25;
  margin: calc(-1 * var(--space-2)) 0 0;
}
</style>
