<!--
  VELO Frontend -- ConsolePracticesView (FE-262, slice 3)

  The practices module of the web console: every practice of the platform
  (not drafts, not deleted) in one table, a tab per scope (upcoming / past /
  all) and a pager. A row opens the practice (console-practices-detail).

  Data: `GET /admin/practices?scope=&limit=&offset=`, one Colada entry per
  scope and page (composables/queries/admin.ts). The scope and the page live
  in the URL (`?scope=past&page=2`), so a reload and the back button keep
  them. The API lists newest first, so the upcoming scope is paged from the
  end to put the nearest practices on page 1 (loadPracticesPage). The API has
  no search, filter by direction / master / date, format or price: the table
  shows what the answer carries. A demo build (api/adminListSearch.ts, FE-271)
  adds the search and the filters, names each practice's type and counts
  every tab. It also has what the API lacks (FE-370, api/adminPracticeExtras.ts):
  the "format" column with the B2B mark, the price for a role that may see
  money, and a "calendar" view of one week instead of the table (`?view=`).
-->

<template>
  <ConsolePage
    :title="t('console.modules.practices')"
    :crumbs="t('console.groups.content')"
    testid="console-practices"
  >
    <!-- The calendar shows a week of every practice: a scope has no place there. -->
    <template v-if="!calendar" #tabs>
      <VSegment
        compact
        :model-value="scope"
        :options="scopeOptions"
        :aria-label="t('console.practices.scopesLabel')"
        @update:model-value="setScope"
      />
    </template>

    <component :is="search.bar" v-if="search">
      <VSegment
        compact
        :model-value="calendar ? 'calendar' : 'list'"
        :options="viewOptions"
        :aria-label="t('console.practices.view.label')"
        @update:model-value="setView"
      />
    </component>

    <component
      :is="search.calendar"
      v-if="search && calendar"
      @open="(id: string) => openPractice({ id })"
    />
    <ConsoleCard v-else flush>
      <ConsoleLoading v-if="loading" data-testid="console-practices-loading" />
      <VEmptyState
        v-else-if="failed"
        icon="warning"
        :title="t('console.practices.loadFailed')"
        :description="errorText"
      >
        <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
      </VEmptyState>
      <template v-else>
        <ConsoleTable
          clickable
          :columns="columns"
          :rows="rows"
          :label="t('console.practices.tableLabel')"
          @row-click="openPractice"
        >
          <template #cell-when="{ row }">
            <span class="console-practices__stack">
              <span>{{ formatWhen(row.scheduled_at, row.timezone) }}</span>
              <span class="console-practices__sub">{{
                `${row.duration_minutes} ${t('common.duration.min')}`
              }}</span>
            </span>
          </template>
          <template #cell-title="{ row }">
            <span class="console-practices__stack">
              <span class="console-practices__title">{{ row.title }}</span>
              <span v-if="subline(row)" class="console-practices__sub">{{ subline(row) }}</span>
              <!-- Under 1200 px the format column is gone. -->
              <component
                :is="search.badges"
                v-if="search && narrow && row.venue && row.segment"
                :venue="row.venue"
                :segment="row.segment"
              />
            </span>
          </template>
          <template #cell-format="{ row }">
            <component
              :is="search.badges"
              v-if="search && row.venue && row.segment"
              :venue="row.venue"
              :segment="row.segment"
            />
          </template>
          <template #cell-price="{ row }">{{ priceOf(row) }}</template>
          <template #cell-master_name="{ row }">
            <VAvatar class="console-practices__avatar" :name="row.master_name" size="sm" />
            <span class="console-practices__master">{{ row.master_name }}</span>
          </template>
          <template #cell-booked="{ row }">
            <CapacityBar :booked="row.booked" :capacity="row.capacity" />
          </template>
          <template #empty>{{
            search?.filtered.value
              ? t('adminScreens.adminReports.filterNoHits')
              : t('console.practices.empty')
          }}</template>
        </ConsoleTable>
        <ConsolePager
          v-if="total > 0"
          :page="page"
          :page-size="ADMIN_PRACTICES_PAGE_SIZE"
          :total="total"
          :shown="rows.length"
          @update:page="setPage"
        />
      </template>
    </ConsoleCard>
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VAvatar, VButton, VEmptyState, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import CapacityBar from '@/components/console/content/CapacityBar.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import { formatWhen } from '@/utils/console/date'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import type { AdminPracticeScope } from '@/api/admin'
import type { PracticeFormat } from '@/api/adminListSearch'
import type { PracticeExtras } from '@/api/adminPracticeExtras'
import type { AdminPracticeListItem } from '@/api/types'
import {
  ADMIN_PRACTICES_PAGE_SIZE,
  adminPracticesPageQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatCount, formatMoney } from '@/utils/format'
import { useDirectionName } from '@/components/console/content/useDirectionName'
import { usePracticeSearch } from '@/components/console/demo/usePracticeSearch'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const directionName = useDirectionName()

const SCOPES: readonly AdminPracticeScope[] = ['upcoming', 'past', 'all']

// The URL is the state; a value it does not know falls back to the default.
const scope = computed<AdminPracticeScope>(() => {
  const raw = route.query.scope
  return SCOPES.find((s) => s === raw) ?? 'upcoming'
})
const page = computed<number>(() => {
  const n = Number(route.query.page)
  return Number.isInteger(n) && n >= 1 ? n : 1
})

const search = usePracticeSearch()

/** The query with a scope and a page; where there are filters, theirs are kept. */
function queryWith(nextScope: AdminPracticeScope, nextPage: number) {
  const { page: _page, ...filters } = route.query
  return {
    ...(search ? filters : {}),
    scope: nextScope,
    ...(nextPage > 1 ? { page: String(nextPage) } : {}),
  }
}

