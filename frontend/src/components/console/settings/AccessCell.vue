<!--
  VELO Frontend -- AccessCell (FE-270)

  One cell of the role matrix: a role's level in one module. The level is the
  words in a pill (none is a dash), filled for "manage" and tinted for "view"
  as in the design, so the colour never carries the meaning alone. Where the
  level may change, the pill is a native select over the same three words: the
  keyboard and a screen reader get it for free. The owner's column and a
  viewer without the right to manage see plain pills.
-->

<template>
  <span class="access-cell" :class="`access-cell--${level}`">
    <select
      v-if="editable"
      class="access-cell__select"
      :value="level"
      :aria-label="label"
      :disabled="busy"
      @change="onChange"
    >
      <option v-for="option in ACCESS_LEVELS" :key="option" :value="option">
        {{ t(`console.settings.levels.${option}`) }}
      </option>
    </select>
    <template v-else>
      <span aria-hidden="true">{{ t(`console.settings.levels.${level}`) }}</span>
      <span class="velo-sr-only">{{ spoken }}</span>
    </template>
  </span>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { ACCESS_LEVELS, type AccessLevel } from '@/api/adminAccess'

const props = defineProps<{
  level: AccessLevel
  /** The accessible name: whose level in which module. */
  label: string
  /** The level may change here. */
  editable?: boolean
  /** A change of the matrix is in flight: no cell takes another meanwhile. */
  busy?: boolean
}>()

const emit = defineEmits<{
  /** Another level was chosen. */
  change: [level: AccessLevel]
}>()

/** A plain pill as a screen reader hears it: the dash has a word. */
const spoken = computed(() =>
  props.level === 'none'
    ? t('console.settings.noAccessWord')
    : t(`console.settings.levels.${props.level}`),
)

function onChange(event: Event): void {
  const chosen = ACCESS_LEVELS.find((l) => l === (event.target as HTMLSelectElement).value)
  if (chosen) emit('change', chosen)
}
</script>

<style scoped>
.access-cell {
  display: inline-flex;
  align-items: center;
  min-height: var(--velo-size-32);
  padding: 0 var(--space-3);
  border-radius: var(--velo-radius-pill);
  background: transparent;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  white-space: nowrap;
}

.access-cell--view {
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-primary);
}

.access-cell--manage {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

/* An editable cell: the select takes the pill's look and fills it. */
.access-cell:has(.access-cell__select) {
  padding: 0;
}

.access-cell__select {
  min-height: var(--velo-size-32);
  padding: 0 var(--space-3);
  border: var(--velo-border-width) solid var(--velo-control-border);
  border-radius: var(--velo-radius-pill);
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
  appearance: none;
}

.access-cell--manage .access-cell__select {
  border-color: transparent;
}

.access-cell__select:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.access-cell__select:disabled {
  opacity: 0.5;
  cursor: progress;
}

/* The list of a native select is drawn by the browser on its own surface. */
.access-cell__select option {
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
}
</style>
