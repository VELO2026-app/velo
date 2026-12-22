<!--
  VELO Frontend -- MasterPracticesTab (FE-369)

  The "practices" tab of a master's card: every practice of this master, newest
  first; a row opens the practice. The tab exists only for a role that may open
  the Practices module (useMasterCardExtras), so nothing here asks about it.

  The practices are the instance's own. A demo build picks them by the master's
  name as the list writes it (api/adminMasterExtras.ts); the API filters by
  `master_id` since BE-254, the tab does not use it yet (FE-369).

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
      <template #cell-title="{ row }">
        <span class="master-practices__stack">
          <span class="master-practices__title">{{ row.title }}</span>
          <span v-if="row.direction" class="master-practices__sub">{{ row.direction }}</span>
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
import type { AdminMasterDetail } from '@/api/admin'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useClampedPage } from '@/composables/console/useUrlPage'
import {
  ADMIN_PRACTICES_PAGE_SIZE,
  adminMasterPracticesQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import { useDirectionName } from '@/components/console/content/useDirectionName'

const props = defineProps<{
  /** The master. */
  master: AdminMasterDetail
}>()

const router = useRouter()
const toast = useToast()
const directionName = useDirectionName()

// The name the practices list carries (backend: the profile's, else the first).
const name = computed(() => props.master.display_name || props.master.first_name || '')

const { page, setPage, clampTo } = useClampedPage()
const query = useQuery(() => adminMasterPracticesQuery({ name: name.value, page: page.value }))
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
    title: p.title,
    direction: p.direction ? directionName(p.direction) : '',
    booked: p.booked,
    capacity: p.capacity,
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'when', label: t('console.practices.columns.when'), width: 180 },
  { key: 'title', label: t('console.practices.columns.practice') },
  { key: 'booked', label: t('console.practices.columns.booked'), width: 160 },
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
