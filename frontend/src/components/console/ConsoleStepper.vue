<!--
  VELO Frontend -- ConsoleStepper (FE-268, FE-353)

  The step control of a console period: back, the period's name, forward. The
  caller names the period and says when there is nothing ahead of it; the
  control only reports the direction. Used by the dashboard and analytics
  period bar and by the finance month.
-->

<template>
  <div class="console-stepper">
    <button
      type="button"
      class="console-stepper__step console-stepper__step--prev"
      :aria-label="prevLabel"
      data-testid="stepper-prev"
      @click="emit('step', -1)"
    >
      <IconArrowRight :size="20" />
    </button>
    <span class="console-stepper__label" data-testid="period-range">{{ label }}</span>
    <button
      type="button"
      class="console-stepper__step"
      :aria-label="nextLabel"
      :disabled="atEnd"
      data-testid="stepper-next"
      @click="emit('step', 1)"
    >
      <IconArrowRight :size="20" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { IconArrowRight } from '@/components/icons'

defineProps<{
  /** The period on screen, in words. */
  label: string
  /** Accessible name of the step back. */
  prevLabel: string
  /** Accessible name of the step forward. */
  nextLabel: string
  /** There is no later period: the step forward is off. */
  atEnd: boolean
}>()

const emit = defineEmits<{
  /** One period back (-1) or forward (1). */
  step: [by: -1 | 1]
}>()
</script>

<style scoped>
.console-stepper {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.console-stepper__step {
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

.console-stepper__step:disabled {
  opacity: 0.45;
  cursor: default;
}

/* One arrow glyph, mirrored for "previous". */
.console-stepper__step--prev {
  transform: scaleX(-1);
}

.console-stepper__label {
  min-width: 9rem;
  text-align: center;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
}
</style>
