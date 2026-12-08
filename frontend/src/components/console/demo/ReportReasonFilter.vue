<!--
  VELO Frontend -- ReportReasonFilter (FE-271)

  The reason chips over the complaints list, kept in the URL (`?reason=`).
  Choosing one lets go of the open complaint: it may not be in the list any
  more. Demo builds only (api/adminModeration.ts, BE-227).
-->

<template>
  <div class="reason-filter" data-testid="reason-filter">
    <div class="reason-filter__head">
      <span class="reason-filter__title">{{ t('console.moderation.reason') }}</span>
      <ConsoleBadge tone="warning" data-testid="reason-demo-badge">
        {{ t('console.finance.demo.badge') }}
      </ConsoleBadge>
    </div>
    <div class="reason-filter__chips" role="group" :aria-label="t('console.moderation.reason')">
      <RequestChip
        v-for="choice in choices"
        :key="choice.value"
        clickable
        :active="chosen === choice.value"
        @click="set({ reason: choice.value || undefined, id: undefined })"
      >
        {{ choice.label }}
      </RequestChip>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import RequestChip from '@/components/console/requests/RequestChip.vue'
import { useFilterQuery } from '@/components/console/demo/useFilterQuery'
import { REASON_CODES, reportReasonLabel } from '@/utils/reportReasons'

const { query, set } = useFilterQuery()
const chosen = computed(() => REASON_CODES.find((code) => code === query.value.reason) ?? '')

const choices = computed(() => [
  { value: '', label: t('console.moderation.anyReason') },
  ...REASON_CODES.map((code) => ({ value: code, label: reportReasonLabel(code) })),
])
</script>

<style scoped>
.reason-filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.reason-filter__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.reason-filter__title {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.reason-filter__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
