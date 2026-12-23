<!--
  VELO Frontend -- MovePracticeDialog: a late move of a booked practice (FE-385)

  Asked by EditPracticeView before it saves a new start, only when
  composables/useLateChange.ts says that the word is needed.
-->

<template>
  <VModal :open="open" :show-close="false" :dismissible="!loading" @close="emit('cancel')">
    <div class="move-practice" data-testid="move-practice">
      <h2 class="move-practice__title">{{ t('masterScreens.lateChange.moveTitle') }}</h2>
      <Banner
        variant="warning"
        :body="t('masterScreens.lateChange.notice', { hours: late.hours.value ?? 0 })"
      >
        <template #icon><IconWarning :size="28" /></template>
      </Banner>
      <LateChangeFields :late="late" :disabled="loading" />
      <div class="move-practice__actions">
        <VButton variant="outline" :disabled="loading" @click="emit('cancel')">{{
          t('ui.cancel')
        }}</VButton>
        <VButton
          variant="primary"
          :loading="loading"
          :disabled="!late.ready.value"
          @click="emit('confirm')"
          >{{ t('masterScreens.lateChange.move') }}</VButton
        >
      </div>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VModal, VButton } from '@/components/ui'
import Banner from '@/components/shared/Banner.vue'
import LateChangeFields from '@/components/shared/LateChangeFields.vue'
import { IconWarning } from '@/components/icons'
import type { LateChange } from '@/composables/useLateChange'

defineProps<{ open: boolean; late: LateChange; loading?: boolean }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
</script>

<style scoped>
.move-practice {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.move-practice__title {
  font-family: var(--font-heading);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  text-align: center;
  letter-spacing: 0.02em;
  margin: 0;
}

/* Two long labels do not fit a narrow phone side by side: the second takes its own line. */
.move-practice__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.move-practice__actions > * {
  flex: 1;
}
</style>
