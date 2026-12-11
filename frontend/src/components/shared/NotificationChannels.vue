<!--
  VELO Frontend -- NotificationChannels (FE-286, backend BE-276)

  The switches of the outside channels of the notification settings: "Email" and
  "Telegram". Drawn under the categories by NotificationSettings (the student's
  screen and the web console's) and by the master's MasterNotificationsView.

  WHICH SWITCHES EXIST. Only the channels the answer of GET /notifications/prefs
  names: the backend lists a channel only when the person has an address on it
  (a Telegram account; a confirmed email while the instance option login_email
  is on). A channel that is not in `channels` has no switch -- a switch for an
  address that does not exist would do nothing. With no channel at all the block
  draws nothing, not even its title -- except the line of a refusal that took the
  last switch away (below), which stays on screen. The bell is no outside channel: it has no
  switch and keeps working with every switch off, which the block says.

  WHAT THE SCREEN OWNS. The screen reads the preferences and hands the channels
  over; it also draws the loader and the retry of a failed read, so this block
  has no loading state of its own. It owns the save:

    saving   -- one write at a time: every switch is disabled and a press that
                gets through anyway (two clicks before the redraw) is dropped;
                the flag falls in `finally`;
    refused  -- the switch goes back and the block says the setting was not
                saved;
    422 channel_unavailable -- the address is gone since the screen read it
                (the account was changed on another device): the switch leaves
                the block, and the phrase that says why stays, also when it was
                the last switch.

  The write is `PUT /notifications/prefs { channels: { <name>: <on> } }`: a
  partial body, so a channel switch can never overwrite a category or the hours.
-->

<template>
  <!-- The section outlives its last switch while it holds a refusal: the line that
       says why a switch left must not leave with it. -->
  <section
    v-if="shown.length > 0 || notice"
    class="notification-channels"
    data-testid="notification-channels"
  >
    <template v-if="shown.length > 0">
      <h2 class="notification-channels__title">
        {{ t('user.screens.notifications.channels.title') }}
      </h2>
      <p class="notification-channels__note">{{ t('user.screens.notifications.channels.hint') }}</p>

      <div v-for="row in shown" :key="row.name" class="notification-channels__row">
        <div class="notification-channels__text">
          <span class="notification-channels__label">{{ row.label }}</span>
          <span class="notification-channels__sub">{{ row.hint }}</span>
        </div>
        <VSwitch
          :model-value="enabled[row.name] ?? false"
          :disabled="saving !== null"
          :aria-label="row.label"
          :data-testid="`channel-${row.name}`"
          @update:model-value="(value) => onToggle(row.name, value)"
        />
      </div>

      <p
        v-if="allOff"
        class="notification-channels__note"
        role="status"
        data-testid="channels-all-off"
      >
        {{ t('user.screens.notifications.channels.allOff') }}
      </p>
    </template>
    <p v-if="notice" class="notification-channels__note" role="alert">{{ notice }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { t } from '@/locales'
import { VSwitch } from '@/components/ui'
import { ApiResponseError } from '@/api/client'
import { errorMessage } from '@/api/errorMessages'
import {
  updateNotificationPrefs,
  type NotificationChannel,
  type NotificationChannelSwitches,
} from '@/api/notifications'

const props = defineProps<{
  /**
   * The `channels` of the last GET /notifications/prefs answer: only the
   * channels the person has an address on; absent while nothing was read (or
   * comms sent none). A new object (a re-read) replaces what the block shows.
   */
  channels?: NotificationChannelSwitches | undefined
}>()

/**
 * What each switch is called and what it says under its name. One entry per
 * channel the API names: a new channel is a type error here until it has words.
 */
const COPY: Record<NotificationChannel, () => { label: string; hint: string }> = {
  email: () => ({
    label: t('user.screens.notifications.channels.email'),
    hint: t('user.screens.notifications.channels.emailHint'),
  }),
  telegram: () => ({
    label: t('user.screens.notifications.channels.telegram'),
    hint: t('user.screens.notifications.channels.telegramHint'),
  }),
}

/** The channels the block can draw, in display order (the order of COPY). */
const CHANNELS = Object.keys(COPY) as NotificationChannel[]

// What the switches show: the server's answer, with the press that is being
// saved applied on top of it (and taken back if the save is refused).
const enabled = reactive<NotificationChannelSwitches>({})
watch(
  () => props.channels,
  (next) => {
    for (const name of CHANNELS) delete enabled[name]
    Object.assign(enabled, next)
  },
  { immediate: true },
)

/** The channel being saved, or null. */
const saving = ref<NotificationChannel | null>(null)
const notice = ref('')

const shown = computed(() =>
  CHANNELS.filter((name) => name in enabled).map((name) => ({ name, ...COPY[name]() })),
)
/**
 * Every outside channel the person has is off: only the bell is left. Read only
 * inside the section, which is drawn with at least one channel, so `every` is
 * never asked about an empty list.
 */
const allOff = computed(() => shown.value.every((row) => enabled[row.name] === false))

async function onToggle(name: NotificationChannel, value: boolean): Promise<void> {
  if (saving.value !== null) return
  notice.value = ''
  const before = enabled[name]
  enabled[name] = value
  saving.value = name
  try {
    await updateNotificationPrefs({ channels: { [name]: value } })
  } catch (error) {
    if (error instanceof ApiResponseError && error.code === 'channel_unavailable') {
      // The address is gone: there is nothing to switch any more.
      delete enabled[name]
      notice.value = errorMessage('channel_unavailable')
    } else {
      if (before === undefined) delete enabled[name]
      else enabled[name] = before
      notice.value = t('user.screens.notifications.channels.saveFailed')
    }
    console.warn('notification channel save failed', error)
  } finally {
    saving.value = null
  }
}
</script>

<style scoped>
.notification-channels {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.notification-channels__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.notification-channels__row {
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

.notification-channels__text {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-3);
  min-width: 0;
}

.notification-channels__label {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.notification-channels__sub,
.notification-channels__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  letter-spacing: 0.02em;
  line-height: 1.25;
}

/* Under a label: on the card. */
.notification-channels__sub {
  color: var(--velo-text-secondary);
}

/* The line under the title and the notices lie on the page itself, not on a card:
   the skins pair the page text token with the page background. */
.notification-channels__note {
  color: var(--velo-text-on-bg-secondary);
}
</style>
