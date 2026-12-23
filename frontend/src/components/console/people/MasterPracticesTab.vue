<!--
  VELO Frontend -- MasterPracticesTab (FE-369)

  The "practices" tab of a master's card: every practice of this master but the
  drafts, newest first (GET /admin/practices?master_id=, BE-254); a row opens
  the practice. The columns are those of the Practices module without the
  master. The tab exists only for a role that may open that module
  (useMasterCardTabs), so nothing here asks about it; the price is there for a
  role that may see money.

  Background refetch keeps the table on screen; a failed one is told once.
-->

<template>
  <PeopleListCard
    :loading="loading"
    :failed="failed"
    :error-title="t('console.practices.loadFailed')"
    data-testid="master-practices"
    @retry="query.refetch()"
  >
    <ConsoleTable
      :columns="columns"
      :rows="rows"
      :label="t('console.masters.cardTabs.practices')"
      clickable
      @row-click="open"
    >
      <template #cell-when="{ row }">
        <span class="master-practices__stack">
          <span>{{ row.when }}</span>
          <span class="master-practices__sub">{{ row.duration }}</span>
        </span>
      </template>
      <template #cell-title="{ row }">
        <span class="master-practices__stack">
          <span class="master-practices__title">{{ row.title }}</span>
          <span class="master-practices__sub">{{ row.kind }}</span>
        </span>
      </template>
      <template #cell-booked="{ row }">
        <CapacityBar :booked="row.booked" :capacity="row.capacity" />
      </template>
      <template #empty>{{ t('console.masters.practicesEmpty') }}</template>
    </ConsoleTable>
    <ConsolePager
      :page="page"
      :page-size="ADMIN_PRACTICES_PAGE_SIZE"
      :total="total"
      :shown="rows.length"
      @update:page="setPage"
    />
  </PeopleListCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import CapacityBar from '@/components/console/content/CapacityBar.vue'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import { practicesOfMaster } from '@/components/console/people/useMasterCardTabs'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useClampedPage } from '@/composables/console/useUrlPage'
import {
  ADMIN_PRACTICES_PAGE_SIZE,
  adminPracticesPageQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import { formatMoney } from '@/utils/format'
import { useDirectionName } from '@/components/console/content/useDirectionName'

const props = defineProps<{
  /** The master. */
  masterId: string
}>()

const router = useRouter()
const toast = useToast()
const directionName = useDirectionName()

const { page, setPage, clampTo } = useClampedPage()
const query = useQuery(() =>
  adminPracticesPageQuery({
    scope: 'all',
    page: page.value,
    filters: practicesOfMaster(props.masterId),
  }),
)
const { loading, failed } = screenQueryState(query)
const total = computed(() => query.data.value?.total ?? 0)
clampTo(() => lastPageOf(query.data.value?.total, ADMIN_PRACTICES_PAGE_SIZE))
onFailedRequest(query, (e) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.loadFailed')))
})

const rows = computed(() =>
  (query.data.value?.items ?? []).map((p) => ({
    id: p.id,
    when: formatWhen(p.scheduled_at, p.timezone),
    duration: `${p.duration_minutes} ${t('common.duration.min')}`,
    title: p.title,
    kind: [
      p.direction ? directionName(p.direction) : null,
      t(`console.search.formats.${p.practice_type}`),
    ]
      .filter(Boolean)
      .join(' · '),
    price: formatMoney(p.price_cents, p.currency),
    booked: p.booked,
    capacity: p.capacity,
  })),
)

const { maySeeMoney } = useConsoleAccess()
// Below 1200 px the fixed columns give way to the title, as in the Practices module.
const { narrow } = useConsoleWidth()
const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'when', label: t('console.practices.columns.when'), width: narrow.value ? 150 : 180 },
  { key: 'title', label: t('console.practices.columns.practice') },
  { key: 'booked', label: t('console.practices.columns.booked'), width: narrow.value ? 120 : 160 },
  ...(maySeeMoney() && rows.value.length > 0
    ? [
        {
          key: 'price',
          label: t('console.practices.columns.price'),
          width: 96,
          align: 'end' as const,
        },
      ]
    : []),
])

function open(row: { id: string }): void {
  void router.push({ name: 'console-practices-detail', params: { id: row.id } })
}
</script>

<style scoped>
.master-practices__stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  min-width: 0;
}

.master-practices__title {
  overflow-wrap: anywhere;
}

.master-practices__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
