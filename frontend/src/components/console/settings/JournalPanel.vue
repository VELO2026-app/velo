<!--
  VELO Frontend -- JournalPanel (FE-270)

  The "action journal" tab of the settings: who did what, when and in which
  module, one month at a time, newest first. Filters: a person, a module, a
  search in the object; they and the page live in the URL. A change of a
  filter goes back to the first page. The server owns the search and the
  paging (BE-253); this screen only asks.
-->

<template>
  <div class="journal">
    <div class="journal__filters">
      <div class="journal__search">
        <VInput
          v-model="search"
          type="search"
          :aria-label="t('console.settings.journal.searchLabel')"
          :placeholder="t('console.settings.journal.search')"
          autocomplete="off"
        />
      </div>
      <div class="journal__select">
        <VSelect
          flush
          outlined
          :aria-label="t('console.settings.journal.who')"
          :model-value="actor"
          :options="actorOptions"
          @update:model-value="(value) => setQuery({ actor: value === ALL ? undefined : value })"
        />
      </div>
      <div class="journal__select">
        <VSelect
          flush
          outlined
          :aria-label="t('console.settings.journal.module')"
          :model-value="module ?? ALL"
          :options="moduleOptions"
          @update:model-value="(value) => setQuery({ module: value === ALL ? undefined : value })"
        />
      </div>
      <ConsoleStepper
        :label="formatMonth(month)"
        :prev-label="t('console.settings.journal.prevMonth')"
        :next-label="t('console.settings.journal.nextMonth')"
        :at-end="isCurrent"
        @step="step"
      />
    </div>

    <PeopleListCard
      :loading="loading"
      :failed="failed"
      :error-title="t('console.settings.journal.loadFailed')"
      @retry="query.refetch()"
    >
      <ConsoleTable :columns="columns" :rows="rows" :label="t('console.settings.journal.table')">
        <template #cell-when="{ row }">{{ row.when }}</template>
        <template #cell-who="{ row }">
          <PersonCell :name="row.entry.actor.name" :sub="row.entry.actor.role_name" />
        </template>
        <template #cell-action="{ row }">
          <span class="journal__action">{{ row.text }}</span>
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
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VInput, VSelect } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleStepper from '@/components/console/ConsoleStepper.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatMonth } from '@/components/console/finance/reportFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { AUDIT_ACTIONS, type AuditAction, type AuditEntry } from '@/api/adminAccess'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { useUrlPage } from '@/composables/console/useUrlPage'
import {
  adminAuditQuery,
  adminTeamQuery,
  CONSOLE_PAGE_SIZE,
  onFailedRequest,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { isOptionEnabled } from '@/platform/instance'
import { CONSOLE_MODULES, consoleModuleVisible } from '@/utils/console/modules'
import { labelOrRaw } from '@/utils/console/labelOrRaw'
import { formatDayMonth, formatTime } from '@/utils/format'

/** The "no filter" value of a select (a native select cannot hold undefined). */
const ALL = 'all'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const zone = useViewerTimezone()

const queryText = (name: string): string | undefined => {
  const value = route.query[name]
  return typeof value === 'string' && value !== '' ? value : undefined
}

const { month, isCurrent, step } = useUrlMonth(['page'])
const { page, setPage } = useUrlPage()
const actor = computed(() => queryText('actor') ?? ALL)
const module = computed(() => CONSOLE_MODULES.find((m) => m.key === route.query.module)?.key)
const needle = computed(() => queryText('q'))

/** Change filters of the URL; the page goes back to the first. */
function setQuery(marks: Record<string, string | undefined>): void {
  void router.replace({ query: { ...route.query, ...marks, page: undefined } })
}

const search = ref(needle.value ?? '')
// The URL is the truth: a Back that changes `q` moves the field with it.
watch(needle, (value) => {
  if ((value ?? '') !== search.value.trim()) search.value = value ?? ''
})
useDebouncedSearch(search, (value) => {
  const next = value.trim() || undefined
  if (next !== needle.value) setQuery({ q: next })
})

// The month in the viewer's time zone, as the instants that bound it.
const period = computed(() => {
  const start = DateTime.fromFormat(month.value, 'yyyy-MM', { zone: zone.value ?? 'UTC' })
  return {
    from: start.toUTC().toISO() as string,
    to: start.plus({ months: 1 }).toUTC().toISO() as string,
  }
})

const query = useQuery(() =>
  adminAuditQuery({
    actor_id: actor.value === ALL ? undefined : actor.value,
    module: module.value,
    ...period.value,
    q: needle.value,
    limit: CONSOLE_PAGE_SIZE,
    offset: (page.value - 1) * CONSOLE_PAGE_SIZE,
  }),
)
const { loading, failed } = screenQueryState(query)
const total = computed(() => query.data.value?.total ?? 0)
// A failed refetch over the page shown is told once.
onFailedRequest(query, (error) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(error, t('console.settings.journal.loadFailed')))
})

const team = useQuery(adminTeamQuery)
const actorOptions = computed(() => [
  { value: ALL, label: t('console.settings.journal.allPeople') },
  ...(team.data.value ?? []).map((m) => ({ value: m.user_id, label: m.name })),
])
const moduleOptions = computed(() => [
  { value: ALL, label: t('console.settings.journal.allModules') },
  ...CONSOLE_MODULES.filter((m) => consoleModuleVisible(m, isOptionEnabled, null)).map((m) => ({
    value: m.key,
    label: t(`console.modules.${m.key}`),
  })),
])

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'when', label: t('console.settings.journal.when'), width: 130 },
  { key: 'who', label: t('console.settings.journal.who'), width: 220 },
  { key: 'action', label: t('console.settings.journal.action') },
  { key: 'module', label: t('console.settings.journal.module'), width: 170, secondary: true },
])

const isAction = (value: string): value is AuditAction =>
  (AUDIT_ACTIONS as readonly string[]).includes(value)

/** "Ticket answered: No. S-318" -- the action's word, then the object. */
function actionText(entry: AuditEntry): string {
  const action = labelOrRaw(entry.action, isAction, (known) =>
    t(`console.settings.journal.actions.${known}`),
  )
  return `${action}: ${entry.object}`
}

const rows = computed(() =>
  (query.data.value?.items ?? []).map((entry) => ({
    id: entry.id,
    entry,
    when: `${formatDayMonth(entry.at, zone.value)}, ${formatTime(entry.at, zone.value)}`,
    text: actionText(entry),
  })),
)
</script>

<style scoped>
.journal {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.journal__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.journal__search {
  flex: 1 1 220px;
  max-width: 280px;
}

/* The kit's field keeps a form gap under it; in a filter row it has none. */
.journal__search :deep(.v-input) {
  margin-bottom: 0;
}

.journal__select {
  flex: 0 1 220px;
}

.journal__action {
  overflow-wrap: anywhere;
}
</style>
