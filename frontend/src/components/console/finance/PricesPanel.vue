<!--
  VELO Frontend -- PricesPanel (FE-356)

  The "prices and rates" tab of Finance (Figma "Finance / prices and rates /
  1440"): the default price of a paid practice (BE-344), the companies' session
  prices, the default master rate, and the periods and currency the reports are
  made in.
  Which sessions are billed (the billing rule) and the platform's share are not
  here: the session's outcome and the shares own them.

  A company's price is changed on its card; the row's pen leads there, and with
  it the "all companies" link, only where the instance has the schools module
  and the build has the card.

  A role that only views Finance (FE-371) reads the prices and their history:
  no form, no pen.

  Everything arrives ready from the data layer (api/financePrices.ts).
  Background refetch keeps the screen; a failed one is told once.
-->

<template>
  <div class="finance-prices" data-testid="finance-prices">
    <ConsoleLoading v-if="loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <div v-else-if="prices" class="finance-prices__grid">
      <div class="finance-prices__column">
        <ConsoleCard :title="t('console.finance.prices.private.title')" data-testid="prices-b2c">
          <PriceEditor
            :readonly="!canManage"
            :priced="prices.default_practice_price"
            :target="{ kind: 'default_practice_price' }"
            :amount-label="t('console.finance.prices.private.amount')"
          />
          <p class="finance-prices__note">{{ t('console.finance.prices.private.note') }}</p>
        </ConsoleCard>

        <ConsoleCard
          :title="t('console.finance.prices.companies.title')"
          data-testid="prices-companies"
        >
          <template v-if="hasSchools" #header-right>
            <ConsoleCardLink :to="{ name: 'console-schools', query: { tab: 'company' } }">
              {{ t('console.finance.prices.companies.all') }}
            </ConsoleCardLink>
          </template>
          <ConsoleTable
            class="finance-prices__table"
            :columns="columns"
            :rows="rows"
            :label="t('console.finance.prices.companies.title')"
          >
            <template #cell-open="{ row }">
              <RouterLink
                class="finance-prices__pen"
                :to="{ name: 'console-schools-detail', params: { id: row.id } }"
                :aria-label="t('console.finance.prices.companies.change', { name: row.company })"
              >
                <IconPen :size="18" aria-hidden="true" />
              </RouterLink>
            </template>
            <template #empty>{{ t('console.finance.prices.companies.empty') }}</template>
          </ConsoleTable>
        </ConsoleCard>

        <ConsoleCard :title="t('console.finance.prices.rates.title')" data-testid="prices-rates">
          <template #header-right>
            <ConsoleCardLink :to="{ name: 'console-masters' }">
              {{ t('console.finance.prices.rates.all') }}
            </ConsoleCardLink>
          </template>
          <PriceEditor
            :readonly="!canManage"
            :priced="prices.default_master_rate"
            :target="{ kind: 'default_master_rate' }"
            :amount-label="t('console.finance.prices.rates.default')"
          />
          <p class="finance-prices__note">{{ ratesNote }}</p>
        </ConsoleCard>
      </div>

      <div class="finance-prices__column">
        <ConsoleCard
          :title="t('console.finance.prices.periods.title')"
          data-testid="prices-periods"
        >
          <dl class="finance-prices__facts">
            <div v-for="fact in facts" :key="fact.key" class="finance-prices__fact">
              <dt>{{ fact.label }}</dt>
              <dd>{{ fact.value }}</dd>
            </div>
          </dl>
        </ConsoleCard>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleCardLink from '@/components/console/ConsoleCardLink.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import PriceEditor from '@/components/console/finance/PriceEditor.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH } from '@/components/console/people/peopleTable'
import { IconPen } from '@/components/icons'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { adminFigures, adminFinancePricesQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'

const toast = useToast()

// The company cards live in the schools module, and only some builds have them.
const router = useRouter()
const hasSchools = isOptionEnabled('schools') && router.hasRoute('console-schools-detail')

const { manages } = useConsoleAccess()
const canManage = computed(() => manages('finance'))
// The pen opens the card where the price is changed: it takes managing both.
const canOpenToChange = computed(() => hasSchools && canManage.value && manages('schools'))

const {
  data: prices,
  loading,
  error,
  retry,
} = adminFigures(useQuery(adminFinancePricesQuery), (e) =>
  toast.error(extractApiError(e, t('common.loadError'))),
)

function money(cents: number): string {
  return formatReportMoney(cents, prices.value?.currency ?? '')
}

const rows = computed(() =>
  (prices.value?.companies ?? []).map((company) => ({
    id: company.company_id,
    company: company.company_name,
    price: company.current
      ? money(company.current.amount_cents)
      : t('console.finance.unit.missing'),
    since: company.current ? formatDay(company.current.effective_from, 'UTC') : DASH,
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.prices.companies.${key}`)
  return [
    { key: 'company', label: label('company') },
    { key: 'price', label: label('price'), width: 110, align: 'end' },
    { key: 'since', label: label('since'), width: 96 },
    ...(canOpenToChange.value ? [{ key: 'open', label: '', width: 32 }] : []),
  ]
})

const ratesNote = computed(() => {
  const distribution = (prices.value?.rate_distribution ?? [])
    .map((entry) =>
      t(
        'console.finance.prices.rates.atRate',
        { n: entry.masters, rate: money(entry.rate_cents) },
        entry.masters,
      ),
    )
    .join(', ')
  const own = t('console.finance.prices.rates.own')
  const alone = prices.value?.masters_without_rate ?? 0
  return [
    own,
    distribution ? t('console.finance.prices.rates.now', { list: distribution }) : '',
    alone > 0 ? t('console.finance.prices.rates.without', { n: alone }) : '',
  ]
    .filter(Boolean)
    .join(' ')
})

const facts = computed(() => {
  const p = prices.value
  if (!p) return []
  const fact = (key: string, value: string) => ({
    key,
    label: t(`console.finance.prices.periods.${key}`),
    value,
  })
  return [
    fact('report', t('console.finance.prices.periods.month')),
    fact('invoices', t('console.finance.prices.periods.halves')),
    // The code as it is written, "UAH": the instance's is lowercase (BE-295).
    fact('currency', p.currency.toUpperCase()),
  ]
})
</script>

<style scoped>
.finance-prices__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--space-4);
}

.finance-prices__column {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.finance-prices__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.finance-prices__table :deep(.console-table__row) {
  gap: var(--space-3);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.finance-prices__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}

.finance-prices__pen {
  display: flex;
  padding: var(--space-1);
  color: var(--velo-primary);
}

.finance-prices__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.finance-prices__fact {
  display: flex;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  font-size: var(--velo-fs-14);
}

.finance-prices__fact + .finance-prices__fact {
  border-top: 1px solid var(--velo-border-light);
}

.finance-prices__fact dt {
  color: var(--velo-text-secondary);
}

.finance-prices__fact dd {
  margin: 0;
  color: var(--velo-text-primary);
  text-align: end;
}

@media (max-width: 1199px) {
  .finance-prices__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