function setScope(value: string): void {
  const next = SCOPES.find((s) => s === value)
  if (next === undefined || next === scope.value) return
  // A new scope starts at its first page (no `page` in the URL).
  void router.replace({ query: queryWith(next, 1) })
}

function setPage(next: number): void {
  void router.replace({ query: queryWith(scope.value, next) })
}

// The calendar is a view of the same screen, only where there is a search.
const calendar = computed(() => search !== null && route.query.view === 'calendar')

const viewOptions = computed<SegmentOption[]>(() =>
  (['list', 'calendar'] as const).map((value) => ({
    value,
    label: t(`console.practices.view.${value}`),
  })),
)

// The scope, the page and the week stay in the URL across a switch.
function setView(value: string): void {
  const { view: _view, ...rest } = route.query
  void router.replace({ query: value === 'calendar' ? { ...rest, view: 'calendar' } : rest })
}

// One entry per scope and page: a switch shows the loader, never the rows of
// the previous scope.
const listQuery = useQuery(() =>
  search
    ? { ...search.page(scope.value, page.value), enabled: !calendar.value }
    : adminPracticesPageQuery({ scope: scope.value, page: page.value }),
)
const { loading, failed } = screenQueryState(listQuery)
const errorText = computed(() => extractApiError(listQuery.error.value, t('common.loadError')))

// A page past the end (a kept link, a list that shrank) goes to the last page;
// an empty list goes to the first. The answer's total says where the end is.
watch(
  () => listQuery.data.value,
  (data) => {
    if (data === undefined) return
    const last = Math.max(1, Math.ceil(data.total / ADMIN_PRACTICES_PAGE_SIZE))
    if (page.value > last) setPage(last)
  },
  { immediate: true },
)

// A failed refetch over a table shown (a return to the app) is told.
onFailedRequest(listQuery, (e) => {
  if (listQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.loadFailed')))
})

function retry(): void {
  void listQuery.refetch()
}

// Spread: ConsoleTable rows are plain records, the API items are interfaces.
// Only a searched row names the type, the format, the client and the price.
const rows = computed(() => {
  const items: (AdminPracticeListItem &
    Partial<PracticeExtras> & { practice_type?: PracticeFormat })[] =
    listQuery.data.value?.items ?? []
  return items.map((item) => ({ ...item }))
})
const total = computed(() => listQuery.data.value?.total ?? 0)

// Money outside Finance: the column is there when a row's price may be shown.
const { maySeeMoney } = useConsoleAccess()
const showsPrice = computed(() => rows.value.some((row) => maySeeMoney(row.finance_visible)))

function priceOf(row: Partial<PracticeExtras>): string {
  return row.price_cents !== undefined && row.currency && maySeeMoney(row.finance_visible)
    ? formatMoney(row.price_cents, row.currency)
    : '—'
}

// Below 1200 px the master column goes: its name moves under the title, and so
// do the format badges.
const { narrow, medium } = useConsoleWidth()

const columns = computed<ConsoleTableColumn[]>(() => {
  // With two columns more, a searched table trims its others, and already under
  // 1400 px gives way further.
  const tight = narrow.value || (search !== null && medium.value)
  return [
    { key: 'when', label: t('console.practices.columns.when'), width: tight ? 150 : 180 },
    { key: 'title', label: t('console.practices.columns.practice') },
    ...(narrow.value
      ? []
      : [
          {
            key: 'master_name',
            label: t('console.practices.columns.master'),
            width: tight ? 170 : search ? 200 : 220,
          },
        ]),
    ...(search && !narrow.value
      ? [{ key: 'format', label: t('console.practices.columns.format'), width: tight ? 116 : 152 }]
      : []),
    {
      key: 'booked',
      label: t('console.practices.columns.booked'),
      width: tight ? 120 : search ? 140 : 160,
    },
    ...(showsPrice.value
      ? [
          {
            key: 'price',
            label: t('console.practices.columns.price'),
            width: 96,
            align: 'end' as const,
          },
        ]
      : []),
  ]
})

/** The grey line under a practice title: its direction and format, and the master when the column is gone. */
function subline(row: {
  direction: string | null
  master_name: string
  practice_type?: PracticeFormat
}): string {
  return [
    row.direction ? directionName(row.direction) : null,
    row.practice_type ? t(`console.search.formats.${row.practice_type}`) : null,
    narrow.value ? row.master_name : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

// The count of the tab on screen is the answer's total ("Upcoming · 64"); the
// others are not known without a request of their own, which the demo build
// makes (its totals are the scopes', filters aside).
function scopeCount(value: AdminPracticeScope): number | undefined {
  if (search) return search.count(value)
  return value === scope.value ? listQuery.data.value?.total : undefined
}

const scopeOptions = computed<SegmentOption[]>(() =>
  SCOPES.map((value) => {
    const label = t(`console.practices.scope.${value}`)
    const count = scopeCount(value)
    return { value, label: count === undefined ? label : `${label} · ${formatCount(count)}` }
  }),
)

function openPractice(row: { id: string }): void {
  void router.push({ name: 'console-practices-detail', params: { id: row.id } })
}
</script>

<style scoped>
.console-practices__stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  min-width: 0;
}

.console-practices__title {
  overflow-wrap: anywhere;
}

.console-practices__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.console-practices__master {
  overflow-wrap: anywhere;
}

/* The kit paints the initials in the primary colour on a tint (4.09:1 on gold). */
.console-practices__avatar :deep(.v-avatar__initials) {
  color: var(--velo-text-primary);
}
</style>
