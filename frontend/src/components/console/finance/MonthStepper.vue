<!--
  VELO Frontend -- MonthStepper (FE-353)

  The month control of a finance screen: back, the month's name, forward (off
  on the current month: there is nothing to report yet).
-->

<template>
  <div class="month-stepper">
    <button
      type="button"
      class="month-stepper__step month-stepper__step--prev"
      :aria-label="t('ui.prevMonth')"
      data-testid="month-prev"
      @click="emit('step', -1)"
    >
      <IconArrowRight :size="20" aria-hidden="true" />
    </button>
    <span class="month-stepper__month" data-testid="month-name">{{ formatMonth(month) }}</span>
    <button
      type="button"
      class="month-stepper__step"
      :disabled="isCurrent"
      :aria-label="t('ui.nextMonth')"
      data-testid="month-next"
      @click="emit('step', 1)"
    >
      <IconArrowRight :size="20" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { IconArrowRight } from '@/components/icons'
import { formatMonth } from '@/components/console/finance/reportFormat'

defineProps<{
  /** The month shown, `YYYY-MM`. */
  month: string
  /** The month shown is the current one. */
  isCurrent: boolean
}>()

const emit = defineEmits<{
  /** Move by whole months (-1 back, 1 forward). */
  step: [months: number]
}>()
</script>

<style scoped>
.month-stepper {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.month-stepper__step {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-40);
  height: var(--velo-size-40);
  padding: 0;
  border: 1px solid var(--velo-border-light);
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  cursor: pointer;
}

.month-stepper__step:disabled {
  opacity: 0.45;
  cursor: default;
}

/* One arrow glyph, mirrored for "previous". */
.month-stepper__step--prev {
  transform: scaleX(-1);
}

.month-stepper__month {
  min-width: 128px;
  text-align: center;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}
</style>
