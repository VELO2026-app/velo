<!--
  VELO Frontend -- CompanyMoney (FE-357)

  The money side of a company's card: the price of one session with its history
  (PriceEditor, the real API), and, in a build that has them, the invoices by
  half-months (CompanyInvoicesCard). Shown only to an admin who may see money;
  the owner keys it by the company. The price is changed by a role that manages
  both Finance and the schools; another reads it.

  Each card loads on its own. A background refetch keeps what is shown; a
  failed one is told once.
-->

<template>
  <div class="company-money" data-testid="company-money">
    <ConsoleCard :title="t('console.companies.card.price')" data-testid="company-price">
      <ConsoleLoading v-if="priceLoading" />
      <VEmptyState
        v-else-if="priceError"
        icon="warning"
        :title="t('common.loadFailed')"
        :description="priceError"
      >
        <VButton size="sm" variant="outline" @click="retryPrice">{{ t('common.retry') }}</VButton>
      </VEmptyState>
      <template v-else-if="price">
        <PriceEditor
          :readonly="!canSetPrice"
          :priced="price"
          :target="{ kind: 'company', id: companyId }"
          :amount-label="t('console.companies.card.priceAmount')"
        />
        <p class="company-money__note">{{ t('console.finance.prices.fromDate') }}</p>
      </template>
    </ConsoleCard>

    <CompanyInvoicesCard v-if="invoices" :company-id="companyId" />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import CompanyInvoicesCard from '@/components/console/finance/CompanyInvoicesCard.vue'
import PriceEditor from '@/components/console/finance/PriceEditor.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { adminCompanyPriceQuery, adminFigures } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Whether this build has the invoices of a company to show. */
  invoices: boolean
}>()

const toast = useToast()
const { manages } = useConsoleAccess()
// The price is money on a company's card, like the rate on a master's.
const canSetPrice = computed(() => manages('finance') && manages('schools'))
const tell = (e: unknown): void => {
  toast.error(extractApiError(e, t('common.loadError')))
}

const {
  data: price,
  loading: priceLoading,
  error: priceError,
  retry: retryPrice,
} = adminFigures(
  useQuery(() => adminCompanyPriceQuery(props.companyId)),
  tell,
)
</script>

<style scoped>
.company-money {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.company-money__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
