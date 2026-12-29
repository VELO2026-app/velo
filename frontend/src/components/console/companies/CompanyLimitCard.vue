<!--
  VELO Frontend -- CompanyLimitCard (FE-357)

  The sessions a company pays per employee and calendar period (BE-317), on its
  card: what holds now, and the form that sets, changes or removes it. An empty
  number is "no limit", 0 is "company events alone". A change reaches the
  bookings made from now on.

  The fields follow the server until they are typed in, so a background refetch
  never takes a typed value back. A failed one keeps the card and is told once.
  Read-only (a role that only views the schools): the limit alone. A save that
  finds the school open again (409 school_not_closed) asks for the card to be
  re-read.
-->

<template>
  <ConsoleCard
    class="company-limit"
    :title="t('console.companies.limit.title')"
    data-testid="company-limit"
  >
    <ConsoleLoading v-if="loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="extractApiError(query.error.value, t('common.loadError'))"
    >
      <VButton size="sm" variant="outline" @click="query.refetch()">{{
        t('common.retry')
      }}</VButton>
    </VEmptyState>
    <template v-else-if="limit">
      <p class="company-limit__current" data-testid="company-limit-current">
        {{ current }}
      </p>
      <form v-if="!readonly" class="company-limit__form" novalidate @submit.prevent="save">
        <VInput
          :model-value="count"
          inputmode="numeric"
          autocomplete="off"
          :label="t('console.companies.limit.count')"
          :placeholder="t('console.companies.limit.countNone')"
          :error="countError"
          :disabled="saving"
          @update:model-value="onCount"
        />
        <VSelect
          v-model="period"
          :label="t('console.companies.limit.period')"
          :options="periodOptions"
          :disabled="saving || count.trim() === ''"
        />
        <VButton
          class="company-limit__save"
          type="submit"
          variant="primary"
          size="sm"
          :loading="saving"
          :disabled="saving || !changed"
        >
          {{ removing ? t('console.companies.limit.remove') : t('console.companies.limit.save') }}
        </VButton>
      </form>
      <p class="company-limit__note">{{ t('console.companies.limit.note') }}</p>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VEmptyState, VInput, VSelect } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { sessionLimitLine } from '@/components/console/companies/companyText'
import {
  SESSION_LIMIT_MAX,
  setCompanySessionLimit,
  type SetSchoolSessionLimitRequest,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import type { SessionLimitPeriod, SessionLimitUsageResponse } from '@/api/types'
import {
  consoleCompanyLimitQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { adminKeys } from '@/composables/queries/adminKeys'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { countDraft } from '@/utils/inputRules'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Show the limit without the form. */
  readonly?: boolean
}>()

const emit = defineEmits<{
  /** The API says the school is no company any more. */
  'not-company': []
}>()

const PERIODS = ['month', 'half_year', 'year'] as const satisfies readonly SessionLimitPeriod[]

const toast = useToast()
const query = useQuery(() => consoleCompanyLimitQuery(props.companyId))
const { loading, failed } = screenQueryState(query)
const limit = computed(() => query.data.value ?? null)
onFailedRequest(query, (e) => {
  if (limit.value !== null) toast.error(extractApiError(e, t('common.loadError')))
})

const current = computed(() => (limit.value ? sessionLimitLine(limit.value) : ''))

// What was typed or picked; null -- the field shows the server's value.
const typedCount = ref<string | null>(null)
const pickedPeriod = ref<SessionLimitPeriod | null>(null)
const countError = ref('')

const serverCount = computed(() => limit.value?.session_limit?.toString() ?? '')
const count = computed<string>({
  get: () => typedCount.value ?? serverCount.value,
  set: (value) => {
    typedCount.value = value
    countError.value = ''
  },
})
/** Digits only; a refused key does not stop the field following the server. */
function onCount(typed: string): void {
  const next = countDraft(typed, count.value)
  if (next !== count.value) count.value = next
}

const period = computed<string>({
  get: () => pickedPeriod.value ?? limit.value?.period ?? 'month',
  set: (value) => (pickedPeriod.value = value as SessionLimitPeriod),
})
const periodOptions = computed(() =>
  PERIODS.map((value) => ({ value, label: t(`console.companies.limit.periods.${value}`) })),
)

/** Saving an empty number takes the limit off. */
const removing = computed(() => count.value.trim() === '' && serverCount.value !== '')
const changed = computed(() => {
  const typed = count.value.trim()
  if (typed !== serverCount.value) return true
  return typed !== '' && period.value !== limit.value?.period
})

const queryCache = useQueryCache()
// The answer is written at once: the card holds it even when the re-read fails.
const mutation = useAdminMutation(
  'setCompanyLimit',
  (body: SetSchoolSessionLimitRequest) => setCompanySessionLimit(props.companyId, body),
  {
    write: (saved) =>
      queryCache.setQueryData(
        adminKeys.companyLimit(saved.school_id),
        (old: SessionLimitUsageResponse | undefined) =>
          old && {
            ...old,
            session_limit: saved.session_limit,
            period: saved.period,
            // The bounds are the old period's until the re-read brings the new ones.
            ...(saved.period === old.period ? {} : { period_start: null, period_end: null }),
          },
      ),
  },
)
const saving = computed(() => mutation.asyncStatus.value === 'loading')

function reset(): void {
  typedCount.value = null
  pickedPeriod.value = null
  countError.value = ''
}
watch(() => props.companyId, reset)

/** The limit the form asks for; null -- the number is not one the API takes. */
function asked(): SetSchoolSessionLimitRequest | null {
  const typed = count.value.trim()
  if (typed === '') return { session_limit: null, period: null }
  if (!/^\d+$/.test(typed) || Number(typed) > SESSION_LIMIT_MAX) return null
  return { session_limit: Number(typed), period: period.value as SessionLimitPeriod }
}

async function save(): Promise<void> {
  if (saving.value || !changed.value) return
  const body = asked()
  if (!body) {
    countError.value = t('console.companies.limit.badCount', { max: SESSION_LIMIT_MAX })
    return
  }
  try {
    await mutation.mutateAsync(body)
    reset()
    toast.success(t('console.companies.limit.saved'))
  } catch (e) {
    if (e instanceof ApiResponseError && e.code === 'school_not_closed') {
      toast.error(t('console.companies.employees.refusal.school_not_closed'))
      emit('not-company')
      return
    }
    toast.error(extractApiError(e, t('console.companies.limit.failed')))
  }
}
</script>

<style scoped>
.company-limit__current {
  margin: 0;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
}

.company-limit__form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: start;
  gap: 0 var(--space-4);
}

.company-limit__save {
  justify-self: start;
}

/* The select takes the look ConsoleCard gives an input: a small label and a
   light border. */
.company-limit :deep(.v-select__label) {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.company-limit :deep(.v-select__field:not(:focus)) {
  border-color: var(--velo-border-light);
  font-size: var(--velo-fs-16);
}

.company-limit__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
