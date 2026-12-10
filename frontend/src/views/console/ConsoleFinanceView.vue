<!--
  VELO Frontend -- ConsoleFinanceView (FE-262, slice 4, FE-267, FE-353-356, FE-388)

  The Finance module of the web console. The company invoices (FE-354), the
  master accruals (FE-355), Payouts (the withdrawal queue), Promo codes and the
  prices and rates (FE-356) are on what the API has today. The month report
  (FE-353) has no API: only a demo build has it
  (utils/console/options.ts consoleFinanceReports), with invented figures that
  the title marks "demo data". A demo build keeps the invoices, the accruals
  and the prices on invented figures as well, so they agree with its invented
  companies.

  The module is always in the menu (utils/console/modules.ts, FE-397): the
  invoices, the accruals and the prices are the instance's own and the API
  serves them without the payments option. An instance without payments gets no
  Payouts and no Promo codes tab.

  The held payments (FE-392) -- the payment facts the app did not apply, with
  the second payments to give back by hand -- are the payments option's too,
  and exist only where the build has a source for them (api/velpayHeldFacts.ts):
  today a demo build, on invented facts.

  The tab rides the URL
  (`?tab=report|invoices|accruals|withdrawals|promos|held|prices`, the first one by
  default), so a reload and the back button land where the admin was. The first
  one is the month report in a demo build; else Payouts, the queue that waits
  for a verdict; else, on an instance without payments, the invoices. The three
  reports are views of one month: `month` and `half` stay across tabs. The
  number on the Payouts tab is the count of requests awaiting a verdict.

  A role that only views Finance (FE-371; roles exist in a demo build only)
  sees everything and changes nothing: the title says so, and each panel hides
  its actions.
-->

<template>
  <ConsolePage
    :title="t('console.modules.finance')"
    :crumbs="t('console.groups.money')"
    :fill="tab === 'invoices' || tab === 'held'"
    testid="console-finance"
  >
    <template v-if="isDemo || !canManage" #title-extra>
      <ConsoleBadge v-if="isDemo" tone="warning" data-testid="finance-demo-badge">{{
        t('console.finance.demo.badge')
      }}</ConsoleBadge>
      <ConsoleBadge v-if="!canManage" data-testid="view-only">{{
        t('console.viewOnly')
      }}</ConsoleBadge>
    </template>

    <template #tabs>
      <VSegment
        compact
        :scrollable="scrollableTabs"
        :model-value="tab"
        :options="tabOptions"
        :aria-label="t('console.finance.tabs.label')"
        @update:model-value="setTab"
      />
    </template>

    <ReportPanel v-if="tab === 'report'" />
    <InvoicesPanel v-else-if="tab === 'invoices'" />
    <AccrualsPanel v-else-if="tab === 'accruals'" />
    <WithdrawalsPanel v-else-if="tab === 'withdrawals'" />
    <PromosPanel v-else-if="tab === 'promos'" />
    <component :is="heldPanel" v-else-if="tab === 'held'" />
    <PricesPanel v-else />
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
import AccrualsPanel from '@/components/console/finance/AccrualsPanel.vue'
import InvoicesPanel from '@/components/console/finance/InvoicesPanel.vue'
import PromosPanel from '@/components/console/finance/PromosPanel.vue'
import ReportPanel from '@/components/console/finance/ReportPanel.vue'
import WithdrawalsPanel from '@/components/console/finance/WithdrawalsPanel.vue'
import { countedLabel } from '@/components/console/finance/financeFormat'
import PricesPanel from '@/components/console/finance/PricesPanel.vue'
import { financeHeldPanel } from '@/components/console/finance/financeDemoViews'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { adminPendingWithdrawalsQuery } from '@/composables/queries/admin'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { consoleFinanceReports, consoleHasPayments } from '@/utils/console/options'

type FinanceTab = 'report' | 'invoices' | 'accruals' | 'withdrawals' | 'promos' | 'held' | 'prices'

const PAYMENT_TABS: readonly FinanceTab[] = ['withdrawals', 'promos']
/** The reports the API serves, with or without the payments option. */
const API_REPORT_TABS: readonly FinanceTab[] = ['invoices', 'accruals']
/** The tabs on invented data in a demo build. */
const DEMO_TABS: readonly FinanceTab[] = ['report', 'invoices', 'accruals', 'held', 'prices']
const heldPanel = financeHeldPanel()

const reports = consoleFinanceReports()
const payments = consoleHasPayments()
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('finance'))

const payoutTabs = payments ? PAYMENT_TABS : []
// The first tab opens by default (module header). Invoices, accruals and prices
// are in every build and on every instance: the list is never empty.
const tabList: FinanceTab[] = [
  ...(reports === null
    ? [...payoutTabs, ...API_REPORT_TABS]
    : (['report', ...API_REPORT_TABS, ...payoutTabs] as const)),
  // The velpay feed that holds these facts runs on the payments option only.
  ...(payments && heldPanel !== null ? (['held'] as const) : []),
  'prices',
]
const tabs = tabList as [FinanceTab, ...FinanceTab[]]

// A new tab drops what belonged to the old one; the month is the reports' own.
const { value: tab, set: setTab } = useUrlChoice('tab', tabs, [
  'status',
  'filter',
  'page',
  'company',
  'reason',
  'fact',
])

// The mark covers the invented figures only: payouts and promo codes are real.
const isDemo = computed(() => reports === 'demo' && DEMO_TABS.includes(tab.value))

// Four tabs and more do not fit a tablet: the row scrolls there.
const { narrow } = useConsoleWidth()
const scrollableTabs = computed(() => narrow.value && tabs.length > 3)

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
