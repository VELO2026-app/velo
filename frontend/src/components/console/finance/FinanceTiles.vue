<!--
  VELO Frontend -- FinanceTiles (FE-353, FE-355)

  The row of large figures over a finance screen: a label, the figure, a line
  under it. Every text arrives ready. Four or fewer in a row, two by two on a
  tablet.
-->

<template>
  <div class="finance-tiles" :style="{ '--finance-tiles': tiles.length }">
    <ConsoleCard
      v-for="tile in tiles"
      :key="tile.id"
      class="finance-tiles__tile"
      :data-testid="`${testid}-${tile.id}`"
    >
      <span class="finance-tiles__label">{{ tile.label }}</span>
      <span class="finance-tiles__value" :class="tile.tone && `finance-tiles__value--${tile.tone}`">
        {{ tile.value }}
      </span>
      <span v-if="tile.note" class="finance-tiles__note">{{ tile.note }}</span>
    </ConsoleCard>
  </div>
</template>

<script setup lang="ts">
import ConsoleCard from '@/components/console/ConsoleCard.vue'

/** One figure of the row. */
export interface FinanceTile {
  /** Key of the tile, and the end of its test id. */
  id: string
  /** What the figure is. */
  label: string
  /** The figure, ready to show. */
  value: string
  /** The line under it; empty -- none. */
  note?: string
  /** Colours the figure as a gain or a loss. */
  tone?: 'gain' | 'loss' | undefined
}

defineProps<{
  /** The figures, left to right. */
  tiles: readonly FinanceTile[]
  /** Start of each tile's data-testid. */
  testid: string
}>()
</script>

<style scoped>
.finance-tiles {
  display: grid;
  grid-template-columns: repeat(var(--finance-tiles), minmax(0, 1fr));
  gap: var(--space-4);
}

.finance-tiles__tile {
  gap: var(--space-1);
}

.finance-tiles__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.finance-tiles__value {
  font-size: var(--velo-fs-28);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
  overflow-wrap: anywhere;
}

.finance-tiles__value--gain {
  color: var(--velo-success-text);
}

.finance-tiles__value--loss {
  color: var(--velo-danger-text);
}

.finance-tiles__note {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

@media (max-width: 1199px) {
  .finance-tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
