<!--
  VELO Frontend -- CompanyEmployees (FE-357)

  The employees of a company (BE-315), one page at a time: binding a person by
  a confirmed email, and excluding one after a confirmation. An excluded one
  comes back only by the same binding. With a session limit (BE-317) each
  member shows the sessions left in the current period, none left marked out
  (FE-387). The status filter, the search and the page live in the URL, and the
  server applies them.

  The admins' note about a person (BE-392, CompanyNoteModal) is one line of the
  table, cut when it is long and whole in its dialog; the search finds by it.
  It is personal data: it is shown here and sent to its own request, never put
  into a toast or a log.

  Background refetch keeps the table; a failed one is told once. Read-only (a
  role that only views the schools): the table and the notes to read. A write that finds the
  school open again (409 school_not_closed) asks for the card to be re-read.
-->

<template>
  <div class="company-employees" data-testid="company-employees">
    <form v-if="!readonly" class="company-employees__bind" novalidate @submit.prevent="bind">
      <!-- A wrapper: the kit field passes a class on to its input. -->
      <div class="company-employees__email">
        <VInput
          ref="emailField"
          v-model="email"
          type="email"
          kind="email"
          hide-label
          autocomplete="off"
          :maxlength="EMAIL_MAX_CHARS"
          :label="t('console.companies.employees.email')"
          :placeholder="t('console.companies.employees.email')"
          :error="emailError || emailFormatError"
          :disabled="binding"
          @blur="onEmailBlur"
        />
      </div>
      <VButton
        type="submit"
        variant="primary"
        :loading="binding"
        :disabled="binding || !email.trim()"
      >
        {{ t('console.companies.employees.bind') }}
      </VButton>
    </form>

    <div class="company-employees__filters">
      <VSegment
        :model-value="status || 'all'"
        :options="statusOptions"
        compact
        @update:model-value="setStatus"
      />
      <div class="company-employees__search">
        <VInput
          v-model="search"
          kind="search"
          hide-label
          :label="t('console.companies.employees.search')"
          :placeholder="t('console.companies.employees.search')"
          :maxlength="SEARCH_MAX_LENGTH"
        />
      </div>
    </div>

    <p v-if="usage" class="company-employees__limit" data-testid="company-employees-limit">
      {{ limitLine }}
    </p>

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
          <PersonCell :name="row.person.display_name || DASH" :sub="contacts(row.person)" />
        </template>
        <template #cell-note="{ row }">
          <div class="company-employees__stack company-employees__note-cell">
            <button
              v-if="row.person.note"
              type="button"
              class="company-employees__note"
              @click="openNote(row.person)"
            >
              {{ row.person.note }}
            </button>
            <span v-else>{{ DASH }}</span>
            <!-- Not a kit button: the glow of one lies over the line above it (gold). -->
            <button
              v-if="!readonly"
              type="button"
              class="company-employees__note-edit"
              :aria-label="
                t('console.companies.employees.note.editName', { name: row.person.display_name })
              "
              @click="openNote(row.person)"
            >
              {{ t('console.companies.employees.note.edit') }}
            </button>
          </div>
        </template>
        <template #cell-joined="{ row }">{{ formatDay(row.person.joined_at) }}</template>
        <template #cell-status="{ row }">
          <div class="company-employees__stack">
            <ConsoleBadge :tone="row.person.status === 'member' ? 'success' : 'muted'">
              {{ t(`console.companies.employees.status.${row.person.status}`) }}
            </ConsoleBadge>
            <span v-if="row.person.excluded_at" class="company-employees__sub">
              {{ formatDay(row.person.excluded_at) }}
            </span>
          </div>
        </template>
        <template #cell-left="{ row }">
          <div class="company-employees__stack company-employees__stack--end">
            <ConsoleBadge v-if="useOf(row.person)?.remaining === 0" tone="warning">
              0
            </ConsoleBadge>
            <span v-else>{{ useOf(row.person)?.remaining ?? DASH }}</span>
            <span v-if="useOf(row.person)" class="company-employees__sub">
              {{ t('console.companies.employees.used', { count: useOf(row.person)?.used ?? 0 }) }}
            </span>
          </div>
        </template>
        <template #cell-action="{ row }">
          <VButton
            v-if="row.person.status === 'member'"
            variant="ghost"
            size="sm"
            :aria-label="
              t('console.companies.employees.excludeName', { name: row.person.display_name })
            "
            @click="target = row.person"
          >
            {{ t('console.companies.employees.exclude') }}
          </VButton>
        </template>
        <template #empty>{{
          status || asked ? t('console.companies.empty') : t('console.companies.employees.empty')
        }}</template>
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
      :message="excludeMessage"
      :confirm-label="t('console.companies.employees.exclude')"
      :loading="excluding"
      danger
      @confirm="exclude"
      @cancel="target = null"
    />
    <CompanyNoteModal
      v-if="noted"
      :open="noteOpen"
      :person="noted"
      :readonly="readonly"
      :saving="savingNote"
      @save="saveNote"
      @close="noteOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog, VInput, VSegment } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsolePager from '@/components/console/ConsolePager.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import CompanyNoteModal from '@/components/console/companies/CompanyNoteModal.vue'
