<!--
  VELO Frontend -- ConsoleCompaniesView (FE-357)

  The schools module of the web console: schools and companies in one table
  (Figma "People / schools and companies / 1440"), tabs by type and for the
  frozen ones, a search by name or curator, and, where the build has it, the
  form of a new company. A row opens the card of the school or company. The
  price of a session is there only for an admin who may see money
  (`finance_visible` and a role that has Finance).

  In a normal build the table is real: a company is a closed school (BE-247),
  its price is the real one (BE-246). The form of a new company has no endpoint
  yet: a demo build shows it, and the whole table, on invented data and the page
  says so (utils/console/companyCapabilities.ts).

  The tab, the search and the page live in the URL.
-->

<template>
  <ConsolePage
    :title="t('console.modules.schools')"
    :crumbs="t('console.groups.people')"
    testid="console-companies"
  >
    <template #title-extra>
      <ConsoleBadge v-if="caps.demo" tone="warning">{{
        t('console.finance.demo.badge')
      }}</ConsoleBadge>
      <ConsoleBadge v-if="!canManage" data-testid="view-only">{{
        t('console.viewOnly')
      }}</ConsoleBadge>
    </template>
    <template v-if="canManage && caps.requisites" #actions>
      <VButton variant="primary" @click="creating = true">{{ t('console.companies.add') }}</VButton>
    </template>
    <template #tabs>
      <VSegment
        :model-value="tab"
        :options="tabOptions"
        compact
        @update:model-value="(value) => setTab(value as ConsoleSchoolsTab)"
      />
      <!-- A wrapper: the kit field passes a class on to its input. -->
      <div class="companies-search">
        <VInput
          v-model="search"
          kind="search"
          hide-label
          :label="t('console.companies.search')"
          :placeholder="t('console.companies.search')"
        />
      </div>
    </template>

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('school.loadFailed')"
      @retry="query.refetch()"
    >
      <ConsoleTable
        class="companies-table"
        :columns="columns"
        :rows="rows"
        :label="t('console.modules.schools')"
        clickable
        @row-click="(row) => open(row.id)"
      >
        <template #cell-name="{ row }">
          <span class="companies-name">
            <span class="companies-name__text">{{ row.school.name }}</span>
            <ConsoleBadge :tone="row.school.kind === 'company' ? 'info' : 'muted'">
              {{ t(`console.companies.kind.${row.school.kind}`) }}
            </ConsoleBadge>
          </span>
        </template>
        <template #cell-curator="{ row }">
          <PersonCell
            :name="row.school.curator.display_name || DASH"
            :sub="row.school.curator.title ?? ''"
          />
        </template>
        <template #cell-masters="{ row }">{{ row.school.masters_count }}</template>
        <template #cell-students="{ row }">{{ row.school.students_count }}</template>
        <template #cell-price="{ row }">{{ price(row.school) }}</template>
        <template #cell-status="{ row }">
          <ConsoleBadge :tone="row.school.is_active ? 'success' : 'muted'">
            {{
              row.school.is_active
                ? t('adminScreens.adminSchools.active')
                : t('adminScreens.adminSchools.frozen')
            }}
          </ConsoleBadge>
        </template>
        <template #empty>{{ t('console.companies.empty') }}</template>
      </ConsoleTable>
      <ConsolePager
        :page="page"
        :page-size="CONSOLE_PAGE_SIZE"
        :total="total"
        :shown="rows.length"
        @update:page="setPage"
      />
    </PeopleListCard>

    <p v-if="caps.requisites" class="companies-note">{{ t('console.companies.note') }}</p>
    <p v-else class="companies-note">{{ t('console.companies.noteClosed') }}</p>

    <CompanyModal
      v-if="caps.requisites"
      :open="creating"
      @close="creating = false"
      @saved="onCreated"
    />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VInput, VSegment } from '@/components/ui'
import CompanyModal from '@/components/console/companies/CompanyModal.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { countedLabel } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { DASH } from '@/components/console/people/peopleTable'
import type { ConsoleSchoolRow } from '@/api/adminCompanies'
import {
  CONSOLE_PAGE_SIZE,
  consoleCompaniesPageQuery,
  onFailedRequest,
  type ConsoleSchoolsTab,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { lastPageOf, useRouteListState } from '@/composables/console/useRouteListState'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'
import { useToast } from '@/composables/useToast'
import { companyCapabilities } from '@/utils/console/companyCapabilities'

const TABS = ['all', 'school', 'company', 'frozen'] as const satisfies readonly ConsoleSchoolsTab[]

const route = useRoute()
const router = useRouter()
const toast = useToast()

const { tab, page, setTab, setPage, setQuery, clampTo } = useRouteListState<ConsoleSchoolsTab>(TABS)

/** What the URL asks to search for; the field is its draft. */
const asked = computed(() => (typeof route.query.search === 'string' ? route.query.search : ''))
const search = ref(asked.value)
useDebouncedSearch(search, (value) => {
  const next = value.trim()
  if (next !== asked.value) setQuery({ search: next || undefined })
})
// The back button changes the URL under the field.
watch(asked, (value) => {
  if (value !== search.value.trim()) search.value = value
})

const caps = companyCapabilities()
const creating = ref(false)
const { maySeeMoney, manages } = useConsoleAccess()
// A role that only views the schools reads the table and adds nothing.
const canManage = computed(() => manages('schools'))

const query = useQuery(() =>
  consoleCompaniesPageQuery({ tab: tab.value, search: asked.value, page: page.value }),
)
const { loading, failed } = screenQueryState(query)
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))
onFailedRequest(query, () => toast.error(t('school.loadFailed')))

const rows = computed(() => (query.data.value?.items ?? []).map((s) => ({ id: s.id, school: s })))
const total = computed(() => query.data.value?.total ?? 0)

const tabOptions = computed(() =>
  TABS.map((value) => ({
    value,
    label: countedLabel(t(`console.companies.tabs.${value}`), query.data.value?.counts[value] ?? 0),
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.schools.columns.name') },
  { key: 'curator', label: t('console.schools.columns.curator') },
  {
    key: 'masters',
    label: t('console.schools.columns.masters'),
    width: 90,
    align: 'end',
    secondary: true,
  },
  {
    key: 'students',
    label: t('console.schools.columns.students'),
    width: 100,
    align: 'end',
    secondary: true,
  },
  ...(maySeeMoney(query.data.value?.finance_visible)
    ? [{ key: 'price', label: t('console.companies.price'), width: 100, align: 'end' as const }]
    : []),
  { key: 'status', label: t('console.schools.columns.status'), width: 130 },
])

function price(school: ConsoleSchoolRow): string {
  return school.session_price_cents === null
    ? DASH
    : formatReportMoney(school.session_price_cents, query.data.value?.currency ?? '')
}

function open(id: string): void {
  void router.push({ name: 'console-schools-detail', params: { id } })
}

function onCreated(id: string): void {
  creating.value = false
  open(id)
}
</script>

<style scoped>
.companies-search {
  width: 260px;
  margin-left: auto;
}

.companies-search :deep(.v-input) {
  margin-bottom: 0;
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.companies-table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}

.companies-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.companies-name__text {
  overflow-wrap: anywhere;
}

.companies-note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
}
</style>
