<!--
  VELO Frontend -- Sparkline (FE-271, BE-255)

  The last periods of one figure as a small line with a dot per period, the
  newest last. Green when the figure ended above the period before, red when
  below, the accent when it did not move: the card beside it says the change in
  words. The line is scaled to its own lowest and highest value. Every dot has
  a hover title and the whole line one accessible name.

  Only demo builds have a series to draw (api/adminCharts.ts).
-->

<template>
  <svg
    class="sparkline"
    :class="`sparkline--${way}`"
    :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
    role="img"
    :aria-label="label"
    data-testid="sparkline"
  >
    <polyline class="sparkline__line" :points="line" vector-effect="non-scaling-stroke" />
    <circle v-for="(dot, i) in dots" :key="i" class="sparkline__dot" :cx="dot.x" :cy="dot.y" r="4">
      <title>{{ dot.title }}</title>
    </circle>
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const WIDTH = 240
const HEIGHT = 56
/** Room for a dot at the edges. */
const PAD = 5

const props = defineProps<{
  /** The values, oldest first. */
  points: readonly number[]
  /** What the line says, for a screen reader. */
  label: string
  /** How one value reads in its hover title. */
  format: (value: number) => string
}>()

const dots = computed(() => {
  const low = Math.min(...props.points)
  const span = Math.max(...props.points) - low
  const step = (WIDTH - 2 * PAD) / Math.max(1, props.points.length - 1)
  return props.points.map((value, i) => ({
    x: Math.round(PAD + i * step),
    // A series that never moved runs along the middle.
    y:
      span === 0
        ? HEIGHT / 2
        : Math.round(HEIGHT - PAD - ((value - low) / span) * (HEIGHT - 2 * PAD)),
    title: props.format(value),
  }))
})

const line = computed(() => dots.value.map((dot) => `${dot.x},${dot.y}`).join(' '))

const way = computed(() => {
  const [before, now] = props.points.slice(-2)
  if (before === undefined || now === undefined || before === now) return 'flat'
  return now > before ? 'up' : 'down'
})
</script>

<style scoped>
.sparkline {
  display: block;
  width: 100%;
  max-width: 240px;
  height: auto;
  margin-top: var(--space-2);
  color: var(--velo-primary);
}

/* The colours of the change in words (DeltaLine): legible as a thin line. */
.sparkline--up {
  color: var(--velo-success-text);
}

.sparkline--down {
  color: var(--velo-danger-text);
}

.sparkline__line {
  fill: none;
  stroke: currentcolor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2px;
}

.sparkline__dot {
  fill: currentcolor;
  stroke: var(--velo-bg-card-solid);
  stroke-width: 2px;
}
</style>