import { sessionLimitLine, telegramHandle } from '@/components/console/companies/companyText'
import { formatDay } from '@/components/console/finance/financeFormat'
import PeopleListCard from '@/components/console/people/PeopleListCard.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { DASH } from '@/components/console/people/peopleTable'
import {
  bindCompanyEmployee,
  excludeCompanyEmployee,
  SEARCH_MAX_LENGTH,
  setCompanyEmployeeNote,
  type CompanyEmployee,
  type SessionLimitEmployee,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import type { PaginatedAdminCompanyEmployees } from '@/api/types'
import {
  CONSOLE_PAGE_SIZE,
  consoleCompanyEmployeesQuery,
  consoleCompanyUsageQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { adminKeys } from '@/composables/queries/adminKeys'
import { screenQueryState } from '@/composables/queries/screenState'
import { lastPageOf } from '@/composables/console/useRouteListState'
import { useClampedPage } from '@/composables/console/useUrlPage'
import { extractApiError } from '@/composables/useApiError'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { useToast } from '@/composables/useToast'
import { consoleHasPayments } from '@/utils/console/options'
import { EMAIL_MAX_CHARS } from '@/utils/inputRules'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Show the people without binding or excluding any. */
  readonly?: boolean
}>()

const emit = defineEmits<{
  /** The API says the school is no company any more. */
  'not-company': []
}>()

const STATUSES = ['member', 'excluded'] as const
/** Refusals of a binding that are about the address typed. */
const EMAIL_REFUSALS = [
  'address_invalid',
  'email_not_registered',
  'own_school',
  'already_master',
  'blocked_as_master',
]

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { page, setPage, clampTo } = useClampedPage()

/** A change of a filter starts the list from its first page. */
function setFilter(patch: { status?: string | undefined; search?: string | undefined }): void {
  void router.replace({ query: { ...route.query, ...patch, page: undefined } })
}

const status = computed(() => STATUSES.find((s) => s === route.query.status) ?? '')
function setStatus(value: string): void {
  setFilter({ status: value === 'all' ? undefined : value })
}
const statusOptions = computed(() =>
  ['all', ...STATUSES].map((value) => ({
    value,
    label: t(`console.companies.employees.filter.${value}`),
  })),
)

/** What the URL asks to search for; the field is its draft. */
const asked = computed(() => (typeof route.query.search === 'string' ? route.query.search : ''))
const search = ref(asked.value)
useDebouncedSearch(search, (value) => {
  const next = value.trim()
  if (next !== asked.value) setFilter({ search: next || undefined })
})
// The back button changes the URL under the field.
watch(asked, (value) => {
  if (value !== search.value.trim()) search.value = value
})

const query = useQuery(() =>
  consoleCompanyEmployeesQuery({
    id: props.companyId,
    search: asked.value,
    status: status.value,
    page: page.value,
  }),
)
const { loading, failed } = screenQueryState(query)
onFailedRequest(query, (e) =>
  toast.error(extractApiError(e, t('console.companies.employees.loadFailed'))),
)
// The last person of the last page gone from the filter: step back to a page that exists.
clampTo(() => lastPageOf(query.data.value?.total, CONSOLE_PAGE_SIZE))

const usageQuery = useQuery(() => consoleCompanyUsageQuery(props.companyId))
const usage = computed(() => usageQuery.data.value ?? null)
onFailedRequest(usageQuery, (e) => toast.error(extractApiError(e, t('common.loadError'))))
const limited = computed(() => usage.value !== null && usage.value.session_limit !== null)
const usedBy = computed(() => new Map((usage.value?.employees ?? []).map((e) => [e.user_id, e])))
/** A member's use of the limit; none for an excluded one. */
function useOf(person: CompanyEmployee): SessionLimitEmployee | undefined {
  return person.status === 'member' ? usedBy.value.get(person.user_id) : undefined
}
const limitLine = computed(() => (usage.value ? sessionLimitLine(usage.value) : ''))

const rows = computed(() =>
  (query.data.value?.items ?? []).map((person) => ({ id: person.user_id, person })),
)
const total = computed(() => query.data.value?.total ?? 0)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.companies.employees.name'), grow: 1.4 },
  { key: 'note', label: t('console.companies.employees.note.label') },
  { key: 'joined', label: t('console.companies.employees.joined'), width: 120, secondary: true },
  { key: 'status', label: t('console.companies.employees.statusColumn'), width: 140 },
  ...(limited.value
    ? [
        {
          key: 'left',
          label: t('console.companies.employees.left'),
          width: 120,
          align: 'end' as const,
        },
      ]
    : []),
  ...(props.readonly ? [] : [{ key: 'action', label: '', width: 120, align: 'end' as const }]),
])

