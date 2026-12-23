<!--
  VELO Frontend -- PracticeLateChangesCard (FE-519)

  The late cancellations and moves of a booked practice by its master, or by
  the curator of the school, on the practice's card: what was done, for a move
  the start the clients knew and the new one, the reason written then
  (composables/useLateChange.ts), and who did it and when (BE-319).

  A cancellation names no start: it is the one the "About" card shows, as a
  cancelled practice is not moved. The entries come in the server's order, the
  first one first. The screen mounts the card only when there is an entry.
-->

<template>
  <ConsoleCard
    :title="t('console.practices.detail.lateChanges.title')"
    data-testid="practice-late-changes"
  >
    <ul class="late-changes">
      <!-- An entry has no id; the list only ever grows at its end. -->
      <li v-for="(change, i) in changes" :key="i" class="late-changes__item">
        <ConsoleBadge :tone="change.kind === 'moved' ? 'warning' : 'error'">{{
          change.kind === 'moved'
            ? t('console.practices.detail.lateChanges.moved')
            : t('console.practices.detail.lateChanges.cancelled')
        }}</ConsoleBadge>
        <p v-if="change.moved_to !== null" class="late-changes__span">
          {{ formatWhen(change.starts_at, timezone) }} → {{ formatWhen(change.moved_to, timezone) }}
        </p>
        <p class="late-changes__reason">{{ change.reason }}</p>
        <p class="late-changes__by">
          {{ change.actor_name }} · {{ formatWhen(change.created_at, timezone) }}
        </p>
      </li>
    </ul>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import type { LateChangeItem } from '@/api/types'
import { formatWhen } from '@/utils/console/date'

defineProps<{
  /** The late changes of the practice, the first one first. */
  changes: readonly LateChangeItem[]
  /** The practice's time zone: every time of the card is read in it. */
  timezone: string
}>()
</script>

<style scoped>
.late-changes {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-primary);
}

.late-changes__item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--velo-border-light);
}

.late-changes__item:first-child {
  padding-top: 0;
}

.late-changes__item:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.late-changes__item p {
  max-width: 100%;
  margin: 0;
  overflow-wrap: anywhere;
}

/* The master's own words: the line breaks are kept. */
.late-changes__reason {
  white-space: pre-wrap;
}

.late-changes__item .late-changes__by {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
