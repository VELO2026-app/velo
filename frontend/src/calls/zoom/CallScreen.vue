<!--
  VELO Frontend -- the way into a Zoom meeting (Standalone F4, BE-422)

  Zoom draws its own full page (./sdk.ts), so this screen draws nothing: it
  marks the booking, asks the server for this person's entry, loads the SDK and
  joins. Meanwhile the button that opened it spins (PracticeLiveView). Once the
  person is in, the page is Zoom's until its leaveUrl reloads the app at
  `after`; any navigation inside the app leaves the meeting the same way.

  Every refusal is said and gives the practice screen back, which asks the
  server anew. One that says the meeting does not open is remembered: the
  master is then offered to move the practice (stores/callOutage.ts).
-->

<template>
  <span hidden data-testid="call-entering" />
</template>

<script setup lang="ts">
import { onMounted, onScopeDispose, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import { enterMeeting } from '@/api/practices'
import type { CallScreenEmits, CallScreenProps } from '@/calls/registry'
import { extractApiError } from '@/composables/useApiError'
import { useSafeArea } from '@/composables/useSafeArea'
import { useToast } from '@/composables/useToast'
import { platform } from '@/platform'
import { useCallOutageStore } from '@/stores/callOutage'
import { appUrl, enterZoomMeeting, leaveZoomMeeting, setZoomInsetTop, type ZoomEntry } from './sdk'

const props = defineProps<Pick<CallScreenProps, 'practiceId' | 'after' | 'prepare'>>()
const emit = defineEmits<CallScreenEmits>()

const toast = useToast()
const outage = useCallOutageStore()
const { contentSafeTopCss } = useSafeArea()

/** From the moment the SDK is handed the page until a failure takes it back. */
let inMeeting = false
/** The screen is gone: nothing may take the page over on its behalf. */
let gone = false
onScopeDispose(() => {
  gone = true
})

/** Telegram's insets arrive and change asynchronously; the open meeting follows them. */
watch(contentSafeTopCss, (value) => {
  if (inMeeting) setZoomInsetTop(value)
})

onBeforeRouteLeave(() => {
  if (!inMeeting) return true
  leaveZoomMeeting()
  return false
})

function refused(error: unknown): void {
  const code = error instanceof ApiResponseError ? error.code : null
  if (code === 'entry_not_joinable') {
    toast.info(t('user.screens.practiceLive.toast.stateChanged'))
  } else {
    toast.error(extractApiError(error, t('user.screens.practiceLive.toast.entryFailed')))
  }
  // A refusal of this one entry (4xx) says nothing about the meeting.
  if (!(error instanceof ApiResponseError) || error.status >= 500) {
    outage.remember(props.practiceId)
  }
  emit('close', false)
}

async function enter(): Promise<void> {
  await props.prepare()
  try {
    platform.hapticFeedback('medium')
  } catch {
    /* silent fallback */
  }
  try {
    const entry = await enterMeeting(props.practiceId)
    if (gone) return
    if (entry.connector !== 'zoom') {
      // The practice went to another service meanwhile.
      emit('moved', null)
      return
    }
    inMeeting = true
    await enterZoomMeeting(entry.data as unknown as ZoomEntry, appUrl(props.after), {
      insetTop: contentSafeTopCss.value,
    })
    outage.forget(props.practiceId)
  } catch (e) {
    inMeeting = false
    if (!gone) refused(e)
  }
}

onMounted(() => void enter())
</script>
