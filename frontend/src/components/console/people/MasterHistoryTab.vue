<!--
  VELO Frontend -- MasterHistoryTab (FE-369)

  The "history" tab of a master's card: the admin actions taken on this master,
  newest first, in the words of the action journal. The actions about money are
  there only for an admin who may see the master's money.

  DATA IS INVENTED until the API exists (api/adminMasterExtras.ts), and the tab
  says so. Background refetch keeps the table on screen; a failed one is told
  once.
-->

<template>
  <PeopleListCard
    :loading="loading"
    :failed="failed"
    :error-title="t('console.settings.journal.loadFailed')"
    data-testid="master-history"
    @retry="query.refetch()"
  >
    <div class="master-history__head">
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
    </div>
    <ConsoleTable :columns="columns" :rows="rows" :label="t('console.masters.cardTabs.history')">
      <template #cell-who="{ row }">
        <PersonCell :name="row.entry.actor.name" :sub="row.entry.actor.role_name" />
      </template>
      <template #cell-action="{ row }">
        <span class="master-history__action">{{ row.text }}</span>
      </template>
      <template #cell-module="{ row }">
        <ConsoleBadge>{{ t(`console.modules.${row.entry.module}`) }}</ConsoleBadge>
      </template>
      <template #empty>{{ t('console.settings.journal.empty') }}</template>
    </ConsoleTable>
    <ConsolePager
      :page="page"
      :page-size="CONSOLE_PAGE_SIZE"
      :total="total"
      :shown="rows.length"
      @update:page="setPage"
    />
  </PeopleListCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { auditText } from '@/components/console/settings/auditText'
import type { AdminMasterDetail } from '@/api/admin'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useClampedPage } from '@/composables/console/useUrlPage'
import {
  adminMasterHistoryQuery,
  CONSOLE_PAGE_SIZE,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { masterDisplayName } from '@/utils/adminHelpers'

const props = defineProps<{
  /** The master. */
  master: AdminMasterDetail
  /** Whether this admin may see the master's money. */
  money: boolean
}>()

const toast = useToast()
const zone = useViewerTimezone()

const { page, setPage, clampTo } = useClampedPage()
const query = useQuery(() =>
  adminMasterHistoryQuery({
    master: {
      id: props.master.id,
      master_status: props.master.master_status,
      name: masterDisplayName(props.master),
    },
    money: props.money,
    page: page.value,
  }),
)
const { loading, failed } = screenQueryState(query)
const total = computed(() => query.data.value?.total ?? 0)
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))
onFailedRequest(query, (e) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(e, t('console.settings.journal.loadFailed')))
})

const rows = computed(() =>
  (query.data.value?.items ?? []).map((entry) => ({
    id: entry.id,
    entry,
    when: formatDay(entry.at, zone.value),
    text: auditText(entry),
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'when', label: t('console.settings.journal.when'), width: 110 },
  { key: 'who', label: t('console.settings.journal.who'), width: 220 },
  { key: 'action', label: t('console.settings.journal.action') },
  { key: 'module', label: t('console.settings.journal.module'), width: 150, secondary: true },
])
</script>

<style scoped>
.master-history__head {
  display: flex;
  padding: var(--space-3) var(--space-3) var(--space-2);
}

.master-history__action {
  overflow-wrap: anywhere;
}
</style>
