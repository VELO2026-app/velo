<!--
  VELO Frontend -- ConsoleMastersView (FE-262, slice 1)

  The masters module of the web console: a table of masters in three tabs
  (all, under review, rejected) with the count of each on its label, and the
  "Invite a master" button. A row opens the master's card
  (console-masters-detail). The tab and the page live in the URL.

  DATA IS REAL: GET /admin/masters/list?status= one page at a time; the
  counts are one-row requests of the same endpoint. Not on the backend yet,
  so not here: export, and the columns for sessions, rating and the
  per-session rate. Search and the direction and school filters have no API
  either: only a demo build offers them (api/adminListSearch.ts, FE-271) and
  names each master's school under the methods.
-->

<template>
  <ConsolePage
    :title="t('console.modules.masters')"
    :crumbs="t('console.groups.people')"
    testid="console-masters"
  >
    <template #actions>
      <VButton variant="primary" @click="inviteOpen = true">{{
        t('console.masters.invite')
      }}</VButton>
    </template>
    <template #tabs>
      <VSegment
        :model-value="tab"
        :options="tabOptions"
        compact
        @update:model-value="(value) => setTab(value as ConsoleMastersTab)"
      />
    </template>

    <component :is="search.bar" v-if="search" />

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('adminScreens.adminMasters.loadFailed')"
      @retry="query.refetch()"
    >
      <ConsoleTable
        :columns="columns"
        :rows="rows"
        :label="t('console.modules.masters')"
        clickable
        @row-click="(row) => open(row.master)"
      >
        <template #cell-master="{ row }">
          <PersonCell
            :name="masterDisplayName(row.master)"
            :url="row.master.avatar_url"
            :sub="accountLines(row.master.telegram_id, row.master.account_email)"
          />
        </template>
        <template #cell-methods="{ row }">
          <span class="masters-cell" :class="{ 'masters-cell--school': row.school }">
            <span v-if="row.directions" class="masters-methods" :title="row.methods">{{
              row.directions
            }}</span>
            <span v-else class="masters-muted">{{ DASH }}</span>
            <span v-if="row.school" class="masters-school" data-testid="master-school">{{
              row.school
            }}</span>
          </span>
        </template>
        <template #cell-status="{ row }">
          <div class="masters-status">
            <ConsoleBadge :tone="masterStatusTone(row.master.master_status)">
              {{ masterStatusLabel(row.master.master_status) }}
            </ConsoleBadge>
            <!-- A school counts active and frozen alike (the admin needs to see what stays attached). -->
            <ConsoleBadge v-if="(row.master.schools_count ?? 0) > 0" tone="info">
              {{ t('adminScreens.adminMasters.curatorRole') }} · {{ row.master.schools_count }}
            </ConsoleBadge>
          </div>
        </template>
        <template #cell-practices="{ row }">{{ countText(row.master.practices_count) }}</template>
        <template #cell-students="{ row }">{{ countText(row.master.students_count) }}</template>
        <template #cell-payout="{ row }">{{ payoutText(row.master.available_cents) }}</template>
        <template #empty>{{ emptyText }}</template>
      </ConsoleTable>
      <ConsolePager
        :page="page"
        :page-size="CONSOLE_PAGE_SIZE"
        :total="total"
        :shown="rows.length"
        @update:page="setPage"
      />
    </PeopleListCard>

    <MasterInviteModal :open="inviteOpen" @close="inviteOpen = false" />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VSegment } from '@/components/ui'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import MasterInviteModal from '@/components/console/people/MasterInviteModal.vue'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import {
  DASH,
  accountLines,
  countText,
  masterStatusLabel,
  masterStatusTone,
  methodChips,
  payoutText,
  tabOptions as tabOptionsOf,
} from '@/components/console/people/peopleTable'
import type { AdminMasterListItem } from '@/api/admin'
import {
  CONSOLE_PAGE_SIZE,
  consoleMastersCountQuery,
  consoleMastersPageQuery,
  onFailedRequest,
  type ConsoleMastersTab,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { lastPageOf, useRouteListState } from '@/composables/console/useRouteListState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { masterDisplayName } from '@/utils/adminHelpers'
import { consoleHasPayments } from '@/utils/console/options'
import { useMasterSearch } from '@/components/console/demo/useMasterSearch'

const router = useRouter()
const toast = useToast()

const TABS = ['all', 'pending', 'rejected'] as const satisfies readonly ConsoleMastersTab[]

const { tab, page, setTab, setPage, clampTo } = useRouteListState<ConsoleMastersTab>(TABS)

const inviteOpen = ref(false)

const search = useMasterSearch()
const query = useQuery(() =>
  search
    ? search.page(tab.value, page.value)
    : consoleMastersPageQuery({ tab: tab.value, page: page.value }),
)
const { loading, failed } = screenQueryState(query)
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))
onFailedRequest(query, (e) =>
  toast.error(extractApiError(e, t('adminScreens.adminMasters.loadFailedToast'))),
)

