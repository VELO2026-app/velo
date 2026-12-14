<!--
  VELO Frontend -- ConsoleCompanyDetailView (FE-357)

  The card of a school or company (console-schools-detail, /admin/schools/:id;
  Figma "People / company card / 1440"):

    overview  -- the facts, with the change of type; for a company also the
                 sessions it pays per employee (CompanyLimitCard) and, only for
                 an admin who may see money (a role that has Finance), the
                 session price and the invoices next to them (CompanyMoney);
    employees -- a company only (CompanyEmployees).

  A company is a closed school (BE-247). Everything on the card is the API's
  but the requisites: they have no endpoint, so only a demo build shows them,
  on invented data, and the page says so (utils/console/companyCapabilities.ts).

  A role that only views the schools (FE-371) reads the card: no editing, no
  change of type, no limit to set, no adding or excluding of employees.

  "Back" returns to the list it was opened from, or to the schools list when
  the card was opened by a link.
-->

<template>
  <ConsolePage
    :title="school ? school.name : t('console.modules.schools')"
    :crumbs="crumbs"
    testid="console-company-detail"
  >
    <template #title-extra>
      <ConsoleBadge v-if="caps.requisites && isCompany" tone="warning">{{
        t('console.finance.demo.badge')
      }}</ConsoleBadge>
      <ConsoleBadge v-if="!canManage" data-testid="view-only">{{
        t('console.viewOnly')
      }}</ConsoleBadge>
      <template v-if="school">
        <ConsoleBadge :tone="isCompany ? 'info' : 'muted'">
          {{ t(`console.companies.kind.${school.kind}`) }}
        </ConsoleBadge>
        <ConsoleBadge :tone="school.is_active ? 'success' : 'muted'">
          {{
            school.is_active
              ? t('adminScreens.adminSchools.active')
              : t('adminScreens.adminSchools.frozen')
          }}
        </ConsoleBadge>
      </template>
    </template>
    <template #actions>
      <VButton variant="ghost" @click="back">{{ t('console.companies.card.back') }}</VButton>
    </template>
    <template v-if="school && isCompany" #tabs>
      <VSegment v-model="tabModel" :options="tabOptions" compact />
    </template>

    <ConsoleLoading v-if="loading" />

    <!-- A failed load is told with a retry; a missing company is a dead end of its own. -->
    <VEmptyState
      v-else-if="notFound"
      icon="notfound"
      :title="t('console.companies.card.notFound')"
      :description="t('console.companies.card.notFoundHint')"
    />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('common.loadError')"
      :description="errorText"
    >
      <VButton size="sm" variant="outline" @click="query.refetch()">{{
        t('common.retry')
      }}</VButton>
    </VEmptyState>

    <CompanyEmployees
      v-else-if="school && isCompany && tab === 'employees'"
      :company-id="school.id"
      :readonly="!canManage"
      @not-company="query.refetch()"
    />

    <div v-else-if="school" class="company-card" :class="{ 'company-card--money': showMoney }">
      <div class="company-card__main">
        <ConsoleCard
          :title="t('console.companies.card.requisites')"
          data-testid="company-requisites"
        >
          <template #header-right>
            <!-- The curator's card holds the one lever on a school: the verification. -->
            <ConsoleCardLink
              :to="{ name: 'console-masters-detail', params: { id: school.curator.user_id } }"
            >
              {{ t('console.companies.card.curatorCard') }}
            </ConsoleCardLink>
            <VButton
              v-if="isCompany && canManage && caps.requisites"
              variant="ghost"
              size="sm"
              @click="editing = true"
            >
              {{ t('console.companies.card.edit') }}
            </VButton>
          </template>
          <dl class="company-card__facts">
            <div v-for="fact in facts" :key="fact.key" class="company-card__fact">
              <dt>{{ fact.label }}</dt>
              <dd>{{ fact.value }}</dd>
            </div>
          </dl>
          <VButton
            v-if="canManage"
            class="company-card__retype"
            variant="outline"
            size="sm"
            data-testid="company-retype"
            @click="retyping = true"
          >
            {{ t(`console.companies.card.to.${nextKind}`) }}
          </VButton>
        </ConsoleCard>
        <CompanyLimitCard
          v-if="isCompany"
          :key="school.id"
          :company-id="school.id"
          :readonly="!canManage"
          @not-company="query.refetch()"
        />
      </div>
      <CompanyMoney v-if="showMoney" :key="school.id" :company-id="school.id" />
    </div>

    <CompanyModal
      v-if="school && caps.requisites"
      :open="editing"
      :company="school"
      @close="editing = false"
      @saved="editing = false"
    />
    <VConfirmDialog
      :open="retyping"
      :message="retypeMessage"
      :confirm-label="t(`console.companies.card.to.${nextKind}`)"
      :loading="saving"
      @confirm="retype"
      @cancel="retyping = false"
    />
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VConfirmDialog, VEmptyState, VSegment } from '@/components/ui'
import CompanyEmployees from '@/components/console/companies/CompanyEmployees.vue'
import CompanyLimitCard from '@/components/console/companies/CompanyLimitCard.vue'
import CompanyModal from '@/components/console/companies/CompanyModal.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleCardLink from '@/components/console/ConsoleCardLink.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import CompanyMoney from '@/components/console/finance/CompanyMoney.vue'
import { telegramHandle } from '@/components/console/companies/companyText'
import { countedLabel, formatDay } from '@/components/console/finance/financeFormat'
import { DASH } from '@/components/console/people/peopleTable'
import {
  updateConsoleSchool,
  type ConsoleSchoolDetail,
  type SchoolKind,
} from '@/api/adminCompanies'
import { ApiResponseError } from '@/api/client'
import { consoleSchoolQuery, onFailedRequest, useAdminMutation } from '@/composables/queries/admin'
import { adminKeys } from '@/composables/queries/adminKeys'
import { screenQueryState } from '@/composables/queries/screenState'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlTab } from '@/composables/console/useUrlTab'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { host } from '@/platform/host'
import { routeParam } from '@/router/routeParam'
import { companyCapabilities } from '@/utils/console/companyCapabilities'
import { CONSOLE_BASE } from '@/utils/console/modules'