function contacts(person: CompanyEmployee): string[] {
  return [person.email ?? '', telegramHandle(person.telegram_username)].filter(Boolean)
}

const email = ref('')
const emailError = ref('')
watch(email, () => (emailError.value = ''))
const emailField = ref<{ focus: () => void } | null>(null)
const {
  formatError: emailFormatError,
  checkFormat: checkEmail,
  onAddressBlur: onEmailBlur,
} = useEmailCheck(email, emailField)
const target = ref<CompanyEmployee | null>(null)
// Without payments nobody pays for a booking, so nothing is promised back.
const payments = consoleHasPayments()
const excludeMessage = computed(() => {
  const named = { name: target.value?.display_name ?? '' }
  return payments
    ? t('console.companies.employees.excludeConfirm', named)
    : t('console.companies.employees.excludeConfirmNoPayments', named)
})

const bindMutation = useAdminMutation('changeEmployees', (address: string) =>
  bindCompanyEmployee(props.companyId, address),
)
const binding = computed(() => bindMutation.asyncStatus.value === 'loading')
const excludeMutation = useAdminMutation('changeEmployees', (userId: string) =>
  excludeCompanyEmployee(props.companyId, userId),
)
const excluding = computed(() => excludeMutation.asyncStatus.value === 'loading')

/** The words for a refusal of this screen; the catalog's speak to the person, not the admin. */
function refusal(code: string): string {
  return t(`console.companies.employees.refusal.${code}`)
}

