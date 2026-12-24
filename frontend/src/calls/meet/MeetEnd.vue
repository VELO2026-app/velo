<!--
  VELO Frontend -- MeetEnd: the call is over or did not start (FE-197)

  One calm screen for every such state: what happened, in a person's words,
  and the one thing to do about it. "Too early" goes
  back to the check by itself when the time comes; states a press can fix offer the press.

  A call that does not open or broke for good is not the end of the session
  (FE-505): the host may move it to the next service from here, the others read
  that he may (`mayMove`), and once he has, this screen leads there.
-->

<template>
  <div class="meet-end" :data-testid="failure ? 'screen-error' : 'meet-end'">
    <VeloLogo :size="88" />
    <div role="status">
      <h1 class="meet-end__title">{{ words.title }}</h1>
      <p class="meet-end__text">{{ words.text }}</p>
      <p v-if="failure && mayMove && !isHost" class="meet-end__text" data-testid="meet-may-move">
        {{ t('user.screens.practiceMove.mayCome') }}
      </p>
    </div>
    <div class="meet-end__actions">
      <VButton
        v-if="phase === 'moved'"
        size="lg"
        block
        data-testid="meet-to-moved"
        @click="emit('follow')"
      >
        {{ isHost ? t('user.screens.meetCall.startNow') : t('user.screens.meetCall.enterNow') }}
      </VButton>
      <VButton v-if="retryable" size="lg" block data-testid="meet-retry" @click="emit('retry')">
        {{ t('common.retry') }}
      </VButton>
      <VButton
        v-if="failure && mayMove && isHost"
        variant="secondary"
        size="lg"
        block
        data-testid="meet-move"
        @click="emit('move')"
      >
        {{ t('user.screens.practiceMove.action') }}
      </VButton>
      <VButton
        :variant="retryable || phase === 'moved' ? 'secondary' : 'primary'"
        size="lg"
        block
        data-testid="meet-close"
        @click="emit('close')"
      >
        {{ wayOn }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton, VeloLogo } from '@/components/ui'
import type { MeetPhase } from '@/composables/useMeetCall'
import { useAuthStore } from '@/stores/auth'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  phase: MeetPhase
  opensAt: string | null
  attended: boolean
  isHost: boolean
  /** The session can go on at another service: the host is offered it, the others are told of it. */
  mayMove: boolean
}>()
const emit = defineEmits<{ retry: []; close: []; move: []; follow: [] }>()

const authStore = useAuthStore()
const timezone = computed(() => authStore.user?.timezone ?? 'UTC')

const retryable = computed(() =>
  ['full', 'busy', 'removed', 'unavailable', 'failed'].includes(props.phase),
)
/** For the crash detector of the e2e runs: these mean something is broken. */
const failure = computed(() => props.phase === 'failed' || props.phase === 'unavailable')

function wordsOf(): { title: string; text: string } {
  switch (props.phase) {
    case 'tooEarly':
      return {
        title: t('user.screens.meetCall.end.tooEarly.title'),
        text: props.opensAt
          ? t('user.screens.meetCall.end.tooEarly.text', {
              time: formatTime(props.opensAt, timezone.value),
            })
          : t('user.screens.meetCall.end.tooEarly.textNoTime'),
      }
    case 'ended':
      return {
        title: t('user.screens.meetCall.end.ended.title'),
        text: props.attended
          ? t('user.screens.meetCall.end.ended.text')
          : t('user.screens.meetCall.end.ended.textMissed'),
      }
    case 'moved':
      return {
        title: t('user.screens.practiceMove.moved.title'),
        text: t('user.screens.practiceMove.moved.text'),
      }
    case 'full':
      return {
        title: t('user.screens.meetCall.end.full.title'),
        text: t('user.screens.meetCall.end.full.text'),
      }
    case 'busy':
      return {
        title: t('user.screens.meetCall.end.busy.title'),
        text: t('user.screens.meetCall.end.busy.text'),
      }
    case 'changed':
      return {
        title: t('user.screens.meetCall.end.changed.title'),
        text: t('user.screens.meetCall.end.changed.text'),
      }
    case 'removed':
      return {
        title: t('user.screens.meetCall.end.removed.title'),
        text: t('user.screens.meetCall.end.removed.text'),
      }
    case 'replaced':
      return {
        title: t('user.screens.meetCall.end.replaced.title'),
        text: t('user.screens.meetCall.end.replaced.text'),
      }
    case 'unavailable':
      return {
        title: t('user.screens.meetCall.end.unavailable.title'),
        text: t('user.screens.meetCall.end.unavailable.text'),
      }
    case 'unsupported':
      return {
        title: t('user.screens.meetCall.end.unsupported.title'),
        text: t('user.screens.meetCall.end.unsupported.text'),
      }
    // The rest are not ends; this screen is not shown for them.
    case 'idle':
    case 'connecting':
    case 'waitingForHost':
    case 'inCall':
    case 'reconnecting':
    case 'failed':
      return {
        title: t('user.screens.meetCall.end.failed.title'),
        text: t('user.screens.meetCall.end.failed.text'),
      }
  }
}
const words = computed(wordsOf)

const wayOn = computed(() => {
  if (!props.attended) return t('user.screens.meetCall.end.back')
  return props.isHost
    ? t('user.screens.meetCall.end.toDashboard')
    : t('user.screens.meetCall.end.toFeedback')
})
</script>

<style scoped>
.meet-end {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: safe center;
  gap: var(--space-5);
  height: 100%;
  overflow-y: auto;
  text-align: center;
}

.meet-end__title {
  margin: 0 0 var(--space-2);
  font-family: var(--font-heading);
  font-size: var(--velo-fs-24);
  font-weight: var(--velo-fw-heading);
  line-height: 1.25;
}

.meet-end__text {
  max-width: 420px;
  margin: 0;
  color: var(--velo-text-on-bg-secondary);
  font-size: var(--velo-fs-16);
  line-height: 1.45;
  text-wrap: balance;
}

.meet-end__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: min(100%, 320px);
}
</style>
