<!--
  VELO Frontend -- StreamServicesCard (FE-522)

  The stream services connected on this instance (BE-422), on the "instance"
  tab of the settings: to read, never to change -- they are the passport's. In
  the server's order, so the first row is the main service and the rest are
  the reserve. A row says how many practices run on the service now against
  its limit, and whether it has no place left for another one. Under the rows,
  the connections that are off, each as the server's own line (English, naming
  the connection and never a value of its settings).

  The names come as the admin wrote them in the passport; this file knows no
  service of its own. The card's words are the brands' (locales/brand-keys.json).
-->

<template>
  <ConsoleCard :title="t('console.settings.instance.streams.title')" data-testid="instance-streams">
    <ConsoleLoading v-if="loading" data-testid="streams-loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
      data-testid="streams-error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <template v-else>
      <ul v-if="rows.length > 0" class="streams__list">
        <li v-for="row in rows" :key="row.name" class="streams__row" data-testid="stream-service">
          <span class="streams__text">
            <span class="streams__name">{{ row.name }}</span>
            <span class="streams__hint">{{ row.about }}</span>
            <span class="streams__hint">{{ row.load }}</span>
          </span>
          <ConsoleBadge :tone="row.full ? 'warning' : 'success'">{{
            row.full
              ? t('console.settings.instance.streams.full')
              : t('console.settings.instance.streams.connected')
          }}</ConsoleBadge>
        </li>
      </ul>
      <p v-else class="streams__hint" data-testid="streams-empty">
        {{ t('console.settings.instance.streams.empty') }}
      </p>

      <div v-if="problems.length > 0" class="streams__problems" data-testid="streams-problems">
        <h3 class="streams__subtitle">{{ t('console.settings.instance.streams.problems') }}</h3>
        <ul class="streams__list">
          <li v-for="problem in problems" :key="problem" class="streams__problem">
            {{ problem }}
          </li>
        </ul>
      </div>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { adminFigures, adminStreamServicesQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const toast = useToast()

const { data, loading, error, retry } = adminFigures(useQuery(adminStreamServicesQuery), (e) =>
  toast.error(extractApiError(e, t('common.loadError'))),
)

const rows = computed(() =>
  (data.value?.services ?? []).map((service, index) => {
    const role =
      index === 0
        ? t('console.settings.instance.streams.main')
        : t('console.settings.instance.streams.reserve')
    const { name, connector, limit, now } = service
    return {
      name,
      // The connector is said only where the name does not already say it.
      about: connector === name ? role : `${role} · ${connector}`,
      load:
        limit === null
          ? t('console.settings.instance.streams.loadNoLimit', { now })
          : t('console.settings.instance.streams.load', { now, limit }),
      full: limit !== null && now >= limit,
    }
  }),
)
const problems = computed(() => data.value?.problems ?? [])
</script>

<style scoped>
.streams__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.streams__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  font-size: var(--velo-fs-14);
}

.streams__row + .streams__row {
  border-top: 1px solid var(--velo-border-light);
}

.streams__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.streams__name {
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.streams__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.streams__problems {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.streams__subtitle {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.streams__problem {
  padding: var(--space-1) 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-error-text);
  overflow-wrap: anywhere;
}
</style>
