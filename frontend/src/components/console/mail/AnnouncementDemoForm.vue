<!--
  VELO Frontend -- AnnouncementDemoForm (FE-367)

  The "new announcement" card of a demo build, in place of AnnouncementForm's
  own: besides the title and the text, four audiences with the count of
  recipients, the channels (Telegram, in the app), an optional button with a
  link, "schedule" and "test to myself". The data is invented and nothing is
  sent to anybody (api/adminAnnouncements.ts), which the card says.

  The guards of the plain form stay: while a request is in flight, or the
  confirmation or the schedule window is up, a press does nothing; a send asks
  to confirm; a failure keeps the form as it was. A test goes to the admin
  alone and asks nothing, and needs no audience.

  A role that may only view the module gets the card with that said instead
  of the form (useConsoleAccess).
-->

<template>
  <!-- data-demo: the build matrix looks for this string (scripts/build-matrix.mjs). -->
  <ConsoleCard
    :title="t('console.mail.newTitle')"
    data-testid="announcement-form"
    data-demo="demo-announcement:form"
  >
    <template #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
    </template>
    <p v-if="!manages('mail')" class="announcement__note" data-testid="announcement-view-only">
      {{ t('console.mail.extras.viewOnly') }}
    </p>
    <template v-else>
      <p class="announcement__note">{{ t('console.mail.extras.demoNote') }}</p>

      <form class="announcement" novalidate @submit.prevent="requestSend">
        <AudiencePicker :state="audience" :disabled="busy !== null" />

        <div class="announcement__field">
          <span class="announcement__caption">{{ t('console.mail.extras.channels.label') }}</span>
          <div class="announcement__channels">
            <span v-for="channel in CHANNELS" :key="channel" class="announcement__channel">
              <VSwitch
                :model-value="channels[channel]"
                :aria-label="t(`console.mail.extras.channels.${channel}`)"
                :disabled="busy !== null"
                @update:model-value="setChannel(channel, $event)"
              />
              <span aria-hidden="true">{{ t(`console.mail.extras.channels.${channel}`) }}</span>
            </span>
          </div>
          <VFieldError :message="errors.channels" />
        </div>

        <AnnouncementTextFields
          :title="title"
          :body="body"
          :title-error="errors.title"
          :body-error="errors.body"
          :disabled="busy !== null"
          :rows="5"
          @update:title="setTitle"
          @update:body="setBody"
        />

        <div class="announcement__field">
          <span class="announcement__caption">{{ t('console.mail.extras.button.label') }}</span>
          <div class="announcement__pair">
            <VInput
              v-model="buttonLabel"
              :label="t('console.mail.extras.button.text')"
              :error="errors.buttonLabel"
              :maxlength="BUTTON_LABEL_MAX"
              :disabled="busy !== null"
              @update:model-value="clearButtonErrors"
            />
            <VInput
              v-model="buttonUrl"
              :label="t('console.mail.extras.button.url')"
              :placeholder="t('console.mail.extras.button.urlPlaceholder')"
              :error="errors.buttonUrl"
              :maxlength="BUTTON_URL_MAX"
              :disabled="busy !== null"
              autocomplete="off"
              @update:model-value="clearButtonErrors"
            />
          </div>
        </div>

        <div class="announcement__actions">
          <VButton type="submit" :loading="busy === 'send'" data-testid="announcement-send">
            {{ t('console.mail.send') }}
          </VButton>
          <VButton
            type="button"
            variant="secondary"
            data-testid="announcement-schedule"
            @click="requestSchedule"
          >
            {{ t('console.mail.extras.schedule') }}
          </VButton>
          <VButton
            type="button"
            variant="ghost"
            class="announcement__test"
            :loading="busy === 'test'"
            data-testid="announcement-test"
            @click="test"
          >
            {{ t('console.mail.extras.test') }}
          </VButton>
        </div>
      </form>

      <VConfirmDialog
        :open="confirming !== null"
        :title="t('console.mail.confirm.title')"
        :message="confirmMessage"
        :confirm-label="t('console.mail.confirm.confirm')"
        :cancel-label="t('console.mail.confirm.cancel')"
        :loading="busy === 'send'"
        @confirm="send"
        @cancel="confirming = null"
      />
      <ScheduleModal
        :open="scheduling !== null"
        :loading="busy === 'schedule'"
        :error="scheduleError"
        @confirm="schedule"
        @close="scheduling = null"
      />
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VConfirmDialog, VFieldError, VInput, VSwitch } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import AnnouncementTextFields from '@/components/console/mail/AnnouncementTextFields.vue'
import AudiencePicker from '@/components/console/mail/AudiencePicker.vue'
import ScheduleModal from '@/components/console/mail/ScheduleModal.vue'
import { isButtonUrl, sendFailureText } from '@/components/console/mail/announcementFields'
import {
  CHANNELS,
  useAnnouncementAudience,
} from '@/components/console/mail/useAnnouncementAudience'
import {
  sendConsoleAnnouncement,
  sendTestAnnouncement,
  type AnnouncementChannel,
  type AnnouncementContent,
  type ConsoleAnnouncement,
} from '@/api/adminAnnouncements'
import { ApiResponseError } from '@/api/client'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'

const BUTTON_LABEL_MAX = 40
const BUTTON_URL_MAX = 500

const toast = useToast()
const { manages } = useConsoleAccess()

const channels = reactive<Record<AnnouncementChannel, boolean>>({ telegram: true, in_app: true })
const channelList = computed(() => CHANNELS.filter((channel) => channels[channel]))
const audience = useAnnouncementAudience(channelList)

const title = ref('')
const body = ref('')
const buttonLabel = ref('')
const buttonUrl = ref('')
const errors = reactive({ title: '', body: '', channels: '', buttonLabel: '', buttonUrl: '' })

