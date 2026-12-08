<!--
  VELO Frontend -- CompanyEmployees (FE-357)

  The employees of a company, one page at a time: adding one of the people the
  data layer offers, and taking one out after a confirmation. The page lives in
  the URL.

  Background refetch keeps the table; a failed one is told once. Read-only (a
  role that only views the schools): the table alone.
-->

<template>
  <div class="company-employees" data-testid="company-employees">
    <form v-if="!readonly" class="company-employees__add" novalidate @submit.prevent="add">
      <VSelect
        v-model="picked"
        flush
        outlined
        class="company-employees__pick"
        :aria-label="t('console.companies.employees.pick')"
        :placeholder="t('console.companies.employees.pick')"
        :options="options"
        :disabled="adding"
      />
      <VButton type="submit" variant="primary" :loading="adding" :disabled="adding || !picked">
        {{ t('console.companies.employees.add') }}
      </VButton>
    </form>

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('console.companies.employees.loadFailed')"
      @retry="query.refetch()"
    >
      <ConsoleTable
        class="company-employees__table"
        :columns="columns"
        :rows="rows"
        :label="t('console.companies.card.employees')"
      >
        <template #cell-name="{ row }">
          <PersonCell :name="row.person.display_name" :sub="row.person.email ?? ''" />
        </template>
        <template #cell-added="{ row }">{{ formatDay(row.person.added_at) }}</template>
        <template #cell-action="{ row }">
          <VButton
            variant="ghost"
            size="sm"
            :aria-label="
              t('console.companies.employees.removeName', { name: row.person.display_name })
            "
            @click="target = row.person"
          >
            {{ t('console.companies.employees.remove') }}
          </VButton>
        </template>
        <template #empty>{{ t('console.companies.employees.empty') }}</template>
      </ConsoleTable>
      <ConsolePager
        :page="page"
        :page-size="CONSOLE_PAGE_SIZE"
        :total="total"
        :shown="rows.length"
        @update:page="setPage"
      />
    </PeopleListCard>

    <VConfirmDialog
      :open="target !== null"
      :message="
        t('console.companies.employees.removeConfirm', { name: target?.display_name ?? '' })
      "
      :confirm-label="t('console.companies.employees.remove')"
      :loading="removing"
      danger
      @confirm="remove"
      @cancel="target = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VConfirmDialog, VSelect } from '@/components/ui'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import {
  addCompanyEmployee,
  removeCompanyEmployee,
  type CompanyEmployee,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import {
  CONSOLE_PAGE_SIZE,
  consoleCompanyCandidatesQuery,
  consoleCompanyEmployeesQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useUrlPage } from '@/composables/console/useUrlPage'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Show the people without adding or removing any. */
  readonly?: boolean
}>()

const toast = useToast()
const { page, setPage } = useUrlPage()

const query = useQuery(() =>
  consoleCompanyEmployeesQuery({ id: props.companyId, page: page.value }),
)
const { loading, failed } = screenQueryState(query)
onFailedRequest(query, (e) =>
  toast.error(extractApiError(e, t('console.companies.employees.loadFailed'))),
)
// The last person of the last page taken out: step back to a page that exists.
watch(
  () => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE),
  (last) => {
    if (last !== undefined && page.value > last) setPage(last)
  },
  { immediate: true },
)

const rows = computed(() =>
  (query.data.value?.items ?? []).map((person) => ({ id: person.user_id, person })),
)
const total = computed(() => query.data.value?.total ?? 0)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.companies.employees.name') },
  { key: 'added', label: t('console.companies.employees.added'), width: 130, secondary: true },
  ...(props.readonly ? [] : [{ key: 'action', label: '', width: 120, align: 'end' as const }]),
])

const candidates = useQuery(() => consoleCompanyCandidatesQuery(!props.readonly))
const options = computed(() =>
  (candidates.data.value ?? []).map((p) => ({ value: p.user_id, label: p.display_name })),
)

const picked = ref('')
const target = ref<CompanyEmployee | null>(null)

const addMutation = useAdminMutation('changeEmployees', (userId: string) =>
  addCompanyEmployee(props.companyId, userId),
)
const adding = computed(() => addMutation.asyncStatus.value === 'loading')
const removeMutation = useAdminMutation('changeEmployees', (userId: string) =>
  removeCompanyEmployee(props.companyId, userId),
)
const removing = computed(() => removeMutation.asyncStatus.value === 'loading')

async function add(): Promise<void> {
  if (adding.value || !picked.value) return
  try {
    await addMutation.mutateAsync(picked.value)
    picked.value = ''
    toast.success(t('console.companies.employees.addedToast'))
  } catch (e) {
    toast.error(
      e instanceof ApiResponseError && e.status === 409
        ? t('console.companies.employees.already')
        : extractApiError(e, t('console.companies.employees.addFailed')),
    )
  }
}

async function remove(): Promise<void> {
  if (removing.value || !target.value) return
  try {
    await removeMutation.mutateAsync(target.value.user_id)
    target.value = null
    toast.success(t('console.companies.employees.removedToast'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.companies.employees.removeFailed')))
  }
}
</script>

<style scoped>
.company-employees {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.company-employees__add {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.company-employees__pick {
  width: 280px;
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.company-employees__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}
</style>
