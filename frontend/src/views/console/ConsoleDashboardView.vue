<!--
  VELO Frontend -- ConsoleDashboardView (FE-268, FE-262 slice 5)

  The dashboard of the web console: the queues that need the admin, the
  figures of a week or a month with their change, engagement, and the
  practices still to come today.

  Data (all on the current API, composables/queries/admin.ts):
    - "needs attention": the counters (`GET /admin/stats`), open tickets,
      pending payouts -- useAttentionQueues;
    - the figures and the engagement rates: `GET /admin/stats/overview`, one
      entry per (period, offset), the stepper moves the window, and the window
      lives in the URL (`?period=month&offset=-1`, the analytics reads the same);
    - today: the upcoming practices (TodayCard), a block of its own: it does not
      wait for the period's figures and does not follow the stepper.
  What the API cannot give is not here: the revenue by weeks and the lines of
  the activity (BE-255). A demo build has a source of them (FE-271,
  api/adminCharts.ts) and shows them under the figures, marked "demo data": the
  money of the last twelve weeks, for a role that may see it, and the
  activity.

  The money blocks (FE-371) -- the margin, the revenue by direction and the
  masters of the month -- are on invented data: a demo build only
  (overview/dashboardMoney.ts), and only for a role with the Finance module.

  A block of a module the admin's role may not open is not shown (FE-270;
  roles exist in a demo build only): the queues, the revenue, practices, users
  and masters figures, the engagement and the day. With none of them left the
  page says so. The revenue is money: unlike the rest it also waits for the
  levels, and is not shown when they could not be read (maySeeMoney).
-->

<template>
  <ConsolePage :title="t('console.modules.dashboard')" testid="console-dashboard">
    <ConsoleCard v-if="nothingShown">
      <OverviewEmpty
        :title="t('console.dashboard.noBlocks.title')"
        :description="t('console.dashboard.noBlocks.hint')"
        data-testid="dashboard-no-blocks"
      />
    </ConsoleCard>

    <ConsoleCard
      v-if="queues.length > 0"
      :title="t('console.dashboard.attention.title')"
      :note="t('console.dashboard.attention.note')"
    >
      <div v-if="queuesFailed" class="dashboard__alert" role="alert" data-testid="counters-error">
        <span>{{ t('console.dashboard.attention.loadFailed') }}</span>
        <VButton size="sm" variant="outline" @click="reloadQueues">{{ t('common.retry') }}</VButton>
      </div>
      <AttentionQueues :queues="queues" />
    </ConsoleCard>

    <section v-if="figuresShown" class="dashboard__section" :aria-labelledby="figuresTitleId">
      <div class="dashboard__bar">
        <h2 :id="figuresTitleId" class="dashboard__title">
          {{ t('console.dashboard.figures.title') }}
        </h2>
        <PeriodBar
          :period="periodWindow.period"
          :offset="periodWindow.offset"
          @change="setWindow"
        />
      </div>

      <ConsoleLoading v-if="figures.loading.value" data-testid="figures-loading" />
      <OverviewEmpty
        v-else-if="figures.error.value"
        icon="warning"
        :title="t('console.dashboard.figures.loadFailed')"
        :description="figures.error.value"
      >
        <VButton size="sm" variant="outline" @click="figures.retry">{{
          t('common.retry')
        }}</VButton>
      </OverviewEmpty>
      <div
        v-else-if="tileCount > 0"
        class="dashboard__tiles"
        :class="{ 'dashboard__tiles--many': tileCount > 4 }"
        :style="{ '--dashboard-tiles': tileCount }"
      >
        <FigureTile
          v-if="tiles.revenue"
          :label="t('console.dashboard.figures.revenue')"
          :value="revenueText"
          :delta="overview?.revenue_delta_pct"
        />
        <FigureTile
          v-if="tiles.practices"
          :label="t('console.dashboard.figures.practices')"
          :value="countText(overview?.practices_count)"
          :delta="overview?.practices_delta_pct"
        />
        <FigureTile
          v-if="tiles.users"
          :label="t('console.dashboard.figures.newUsers')"
          :value="countText(overview?.new_users)"
          :delta="overview?.new_users_delta_pct"
        />
        <FigureTile
          v-if="tiles.masters"
          :label="t('console.dashboard.figures.newMasters')"
          :value="countText(overview?.new_masters)"
          :delta="overview?.new_masters_delta_pct"
        />
        <component :is="money.MarginTile" v-if="money && tiles.margin" :month="reportMonth" />
      </div>
    </section>

    <!-- The weekly series (a demo build): their own window, the last weeks. -->
    <component
      :is="charts.section"
      v-if="charts?.state.shown"
      :charts="charts.state.data"
      :loading="charts.state.loading"
      :error="charts.state.error"
      :money="charts.state.money"
      :series="charts.state.series"
      @retry="charts.state.retry"
    />

    <div v-if="money && tiles.margin" class="dashboard__money">
      <component :is="money.DirectionsCard" :month="reportMonth" />
      <component :is="money.TopMastersCard" :month="reportMonth" />
    </div>

    <!-- Each block keeps its own states: the rates follow the window above, the
         day does not. -->
    <div
      v-if="allows('analytics') || allows('practices')"
      class="dashboard__lower"
      :class="{ 'dashboard__lower--single': !(allows('analytics') && allows('practices')) }"
    >
      <EngagementCard
        v-if="allows('analytics')"
        :rows="engagementRows"
        :loading="figures.loading.value"
        :error="figures.error.value"
        @retry="figures.retry"
      />
      <TodayCard v-if="allows('practices')" />
    </div>
  </ConsolePage>