async function bind(): Promise<void> {
  const address = email.value.trim()
  if (binding.value || !address) return
  emailError.value = ''
  if (!checkEmail()) return
  try {
    const { outcome } = await bindMutation.mutateAsync(address)
    email.value = ''
    const words = t(`console.companies.employees.outcome.${outcome}`)
    if (outcome === 'already_member') toast.info(words)
    else toast.success(words)
  } catch (e) {
    if (e instanceof ApiResponseError && EMAIL_REFUSALS.includes(e.code)) {
      emailError.value = refusal(e.code)
    } else if (e instanceof ApiResponseError && e.code === 'school_not_closed') {
      toast.error(refusal(e.code))
      emit('not-company')
    } else {
      toast.error(extractApiError(e, t('console.companies.employees.bindFailed')))
    }
  }
}

async function exclude(): Promise<void> {
  if (excluding.value || !target.value) return
  try {
    await excludeMutation.mutateAsync(target.value.user_id)
    target.value = null
    toast.success(t('console.companies.employees.excludedToast'))
  } catch (e) {
    const code = e instanceof ApiResponseError ? e.code : ''
    if (['employee_not_found', 'cannot_block_curator', 'school_not_closed'].includes(code)) {
      target.value = null
      toast.error(refusal(code))
      // Somebody else changed the company under the table.
      if (code === 'school_not_closed') emit('not-company')
      else void query.refetch()
      return
    }
    toast.error(extractApiError(e, t('console.companies.employees.excludeFailed')))
  }
}

// The person stays while the dialog closes, so its words do not blink.
const noted = ref<CompanyEmployee | null>(null)
const noteOpen = ref(false)
function openNote(person: CompanyEmployee): void {
  noted.value = person
  noteOpen.value = true
}

const queryCache = useQueryCache()
const noteMutation = useAdminMutation(
  'setEmployeeNote',
  ({ userId, note }: { userId: string; note: string | null }) =>
    setCompanyEmployeeNote(props.companyId, userId, note),
  {
    write: (saved) =>
      queryCache.setQueryData(
        adminKeys.companyEmployees(props.companyId, asked.value, status.value, page.value),
        (held: PaginatedAdminCompanyEmployees | undefined) =>
          held && {
            ...held,
            items: held.items.map((p) => (p.user_id === saved.user_id ? saved : p)),
          },
      ),
    waitForRefetch: false,
  },
)
const savingNote = computed(() => noteMutation.asyncStatus.value === 'loading')

async function saveNote(note: string | null): Promise<void> {
  if (savingNote.value || !noted.value) return
  try {
    await noteMutation.mutateAsync({ userId: noted.value.user_id, note })
    noteOpen.value = false
    toast.success(
      note === null
        ? t('console.companies.employees.note.erased')
        : t('console.companies.employees.note.saved'),
    )
  } catch (e) {
    const code = e instanceof ApiResponseError ? e.code : ''
    if (code === 'employee_not_found' || code === 'school_not_closed') {
      noteOpen.value = false
      toast.error(refusal(code))
      if (code === 'school_not_closed') emit('not-company')
      else void query.refetch()
      return
    }
    toast.error(extractApiError(e, t('console.companies.employees.note.failed')))
  }
}
</script>

<style scoped>
.company-employees {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.company-employees__bind {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-3);
}

.company-employees__email {
  width: 360px;
  max-width: 100%;
}

.company-employees__bind :deep(.v-input),
.company-employees__search :deep(.v-input) {
  margin-bottom: 0;
}

.company-employees__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.company-employees__search {
  width: 260px;
  margin-left: auto;
}

.company-employees__limit {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
}

.company-employees__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}

.company-employees__stack--end {
  align-items: flex-end;
}

.company-employees__note-cell {
  gap: 0;
  width: 100%;
}

/* One line of the note; the whole of it is in the dialog the line opens. */
.company-employees__note {
  overflow: hidden;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.company-employees__note-edit {
  padding: var(--space-1) 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
  text-align: left;
  text-decoration: underline;
  cursor: pointer;
}

.company-employees__note:focus-visible,
.company-employees__note-edit:focus-visible {
  outline: 2px solid var(--velo-primary);
}

.company-employees__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.company-employees__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}
</style>
