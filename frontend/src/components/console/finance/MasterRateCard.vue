<!--
  VELO Frontend -- MasterRateCard (FE-356)

  A verified master's rate per session on their console card, with its history
  (PriceEditor). A demo build answers with invented figures and says so.

  Background refetch keeps the rate on screen; a failed one is told once.
-->

<template>
  <ConsoleCard :title="t('console.finance.prices.master.title')" data-testid="master-rate-card">
    <template v-if="demo" #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
    </template>

    <ConsoleLoading v-if="loading" />
    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else-if="rate">
      <PriceEditor
        :key="masterId"
        :readonly="readonly"
        :priced="rate"
        :target="{ kind: 'master', id: masterId }"
        :amount-label="t('console.finance.prices.master.amount')"
      />
      <p class="master-rate__note">{{ t('console.finance.prices.fromDate') }}</p>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import PriceEditor from '@/components/console/finance/PriceEditor.vue'
import { adminFigures, adminMasterRateQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { consoleFinanceReports } from '@/utils/console/options'

const props = defineProps<{
  /** The verified master. */
  masterId: string
  /** Show the rate and its history without the form. */
  readonly?: boolean
}>()

const toast = useToast()
// A demo build's rate is invented: the card says so.
const demo = consoleFinanceReports() === 'demo'

const {
  data: rate,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminMasterRateQuery(props.masterId)),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)
</script>

<style scoped>
.master-rate__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
