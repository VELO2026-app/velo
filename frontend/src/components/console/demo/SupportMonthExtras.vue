<!--
  VELO Frontend -- SupportMonthExtras (FE-271)

  Two more figures of the support month -- the median time to the first answer
  and the share resolved within a day (api/supportExtras.ts, BE-260, demo).
  Demo builds only. The appeals per day are the API's and every build shows
  them (SupportByDay).
-->

<template>
  <div class="month-extras" data-testid="stats-extras">
    <ConsoleCard
      v-for="tile in tiles"
      :key="tile.key"
      class="month-extras__tile"
      :data-testid="`stats-tile-${tile.key}`"
    >
      <span class="month-extras__label">{{ tile.label }}</span>
      <div v-if="loading" class="month-extras__loading"><VLoader size="sm" /></div>
      <div v-else-if="error">
        <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
      </div>
      <span v-else class="month-extras__value">{{ tile.value }}</span>
      <span v-if="tile.note" class="month-extras__note">{{ tile.note }}</span>
      <ConsoleBadge tone="warning" class="month-extras__badge">
        {{ t('console.finance.demo.badge') }}
      </ConsoleBadge>
    </ConsoleCard>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VLoader } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import { DASH } from '@/components/console/people/peopleTable'
import { adminFigures, adminSupportResponseQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatDuration } from '@/utils/format'

const props = defineProps<{
  /** The window's start, inclusive, ISO with an offset. */
  createdFrom: string
  /** The window's end, exclusive. */
  createdTo: string
  /** The window's appeals: with none there is nothing to time. */
  total: number
}>()

const toast = useToast()

const {
  data: figures,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() =>
    adminSupportResponseQuery({ createdFrom: props.createdFrom, createdTo: props.createdTo }),
  ),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const tiles = computed(() => {
  const read = props.total > 0 ? figures.value : null
  const median = read?.first_response_median_minutes ?? null
  const share = read?.resolved_within_day_share ?? null
  return [
    {
      key: 'first-response',
      label: t('console.support.stats.firstResponse'),
      value: median === null ? DASH : formatDuration(median),
      note: t('console.support.stats.median'),
    },
    {
      key: 'within-day',
      label: t('console.support.stats.withinDay'),
      value: share === null ? DASH : `${Math.round(share * 100)}%`,
      note: '',
    },
  ]
})
</script>

<style scoped>
/* The columns of the tiles above, so these two line up with them. */
.month-extras {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-4);
}

.month-extras__tile {
  gap: var(--space-1);
}

.month-extras__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.month-extras__value {
  font-size: var(--velo-fs-28);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.month-extras__loading {
  display: flex;
  padding: var(--space-2) 0;
}

.month-extras__note {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.month-extras__badge {
  align-self: flex-start;
}

@media (max-width: 1199px) {
  .month-extras {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
