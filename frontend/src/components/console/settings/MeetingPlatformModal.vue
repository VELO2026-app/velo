<!--
  VELO Frontend -- MeetingPlatformModal (FE-448)

  The question before the platform of the meetings changes while some are
  scheduled on the other one: only the new meetings, or the scheduled ones too.
  Presentational: the card owns the request and the closing. While it is being
  sent the dialog stays: leaving would not stop the change.
-->

<template>
  <VModal :open="open" :dismissible="sending === null" @close="emit('close')">
    <div class="platform-ask">
      <h2 class="platform-ask__title">
        {{ t('console.settings.platform.ask', { n: count, platform }, count) }}
      </h2>
      <p class="platform-ask__text">{{ t('console.settings.platform.askHint') }}</p>
      <div class="platform-ask__actions">
        <VButton
          variant="outline"
          :loading="sending === 'new'"
          :disabled="sending !== null"
          data-testid="platform-only-new"
          @click="emit('choose', 'new')"
        >
          {{ t('console.settings.platform.onlyNew') }}
        </VButton>
        <VButton
          variant="outline"
          :loading="sending === 'new_and_scheduled'"
          :disabled="sending !== null"
          data-testid="platform-with-scheduled"
          @click="emit('choose', 'new_and_scheduled')"
        >
          {{ t('console.settings.platform.newAndScheduled') }}
        </VButton>
        <VButton
          variant="ghost"
          :disabled="sending !== null"
          data-testid="platform-cancel"
          @click="emit('close')"
        >
          {{ t('ui.cancel') }}
        </VButton>
      </div>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VButton, VModal } from '@/components/ui'
import type {
  MeetingPlatformScope,
  MeetingPlatformSending,
} from '@/components/console/settings/meetingPlatform'

defineProps<{
  open: boolean
  /** The name of the platform asked about. */
  platform: string
  /** How many meetings are scheduled on the other one. */
  count: number
  /** The choice being sent; null while there is none. */
  sending: MeetingPlatformSending
}>()

const emit = defineEmits<{
  choose: [scope: MeetingPlatformScope]
  close: []
}>()
</script>

<style scoped>
.platform-ask {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.platform-ask__title {
  margin: 0;
  /* The close button of the dialog sits in this corner. */
  padding: 0 var(--space-6);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  text-align: center;
  color: var(--velo-text-primary);
}

.platform-ask__text {
  margin: 0;
  font-size: var(--velo-fs-14);
  text-align: center;
  color: var(--velo-text-secondary);
}

.platform-ask__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