const route = useRoute()
const router = useRouter()
const toast = useToast()

const caps = companyCapabilities()
const schoolId = routeParam(route, 'id')
const query = useQuery(() => consoleSchoolQuery(schoolId))
const { loading, failed } = screenQueryState(query)
const school = computed(() => query.data.value ?? null)

// An id that is no id is refused as a 422: there is no such school either way.
const notFound = computed(
  () =>
    failed.value &&
    query.error.value instanceof ApiResponseError &&
    [404, 422].includes(query.error.value.status),
)
const errorText = computed(() => extractApiError(query.error.value, t('common.loadError')))
// A refresh failing on top of a card already shown stays a toast.
onFailedRequest(query, (e) => {
  if (school.value !== null) toast.error(extractApiError(e, t('common.loadError')))
})

const isCompany = computed(() => school.value?.kind === 'company')
const { maySeeMoney, manages } = useConsoleAccess()
// A role that only views the schools reads the card and changes nothing.
const canManage = computed(() => manages('schools'))
const showMoney = computed(() => isCompany.value && maySeeMoney())
const crumbs = computed(() => `${t('console.groups.people')} · ${t('console.modules.schools')}`)

const { tab, tabModel } = useUrlTab(['overview', 'employees'])
const tabOptions = computed(() => [
  { value: 'overview', label: t('console.companies.card.overview') },
  {
    value: 'employees',
    label: countedLabel(t('console.companies.card.employees'), school.value?.students_count ?? 0),
  },
])

const facts = computed(() => {
  const s = school.value
  if (!s) return []
  const fact = (key: string, value: string) => ({
    key,
    label: t(`console.companies.card.${key}`),
    value,
  })
  const common = [
    fact('type', t(`console.companies.kind.${s.kind}`)),
    fact('curator', s.curator.display_name || DASH),
    fact('telegram', telegramHandle(s.curator.telegram_username) || DASH),
  ]
  const masters = fact('masters', String(s.masters_count))
  if (s.kind === 'school') {
    return [...common, masters, fact('students', String(s.students_count))]
  }
  const contract = [s.contract_number, s.contract_date ? formatDay(s.contract_date, 'UTC') : null]
    .filter(Boolean)
    .join(' · ')
  return [
    ...common,
    ...(caps.requisites
      ? [fact('contact', s.contact_email || DASH), fact('contract', contract || DASH)]
      : []),
    fact('employees', String(s.students_count)),
    masters,
  ]
})

// -- Editing the requisites --
const editing = ref(false)

// -- The change of type --
const retyping = ref(false)
const nextKind = computed<SchoolKind>(() => (isCompany.value ? 'school' : 'company'))
const retypeMessage = computed(() => {
  const question = t(`console.companies.card.retype.${nextKind.value}`, {
    name: school.value?.name ?? '',
  })
  // Opening the school again drops the company's session limit (BE-317).
  return isCompany.value ? `${question} ${t('console.companies.card.retypeDropsLimit')}` : question
})
const queryCache = useQueryCache()
// The answer is written at once: the badge flips even when the re-read fails.
const mutation = useAdminMutation(
  'changeCompany',
  (kind: SchoolKind) => updateConsoleSchool(schoolId, { kind }),
  { write: (saved) => queryCache.setQueryData(adminKeys.consoleSchool(schoolId), saved) },
)
const saving = computed(() => mutation.asyncStatus.value === 'loading')

async function retype(): Promise<void> {
  if (saving.value) return
  try {
    const saved: ConsoleSchoolDetail = await mutation.mutateAsync(nextKind.value)
    retyping.value = false
    // The students keep the bookings they hold outside a school made a company.
    const outside = saved.bookings_outside ?? 0
    toast.success(
      outside > 0
        ? t('console.companies.card.retypedOutside', { count: outside })
        : t('console.companies.card.retyped'),
    )
  } catch (e) {
    toast.error(extractApiError(e, t('console.companies.card.retypeFailed')))
  }
}

/** Back to the screen the card was opened from, or the schools list for a direct link. */
function back(): void {
  const previous = (host.history.state as { back?: string | null } | null)?.back
  if (previous && previous.startsWith(`${CONSOLE_BASE}/`)) router.back()
  else void router.push({ name: 'console-schools' })
}
</script>

<style scoped>
.company-card {
  display: grid;
  grid-template-columns: minmax(0, 640px);
  align-items: start;
  gap: var(--space-4);
}

.company-card--money {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.65fr);
}

.company-card__main {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.company-card__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.company-card__fact {
  display: flex;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  font-size: var(--velo-fs-14);
}

.company-card__fact + .company-card__fact {
  border-top: 1px solid var(--velo-border-light);
}

.company-card__fact dt {
  color: var(--velo-text-secondary);
}

.company-card__fact dd {
  min-width: 0;
  margin: 0;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
  text-align: end;
}

.company-card__retype {
  align-self: flex-start;
}

/* Below 1200 px the menu is folded to icons: one column. */
@media (max-width: 1199px) {
  .company-card,
  .company-card--money {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
