<!--
  VELO Frontend -- MasterFigureTiles (FE-369)

  The figures on top of a master's card: sessions of the month, and for an
  admin who may see money, what the month accrued and what was ever paid out.
  The money is asked for only then.

  DATA IS INVENTED until the API exists (api/adminMasterExtras.ts), and the row
  says so. Background refetch keeps the figures; a failed one is told once.
-->

<template>
  <div class="master-figures" data-testid="master-figures">
    <ConsoleBadge class="master-figures__badge" tone="warning">{{
      t('console.finance.demo.badge')
    }}</ConsoleBadge>
    <ConsoleLoading v-if="loading" />
    <VEmptyState v-else-if="error" icon="warning" :title="t('common.loadFailed')">
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <FinanceTiles v-else :tiles="tiles" testid="master-figure" />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import { formatDayMonth } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH, countText, monthName } from '@/components/console/people/peopleTable'
import type { AdminMasterDetail } from '@/api/admin'
import type { MasterSessionCount } from '@/api/adminMasterExtras'
import {
  adminFigures,
  adminMasterMoneyQuery,
  adminMasterSessionsQuery,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The master. */
  master: AdminMasterDetail
  /** Whether this admin may see the master's money. */
  money: boolean
}>()

const toast = useToast()
const tell = (e: unknown) => toast.error(extractApiError(e, t('common.loadError')))

const who = computed(() => ({ id: props.master.id, master_status: props.master.master_status }))
const sessions = adminFigures(
  useQuery(() => adminMasterSessionsQuery([who.value])),
  tell,
)
const paid = adminFigures(
  useQuery(() => adminMasterMoneyQuery({ master: who.value, enabled: props.money })),
  tell,
)

const loading = computed(() => sessions.loading.value)
const error = computed(() => sessions.error.value ?? (props.money ? paid.error.value : null))

function retry(): void {
  sessions.retry()
  if (props.money) paid.retry()
}

/** The change against the month before, in words; empty with nothing to compare. */
function changeText(count: MasterSessionCount | undefined): string {
  if (!count || count.current === null || count.previous === null) return ''
  const n = count.current - count.previous
  if (n === 0) return t('console.masters.figures.same')
  if (n > 0) return t('console.masters.figures.more', { n })
  return t('console.masters.figures.fewer', { n: -n })
}

const tiles = computed<FinanceTile[]>(() => {
  const answer = sessions.data.value
  if (!answer) return []
  const count = answer.items[props.master.id]
  const month = monthName(answer.month)
  const first = {
    id: 'sessions',
    label: t('console.masters.figures.sessions', { month }),
    value: countText(count?.current),
    note: changeText(count),
  }
  const money = props.money ? paid.data.value : null
  if (!money) return [first]
  const sum = (cents: number): string => formatReportMoney(cents, money.currency)
  const now = money.months.find((m) => m.month === answer.month)
  const last = money.payouts[0]
  return [
    first,
    {
      id: 'accrued',
      label: t('console.masters.figures.accrued', { month }),
      value: now ? sum(now.accrued_cents) : DASH,
      note: now && now.rate_cents !== null ? `${now.sessions} × ${sum(now.rate_cents)}` : '',
    },
    {
      id: 'paid',
      label: t('console.masters.figures.paid'),
      value: sum(money.paid_total_cents),
      note: last
        ? t('console.masters.figures.lastPayout', { date: formatDayMonth(last.paid_on, 'UTC') })
        : '',
    },
  ]
})
</script>

<style scoped>
.master-figures {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.master-figures__badge {
  align-self: flex-start;
}
</style>
