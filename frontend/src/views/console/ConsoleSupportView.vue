<!--
  VELO Frontend -- ConsoleSupportView (FE-262, slice 2)

  The Support module of the web console. Tabs: open tickets, the ones this
  admin holds, closed ones, and the statistics. A tickets tab is the list, the
  conversation and the person's panel side by side (TicketsPanel); the
  statistics tab is the month's figures (SupportStatsPanel). The ticket tabs
  carry their totals under the filters, `Name · 3` (the API's `counts`,
  FE-391).

  The tab rides the URL (`?tab=open|mine|closed|stats`, open by default).
  The bot's deep link (and the old /admin/support/:id) opens a ticket here
  through `?ticket=` (FE-272).
-->

<template>
  <ConsolePage
    :title="isStats ? t('adminScreens.adminSupportStats.title') : t('console.modules.support')"
    :crumbs="
      isStats
        ? `${t('console.groups.requests')} · ${t('console.modules.support')}`
        : t('console.groups.requests')
    "
    :fill="!isStats"
    testid="console-support"
  >
    <template v-if="!canManage" #title-extra>
      <ConsoleBadge data-testid="view-only">{{ t('console.viewOnly') }}</ConsoleBadge>
    </template>
    <template #tabs>
      <VSegment v-model="tabModel" compact :options="tabOptions" />
    </template>

    <SupportStatsPanel v-if="tab === 'stats'" />
    <TicketsPanel v-else :scope="tab" />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { VSegment } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import SupportStatsPanel from '@/components/console/requests/SupportStatsPanel.vue'
import TicketsPanel from '@/components/console/requests/TicketsPanel.vue'
import { TICKET_FILTER_PARAMS } from '@/components/console/requests/ticketFilters'
import { useSupportTabLabel } from '@/components/console/requests/useSupportTabLabel'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlTab } from '@/composables/console/useUrlTab'

// The filters stay when the tab changes: they apply to all three ticket tabs.
const { tab, tabModel } = useUrlTab(['open', 'mine', 'closed', 'stats'], TICKET_FILTER_PARAMS)
const isStats = computed(() => tab.value === 'stats')

// A role that only views Support (demo builds) reads the tickets and acts on none.
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('support'))

const tabLabel = useSupportTabLabel()
const tabOptions = computed(() => [
  { value: 'open', label: tabLabel('open', t('console.support.tabs.open')) },
  { value: 'mine', label: tabLabel('mine', t('console.support.tabs.mine')) },
  { value: 'closed', label: tabLabel('closed', t('console.support.tabs.closed')) },
  { value: 'stats', label: t('console.support.tabs.stats') },
])
</script>
