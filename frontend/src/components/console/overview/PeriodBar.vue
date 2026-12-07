<!--
  VELO Frontend -- PeriodBar (FE-268)

  The period control of the dashboard and the analytics: a week / month
  switch, the stepper over the periods before it, and the range it names
  ("Nov 2026"). Switching the granularity goes back to the current period;
  the stepper never goes into the future (the API has no data there).
-->

<template>
  <div class="period-bar" data-testid="period-bar">
    <VSegment
      compact
      :model-value="period"
      :options="options"
      :aria-label="t('console.period.label')"
      @update:model-value="select"
    />
    <ConsoleStepper
      :label="range"
      :prev-label="t('console.period.prev')"
      :next-label="t('console.period.next')"
      :at-end="offset >= 0"
      @step="(by) => emit('change', { period, offset: offset + by })"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleStepper from '@/components/console/ConsoleStepper.vue'
import type { AdminPeriodWindow } from '@/composables/queries/admin'
import { formatPeriodRange } from '@/utils/periodRange'

const props = defineProps<{
  /** The granularity on screen. */
  period: AdminPeriodWindow['period']
  /** Periods back from the current one: 0 now, -1 the one before. */
  offset: number
}>()

const emit = defineEmits<{
  change: [window: AdminPeriodWindow]
}>()

const options = computed<SegmentOption[]>(() => [
  { value: 'week', label: t('common.periodWeek') },
  { value: 'month', label: t('common.periodMonth') },
])

const range = computed(() => formatPeriodRange(props.period, props.offset))

// VSegment hands a plain string; anything but the two periods is ignored.
function select(value: string): void {
  if (value !== 'week' && value !== 'month') return
  if (value === props.period) return
  emit('change', { period: value, offset: 0 })
}
</script>

<style scoped>
.period-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3) var(--space-5);
}
</style>