/** The request in flight. Set before anything else runs, restored in `finally`. */
const busy = ref<'send' | 'schedule' | 'test' | null>(null)
/** The announcement the confirmation asks about: what is confirmed is what goes. */
const confirming = ref<ConsoleAnnouncement | null>(null)
/** The announcement the schedule window gives a time to. */
const scheduling = ref<ConsoleAnnouncement | null>(null)
const scheduleError = ref('')

const sendMutation = useAdminMutation(
  'sendAnnouncement',
  ({ announcement, at }: { announcement: ConsoleAnnouncement; at: string | null }) =>
    sendConsoleAnnouncement(announcement, at),
)
const testMutation = useAdminMutation('sendAnnouncement', (content: AnnouncementContent) =>
  sendTestAnnouncement(content),
)

/** The confirmation opens only with a known count (the audience's check). */
const confirmMessage = computed(() =>
  t('console.mail.extras.confirm', {
    to: audience.name.value,
    reach: audience.reachText.value,
  }),
)

function setTitle(value: string): void {
  title.value = value
  errors.title = ''
}

function setBody(value: string): void {
  body.value = value
  errors.body = ''
}

function setChannel(channel: AnnouncementChannel, on: boolean): void {
  channels[channel] = on
  errors.channels = ''
  audience.error.value = ''
}

function clearButtonErrors(): void {
  errors.buttonLabel = ''
  errors.buttonUrl = ''
}

/** A press while a request is in flight or a window is up does nothing. */
function held(): boolean {
  return busy.value !== null || confirming.value !== null || scheduling.value !== null
}

/** Whether the words and the channels can be sent; the reasons go next to their fields. */
function checkContent(): boolean {
  const label = buttonLabel.value.trim()
  const url = buttonUrl.value.trim()
  errors.title = title.value.trim() === '' ? t('console.mail.errors.titleRequired') : ''
  errors.body = body.value.trim() === '' ? t('console.mail.errors.bodyRequired') : ''
  errors.channels =
    channelList.value.length === 0 ? t('console.mail.extras.errors.channelRequired') : ''
  errors.buttonLabel =
    url !== '' && label === '' ? t('console.mail.extras.errors.buttonTextRequired') : ''
  errors.buttonUrl = ''
  if (label !== '' && url === '') {
    errors.buttonUrl = t('console.mail.extras.errors.buttonUrlRequired')
  } else if (url !== '' && !isButtonUrl(url)) {
    errors.buttonUrl = t('console.mail.extras.errors.buttonUrlInvalid')
  }
  return Object.values(errors).every((error) => error === '')
}

function content(): AnnouncementContent {
  const label = buttonLabel.value.trim()
  const url = buttonUrl.value.trim()
  return {
    title: title.value.trim(),
    body: body.value.trim(),
    button: label !== '' ? { label, url } : null,
    channels: channelList.value,
  }
}

/** The whole announcement, or null when something in the form is not accepted. */
function announcementToSend(): ConsoleAnnouncement | null {
  // Both checks run: every reason shows at once.
  const wordsOk = checkContent()
  const audienceOk = audience.check()
  const target = audience.target.value
  return wordsOk && audienceOk && target !== null ? { ...target, ...content() } : null
}

/** What was written is gone; the audience and the channels stay for the next one. */
function clearText(): void {
  title.value = ''
  body.value = ''
  buttonLabel.value = ''
  buttonUrl.value = ''
}

function requestSend(): void {
  if (held()) return
  confirming.value = announcementToSend()
}

function requestSchedule(): void {
  if (held()) return
  scheduleError.value = ''
  scheduling.value = announcementToSend()
}

/** The confirmation's "send": one request, one announcement. */
async function send(): Promise<void> {
  const announcement = confirming.value
  if (busy.value !== null || announcement === null) return
  busy.value = 'send'
  try {
    await sendMutation.mutateAsync({ announcement, at: null })
    toast.success(t('console.mail.sent'))
    clearText()
  } catch (error) {
    toast.error(sendFailureText(error, t('console.mail.sendFailed'), t('console.mail.sendUnknown')))
  } finally {
    busy.value = null
    confirming.value = null
  }
}

async function schedule(at: string): Promise<void> {
  const announcement = scheduling.value
  if (busy.value !== null || announcement === null) return
  busy.value = 'schedule'
  scheduleError.value = ''
  try {
    const accepted = await sendMutation.mutateAsync({ announcement, at })
    const when = formatWhen(accepted.scheduled_at ?? at, detectDeviceTimezone())
    toast.success(t('console.mail.extras.scheduled', { when }))
    clearText()
    scheduling.value = null
  } catch (error) {
    // The time passed while it was being chosen: the window stays for another.
    if (error instanceof ApiResponseError && error.code === 'schedule_in_past') {
      scheduleError.value = t('console.mail.extras.scheduleModal.past')
      return
    }
    toast.error(
      sendFailureText(
        error,
        t('console.mail.extras.scheduleFailed'),
        t('console.mail.extras.scheduleUnknown'),
      ),
    )
    scheduling.value = null
  } finally {
    busy.value = null
  }
}

async function test(): Promise<void> {
  if (held() || !checkContent()) return
  busy.value = 'test'
  try {
    await testMutation.mutateAsync(content())
    toast.success(t('console.mail.extras.tested'))
  } catch (error) {
    toast.error(extractApiError(error, t('console.mail.extras.testFailed')))
  } finally {
    busy.value = null
  }
}
</script>

<style scoped>
.announcement {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.announcement__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.announcement__field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.announcement__caption {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.announcement__channels {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-5);
}

.announcement__channel {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.announcement__pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-4);
  align-items: start;
}

.announcement__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.announcement__test {
  margin-left: auto;
}
</style>