</template>

<script setup lang="ts">
import { INSTANCE } from '@/platform/instance'
import { t, getLocale } from '@/locales'
import { computed, useId } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton } from '@/components/ui'
import { consoleHasPayments } from '@/utils/console/options'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import { useDashboardMoney } from '@/components/console/overview/dashboardMoney'
import AttentionQueues from '@/components/console/overview/AttentionQueues.vue'
import EngagementCard from '@/components/console/overview/EngagementCard.vue'
import FigureTile from '@/components/console/overview/FigureTile.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import PeriodBar from '@/components/console/overview/PeriodBar.vue'
import TodayCard from '@/components/console/overview/TodayCard.vue'
import { useDashboardCharts } from '@/components/console/overview/useDashboardCharts'
import { engagementLabel, overviewRateOf } from '@/components/console/overview/engagement'
import { ENGAGEMENT_METRICS, type EngagementRow } from '@/components/console/overview/types'
import { useAttentionQueues } from '@/composables/console/useAttentionQueues'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { periodToQuery, useConsolePeriod } from '@/composables/console/useConsolePeriod'
import { adminFigures, adminOverviewQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { consoleRouteName } from '@/utils/console/modules'
import { formatCount, formatMoney } from '@/utils/format'

const toast = useToast()
const figuresTitleId = useId()
const { allows, maySeeMoney } = useConsoleAccess()

const { queues, failed: queuesFailed, reload: reloadQueues } = useAttentionQueues()

// The weekly series; null in a build with no source of them.
const charts = useDashboardCharts()

// The window the figures answer lives in the URL; the stepper moves it, a
// switch of the granularity goes back to the current one (PeriodBar).
const { periodWindow, setWindow } = useConsolePeriod()

// The money blocks (null in a normal build) follow the window by its month.
const money = useDashboardMoney(() => periodWindow.value)
const reportMonth = computed(() => money?.month.value ?? '')

// The revenue figure is the payments option's: without it the tile is not there.
// Each tile is also its module's, and the engagement is the analytics'.
const paymentsEnabled = consoleHasPayments()
const tiles = computed(() => ({
  revenue: paymentsEnabled && maySeeMoney(true),
  practices: allows('practices'),
  users: allows('users'),
  masters: allows('masters'),
  margin: money?.shown.value ?? false,
}))
// The row fills its width with the tiles it has.
const tileCount = computed(() => Object.values(tiles.value).filter(Boolean).length)
const figuresShown = computed(() => tileCount.value > 0 || allows('analytics'))
// A role may open the dashboard and nothing it shows (the day goes with the
// practices figure, the engagement with the analytics' window).
const nothingShown = computed(() => queues.value.length === 0 && !figuresShown.value)

// One entry per window. The previous window's numbers never stand in for the
// one asked for (adminFigures): the loader shows until it answers; a failed
// refetch over figures shown is told once.
const figures = adminFigures(
  useQuery(() => ({ ...adminOverviewQuery(periodWindow.value), enabled: figuresShown.value })),
  (error) => toast.error(extractApiError(error, t('console.dashboard.figures.loadFailed'))),
)
const overview = computed(() => figures.data.value)

function countText(count: number | undefined): string {
  return count === undefined ? '—' : formatCount(count)
}
const revenueText = computed(() =>
  overview.value === null
    ? '—'
    : formatMoney(overview.value.revenue_cents, INSTANCE.currency, getLocale(), true),
)

// The three rates open their metric in the analytics for the same window.
const engagementRows = computed<EngagementRow[]>(() =>
  ENGAGEMENT_METRICS.map((key) => ({
    key,
    label: engagementLabel(key),
    ...overviewRateOf(overview.value, key),
    to: {
      name: consoleRouteName('analytics'),
      query: { metric: key, ...periodToQuery(periodWindow.value) },
    },
  })),
)
</script>

<style scoped>
.dashboard__alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-error-bg);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.dashboard__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.dashboard__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
}

.dashboard__title {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.dashboard__tiles {
  display: grid;
  grid-template-columns: repeat(var(--dashboard-tiles, 4), minmax(0, 1fr));
  gap: var(--space-4);
}

.dashboard__money,
.dashboard__lower {
  display: grid;
  gap: var(--space-4);
  align-items: start;
}

.dashboard__money {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: stretch;
}

.dashboard__lower {
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
}

/* A role that may open one of the two modules: its block takes the row. */
.dashboard__lower--single {
  grid-template-columns: minmax(0, 1fr);
}

/* Five figures (the margin of a demo build) are every tile there is, so the two
   sums are the first and the last: neither narrows below its text, or a sum
   breaks inside a word. One row needs a wide window. */
.dashboard__tiles--many {
  grid-template-columns:
    minmax(max-content, 1fr) repeat(3, minmax(0, 1fr))
    minmax(max-content, 1fr);
}

@media (max-width: 1399px) {
  .dashboard__tiles--many {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

/* Under 1100 px the content is about 700 px wide: two figures a row, and the
   blocks that share a row stand one over the other. */
@media (max-width: 1099px) {
  .dashboard__tiles,
  .dashboard__tiles--many {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dashboard__money,
  .dashboard__lower {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
