<!--
  VELO Frontend -- MasterMonthTiles (FE-369)

  The figures of this month on top of a master's card in a normal build: the
  paid sessions against the month before, how many of them were held, and what
  the month accrued. The month is the current one in the viewer's time zone, as
  on the finance screens (useUrlMonth).

  DATA IS REAL: GET /admin/finance/accruals/{id}?month= (BE-249, BE-306), the
  tiles the master's own cabinet reads. Every figure and sum arrives ready; the
  tiles only word them. No payouts: the API has none (BE-249). A demo build has
  invented tiles of its own (MasterFigureTiles).

  Background refetch keeps the figures on screen; a failed one is told once.
-->

<template>
  <div class="master-month" data-testid="master-month">
    <ConsoleLoading v-if="loading" />
    <VEmptyState v-else-if="error" icon="warning" :title="t('common.loadFailed')">
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <FinanceTiles v-else :tiles="tiles" testid="master-month" />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH, monthName } from '@/components/console/people/peopleTable'
import type { MasterMonthAccrual } from '@/api/types'
import { isAccrualRateState } from '@/api/financeReports'
import { adminFigures, adminMasterMonthAccrualQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const props = defineProps<{
  /** The master: verified or suspended, so they have a master profile. */
  masterId: string
}>()

const toast = useToast()
const timeZone = useViewerTimezone()
const month = computed(() => DateTime.now().setZone(timeZone.value).toFormat('yyyy-MM'))

const { data, loading, error, retry } = adminFigures(
  useQuery(() => adminMasterMonthAccrualQuery({ masterId: props.masterId, month: month.value })),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

/** The change against the month before, in words. */
function changeText(n: number): string {
  if (n === 0) return t('console.masters.figures.same')
  if (n > 0) return t('console.masters.figures.more', { n })
  return t('console.masters.figures.fewer', { n: -n })
}

/** What stands behind the sum: the rate, and the events counted apart. */
function accruedNote(answer: MasterMonthAccrual): string {
  const state = answer.rate_state
  const parts: string[] = []
  // A state a newer backend sends and the screen has no word for stays unnamed.
  if (isAccrualRateState(state)) {
    if (state === 'single' && answer.rate_cents !== null) {
      parts.push(
        t('console.masters.figures.rateSingle', {
          rate: formatReportMoney(answer.rate_cents, answer.currency),
        }),
      )
    } else if (state === 'mixed') {
      parts.push(t('console.masters.figures.rateMixed'))
    } else if (state === 'missing') {
      parts.push(t('console.masters.figures.rateMissing'))
    }
  }
  if (answer.events > 0) parts.push(t('console.masters.figures.events', { n: answer.events }))
  return parts.join(' · ')
}

const tiles = computed<FinanceTile[]>(() => {
  const answer = data.value
  if (!answer) return []
  const name = monthName(answer.month)
  return [
    {
      id: 'sessions',
      label: t('console.masters.figures.sessions', { month: name }),
      value: String(answer.sessions),
      note: changeText(answer.sessions_change),
    },
    {
      id: 'attended',
      label: t('console.masters.figures.attended', { month: name }),
      value: String(answer.attended),
      note: t('console.masters.figures.missed', { n: answer.late_cancel_and_no_show }),
    },
    {
      id: 'accrued',
      label: t('console.masters.figures.accrued', { month: name }),
      value:
        answer.accrued_cents === null
          ? DASH
          : formatReportMoney(answer.accrued_cents, answer.currency),
      note: accruedNote(answer),
    },
  ]
})
</script>
