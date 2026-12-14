<!--
  VELO Frontend -- PhoneMastersView (FE-450)

  The masters on a phone: the tabs of the web table (all, under review,
  rejected) with their counts, the list as rows, and the invite. A row opens
  the master (console-masters-detail), where the application is decided or
  the status revoked. The tab and the page ride the URL, as on a computer.
-->

<template>
  <PhoneScreen
    :title="t('console.modules.masters')"
    :parent="{ name: 'console-dashboard' }"
    testid="phone-masters"
  >
    <template #actions>
      <VButton v-if="canManage" size="sm" variant="primary" @click="inviteOpen = true">{{
        t('console.masters.invite')
      }}</VButton>
    </template>

    <VSegment
      :model-value="tab"
      :options="tabOptions"
      compact
      scrollable
      @update:model-value="(value) => setTab(value as ConsoleMastersTab)"
    />

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('adminScreens.adminMasters.loadFailed')"
      @retry="query.refetch()"
    >
      <ul v-if="rows.length" class="phone-masters__list">
        <li v-for="row in rows" :key="row.id">
          <button
            type="button"
            class="phone-masters__row"
            data-testid="phone-master-row"
            @click="open(row.id)"
          >
            <PersonCell :name="row.name" :url="row.url" :sub="row.sub" />
            <ConsoleBadge :tone="row.tone">{{ row.status }}</ConsoleBadge>
          </button>
        </li>
      </ul>
      <p v-else class="phone-masters__empty">{{ t(`console.masters.empty.${tab}`) }}</p>
      <ConsolePager
        :page="page"
        :page-size="CONSOLE_PAGE_SIZE"
        :total="total"
        :shown="rows.length"
        @update:page="setPage"
      />
    </PeopleListCard>

    <MasterInviteModal :open="inviteOpen" shareable @close="inviteOpen = false" />
  </PhoneScreen>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VSegment } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import MasterInviteModal from '@/components/console/people/MasterInviteModal.vue'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import {
  masterStatusLabel,
  masterStatusTone,
  methodChips,
  tabOptions as tabOptionsOf,
} from '@/components/console/people/peopleTable'
import PhoneScreen from '@/components/console/phone/PhoneScreen.vue'
import {
  CONSOLE_PAGE_SIZE,
  consoleMastersCountQuery,
  consoleMastersPageQuery,
  onFailedRequest,
  type ConsoleMastersTab,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { lastPageOf, useRouteListState } from '@/composables/console/useRouteListState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { masterDisplayName } from '@/utils/adminHelpers'

const router = useRouter()
const toast = useToast()

const TABS: readonly [ConsoleMastersTab, ...ConsoleMastersTab[]] = ['all', 'pending', 'rejected']
const { tab, page, setTab, setPage, clampTo } = useRouteListState<ConsoleMastersTab>(TABS)

const { manages } = useConsoleAccess()
const canManage = computed(() => manages('masters'))
const inviteOpen = ref(false)

const query = useQuery(() => consoleMastersPageQuery({ tab: tab.value, page: page.value }))
const { loading, failed } = screenQueryState(query)
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))
onFailedRequest(query, (e) =>
  toast.error(extractApiError(e, t('adminScreens.adminMasters.loadFailedToast'))),
)

const total = computed(() => query.data.value?.total ?? 0)
const rows = computed(() =>
  (query.data.value?.items ?? []).map((master) => ({
    id: master.id,
    name: masterDisplayName(master),
    url: master.avatar_url,
    sub: methodChips(master)
      .map((chip) => chip.label)
      .join(', '),
    tone: masterStatusTone(master.master_status),
    status: masterStatusLabel(master.master_status),
  })),
)

function open(id: string): void {
  void router.push({ name: 'console-masters-detail', params: { id } })
}

// The counts on the tab labels: one-row requests of the same list. A failed
// one leaves its tab without a number; the list tells of its own failure.
const counts = {
  all: useQuery(() => consoleMastersCountQuery('all')),
  pending: useQuery(() => consoleMastersCountQuery('pending')),
  rejected: useQuery(() => consoleMastersCountQuery('rejected')),
} as const
const tabOptions = computed(() =>
  tabOptionsOf(
    TABS,
    (key) => t(`console.masters.tabs.${key}`),
    (key) => counts[key].data.value,
  ),
)
</script>

<style scoped>
.phone-masters__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.phone-masters__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  box-sizing: border-box;
  padding: var(--space-3);
  border: 0;
  background: transparent;
  color: var(--velo-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.phone-masters__list li + li {
  border-top: 1px solid var(--velo-border-light);
}

.phone-masters__row:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

.phone-masters__empty {
  margin: 0;
  padding: var(--space-5) var(--space-3);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
