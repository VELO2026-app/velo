<!--
  VELO Frontend -- ConsoleMastersView (FE-262, slice 1)

  The masters module of the web console: a table of masters in three tabs
  (all, under review, rejected) with the count of each on its label, and the
  "Invite a master" button. A row opens the master's card
  (console-masters-detail). The tab and the page live in the URL.

  DATA IS REAL: GET /admin/masters/list?status= one page at a time; the
  counts are one-row requests of the same endpoint. The paid sessions of the
  current month come from GET /admin/finance/accruals?month= (BE-249), the rate
  per session holding today from GET /admin/finance/masters/{id}/rate per row
  and the default of GET /admin/finance/prices (BE-246); a master without a
  rate of their own shows the default, marked so (FE-369). They stand beside
  the practices and students counts. Not on the backend yet, so not here:
  rating. Search and the direction and school filters have no API
  either: only a demo build offers them (api/adminListSearch.ts, FE-271) and
  names each master's school under the methods. No export: only the finance
  reports have one (PM-34).

  A demo build answers the sessions and the rate from invented data instead
  (api/adminMasterExtras.ts, FE-369), marked so, in place of the practices and
  students counts, and has a fourth tab with the invite links. A role that only views Masters gets no invite button; one
  without Finance gets neither the rate nor the payout balance.
-->

<template>
  <ConsolePage
    :title="t('console.modules.masters')"
    :crumbs="t('console.groups.people')"
    testid="console-masters"
  >
    <template #actions>
      <VButton v-if="canManage" variant="primary" @click="inviteOpen = true">{{
        t('console.masters.invite')
      }}</VButton>
    </template>
    <template #tabs>
      <VSegment
        :model-value="tab"
        :options="tabOptions"
        compact
        @update:model-value="(value) => setTab(value as ListTab)"
      />
    </template>

    <component :is="search.bar" v-if="search && !onInvites" />

    <component :is="invitesPanel" v-if="invitesPanel && onInvites" />
    <PeopleListCard
      v-else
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
        <template #cell-sessions="{ row }">{{ figures.sessionsText(row.master) }}</template>
        <template #cell-rate="{ row }">
          <span class="masters-rate">
            <span>{{ figures.rateText(row.master) }}</span>
            <span
              v-if="figures.rateIsDefault(row.master)"
              class="masters-rate__default"
              data-testid="master-rate-default"
              >{{ t('console.masters.figures.defaultRate') }}</span
            >
          </span>
        </template>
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

    <p v-if="figures.demo && !onInvites" class="masters-demo" data-testid="masters-demo-note">
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
      <span>{{ t('console.masters.figures.listNote') }}</span>
    </p>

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
import {
  masterInvitesPanel,
  useMasterFigures,
} from '@/components/console/people/useMasterListExtras'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'

const router = useRouter()
const toast = useToast()

type ListTab = ConsoleMastersTab | 'invites'

const invitesPanel = masterInvitesPanel()
const TABS: readonly [ListTab, ...ListTab[]] = invitesPanel
  ? ['all', 'pending', 'rejected', 'invites']
  : ['all', 'pending', 'rejected']

const { tab, page, setTab, setPage, clampTo } = useRouteListState<ListTab>(TABS)
const onInvites = computed(() => tab.value === 'invites')
// The invite links are no list of masters: the table is not read meanwhile.
const mastersTab = computed<ConsoleMastersTab>(() => (tab.value === 'invites' ? 'all' : tab.value))

const { manages } = useConsoleAccess()
const canManage = computed(() => manages('masters'))
const inviteOpen = ref(false)

const search = useMasterSearch()
const query = useQuery(() => ({
  ...(search
    ? search.page(mastersTab.value, page.value)
    : consoleMastersPageQuery({ tab: mastersTab.value, page: page.value })),
  enabled: !onInvites.value,
}))
const { loading, failed } = screenQueryState(query)
// The page of the invite links is theirs to keep in range.
clampTo(() =>
  onInvites.value ? undefined : lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE),
)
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
const figures = useMasterFigures(() => query.data.value?.items ?? [])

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
    (value) => (value === 'invites' ? undefined : counts[value].data.value),
  ),
)

// The payout balance is the payments option's: without it the column is not there.
const paymentsEnabled = consoleHasPayments()

// The design's sessions and per-session rate columns (FE-369); its rating waits
// for the backend. A normal build keeps the practices and students counts
// beside them: the card's own request does not carry them (they arrive null),
// so the list is the only place they show. The demo has its layout of PR #349.
const columns = computed<ConsoleTableColumn[]>(() => {
  const money = figures.money.value
  const number = (key: string, label: string, width: number, wide = false) => ({
    key,
    label,
    width,
    align: 'end' as const,
    secondary: true,
    wide,
  })
  const counted = [
    ...(figures.demo
      ? []
      : [
          // Only a wide screen has room for them beside the figures of the month.
          number('practices', t('adminScreens.adminMasters.practicesStat'), 64, true),
          number('students', t('adminScreens.adminMasters.studentsStat'), 72, true),
        ]),
    number('sessions', figures.sessionsLabel.value, figures.demo ? 130 : 112),
    ...(money ? [number('rate', t('console.masters.figures.rate'), figures.demo ? 100 : 120)] : []),
  ]
  return [
    // Beside the number columns of a normal build the name takes three shares of
    // the free space to the methods' one: a name is read whole, the methods
    // wrap to two lines.
    {
      key: 'master',
      label: t('console.masters.columns.master'),
      ...(figures.demo ? {} : { grow: 3 }),
    },
    { key: 'methods', label: t('console.masters.columns.methods') },
    { key: 'status', label: t('console.masters.columns.status'), width: 200 },
    ...counted,
    ...(paymentsEnabled && money
      ? [number('payout', t('adminScreens.adminMasters.toWithdrawStat'), figures.demo ? 110 : 96)]
      : []),
  ]
})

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
.masters-demo {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  margin: 0;
  font-size: var(--velo-fs-14);
  /* On the page itself, not on a card: the skin's page-text pair. */
  color: var(--velo-text-on-bg-muted);
}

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

.masters-rate {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
}

.masters-rate__default {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.masters-muted {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