// One row per master: ConsoleTable wants a plain record, the cells read the master.
const rows = computed(() => {
  // Only a searched row names the school.
  const items: (AdminMasterListItem & { school_name?: string | null })[] =
    query.data.value?.items ?? []
  return items.map((m) => {
    const chips = methodChips(m)
    return {
      id: m.id,
      master: m,
      school: m.school_name ?? '',
      // The row names the directions; the tooltip carries the styles too.
      directions: chips
        .filter((c) => !c.muted)
        .map((c) => c.label)
        .join(', '),
      methods: chips.map((c) => c.label).join(', '),
    }
  })
})
const total = computed(() => query.data.value?.total ?? 0)

// A tab's total is its own one-row request; the label shows it once it is there.
const counts = {
  all: useQuery(() => consoleMastersCountQuery('all')),
  pending: useQuery(() => consoleMastersCountQuery('pending')),
  rejected: useQuery(() => consoleMastersCountQuery('rejected')),
} as const
const tabOptions = computed(() =>
  tabOptionsOf(
    TABS,
    (value) => t(`console.masters.tabs.${value}`),
    (value) => counts[value].data.value,
  ),
)

// The payout balance is the payments option's: without it the column is not there.
const paymentsEnabled = consoleHasPayments()

// FE-264: practices, students and payout stand in for the design's sessions,
// rating and per-session rate columns until the backend has them (BE-246, BE-249).
const columns = computed<ConsoleTableColumn[]>(() =>
  [
    { key: 'master', label: t('console.masters.columns.master') },
    { key: 'methods', label: t('console.masters.columns.methods') },
    { key: 'status', label: t('console.masters.columns.status'), width: 200 },
    {
      key: 'practices',
      label: t('adminScreens.adminMasters.practicesStat'),
      width: 80,
      align: 'end' as const,
      secondary: true,
    },
    {
      key: 'students',
      label: t('adminScreens.adminMasters.studentsStat'),
      width: 90,
      align: 'end' as const,
      secondary: true,
    },
    {
      key: 'payout',
      label: t('adminScreens.adminMasters.toWithdrawStat'),
      width: 110,
      align: 'end' as const,
      secondary: true,
    },
  ].filter((column) => column.key !== 'payout' || paymentsEnabled),
)

const emptyText = computed(() =>
  search?.filtered.value
    ? t('adminScreens.adminReports.filterNoHits')
    : t(`console.masters.empty.${tab.value}`),
)

function open(master: AdminMasterListItem): void {
  void router.push({ name: 'console-masters-detail', params: { id: master.id } })
}
</script>

<style scoped>
.masters-methods {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow-wrap: anywhere;
}

/* Without a school the wrapper takes no part in the cell's layout. */
.masters-cell {
  display: contents;
}

.masters-cell--school {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.masters-school {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.masters-status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  padding: var(--space-2) 0;
}

.masters-muted {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
