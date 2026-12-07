<!--
  VELO Frontend -- ConsoleFinanceView (FE-262, slice 4, FE-267, FE-353)

  The Finance module of the web console. Payouts (the withdrawal queue) and
  Promo codes are the payments option's, on what the API has today. The month
  report (FE-353) exists only where the build has a source for it
  (utils/console/options.ts consoleFinanceReports): today a demo build, with
  invented figures that the title marks "demo data". The invoice list, the
  master accruals and the prices wait for their screens (FE-269); their tabs
  are not shown until they exist.

  The module is the payments option's (utils/console/modules.ts) unless the
  build has the report: then it stays on an instance without payments, with
  the report alone and no row of tabs.

  The tab rides the URL (`?tab=report|withdrawals|promos`, the first one by
  default), so a reload and the back button land where the admin was. The
  number on the Payouts tab is the count of requests awaiting a verdict.
-->

<template>
  <ConsolePage
    :title="t('console.modules.finance')"
    :crumbs="t('console.groups.money')"
    testid="console-finance"
  >
    <template v-if="isDemo" #title-extra>
      <ConsoleBadge tone="warning" data-testid="finance-demo-badge">{{
        t('console.finance.demo.badge')
      }}</ConsoleBadge>
    </template>

    <template v-if="tabs.length > 1" #tabs>
      <VSegment
        compact
        :model-value="tab"
        :options="tabOptions"
        :aria-label="t('console.finance.tabs.label')"
        @update:model-value="setTab"
      />
    </template>

    <ReportPanel v-if="tab === 'report'" />
    <WithdrawalsPanel v-else-if="tab === 'withdrawals'" />
    <PromosPanel v-else />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import PromosPanel from '@/components/console/finance/PromosPanel.vue'
import ReportPanel from '@/components/console/finance/ReportPanel.vue'
import WithdrawalsPanel from '@/components/console/finance/WithdrawalsPanel.vue'
import { countedLabel } from '@/components/console/finance/financeFormat'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminPendingWithdrawalsQuery } from '@/composables/queries/admin'
import { consoleFinanceReports, consoleHasPayments } from '@/utils/console/options'

type FinanceTab = 'report' | 'withdrawals' | 'promos'

const reports = consoleFinanceReports()
const payments = consoleHasPayments()

// The router lets this screen open only with a report or with payments
// (consoleModuleOption), so the list is never empty.
const tabs = [
  ...(reports === null ? [] : ['report']),
  ...(payments ? ['withdrawals', 'promos'] : []),
] as [FinanceTab, ...FinanceTab[]]

// A new tab drops the status, the filter, the page and the month of the old one.
const { value: tab, set: setTab } = useUrlChoice('tab', tabs, ['status', 'filter', 'page', 'month'])

// The mark covers the invented figures only: payouts and promo codes are real.
const isDemo = computed(() => reports === 'demo' && tab.value === 'report')

const pendingQuery = useQuery(() => adminPendingWithdrawalsQuery(payments))

const tabOptions = computed<SegmentOption[]>(() =>
  tabs.map((value) => {
    const label = t(`console.finance.tabs.${value}`)
    return {
      value,
      label: value === 'withdrawals' ? countedLabel(label, pendingQuery.data.value ?? 0) : label,
    }
  }),
)
</script>
