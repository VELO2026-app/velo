<!--
  VELO Frontend -- MasterWebDashboard (FE-432)

  The master's dashboard at the computer workplace, written the way the web console writes its
  dashboard (ConsoleDashboardView.vue): a "Figures" section with the period switch on its right
  and a row of figure tiles, then a card whose table lists the nearest practices -- with the
  practice's actions in its row, not under it.

  A part of MasterDashboardView, which owns the data, the queries and the navigation and hands
  them down; the phone and Telegram keep the view's own blocks, this one is mounted only while
  the workplace is on screen (MasterDashboardView loads it lazily, so a phone never fetches it).
  Nothing here asks the API: no new request, no new figure.

  The title of the screen is the view's own (it stands where every cabinet title stands, FE-429);
  this component is what is under it.

  Slots: none.
-->

<template>
  <div class="master-web-dashboard" data-testid="master-web-dashboard">
    <section class="master-web-dashboard__section" :aria-labelledby="figuresTitleId">
      <div class="master-web-dashboard__bar">
        <h2 :id="figuresTitleId" class="master-web-dashboard__title">
          {{ t('masterScreens.masterDashboard.web.figures') }}
        </h2>
        <VSegment
          compact
          :model-value="period"
          :options="segmentOptions"
          :aria-label="t('analytics.statsPeriod')"
          @update:model-value="selectPeriod"
        />
      </div>

      <div class="master-web-dashboard__tiles">
        <!-- A failed read is not a row of dashes ("—" reads as "still loading", FE-257). -->
        <ConsoleCard v-if="statsFailed" class="master-web-dashboard__failed">
          <OverviewEmpty
            icon="warning"
            :title="t('common.loadFailed')"
            :description="statsError"
            data-testid="master-web-stats-failed"
          >
            <VButton size="sm" variant="outline" @click="emit('retry-stats')">
              {{ t('common.retry') }}
            </VButton>
          </OverviewEmpty>
        </ConsoleCard>
        <template v-else>
          <!-- The caption is the menu's word for the section, so a skin that renames it ("Sessions") renames the figure too. -->
          <FigureTile :label="t('tabs.practices')" :value="figureText(stats?.practices_count)">
            <DeltaLine
              :value="deltaOf(stats?.practices_count, stats?.practices_delta_pct)"
              unit="pct"
              :labels="deltaLabels"
            />
          </FigureTile>
          <FigureTile
            :label="t('masterScreens.masterDashboard.web.participants')"
            :value="figureText(stats?.participants_count)"
          >
            <DeltaLine
              :value="deltaOf(stats?.participants_count, stats?.participants_delta_pct)"
              unit="pct"
              :labels="deltaLabels"
            />
          </FigureTile>
        </template>
        <VMenuRow :label="t('masterScreens.masterDashboard.myGroups')" @click="emit('open-groups')">
          <template #icon><IconGroup :size="24" /></template>
        </VMenuRow>
      </div>
    </section>

    <ConsoleCard :title="cardTitle" data-testid="master-web-nearest">
      <ConsoleLoading v-if="nearest.kind === 'loading'" data-testid="master-web-nearest-loading" />

      <!-- A failed list is not "no practices" (FE-200): offering "create" here would invite a
           duplicate of what exists. -->
      <OverviewEmpty
        v-else-if="nearest.kind === 'failed'"
        icon="warning"
        :title="t('common.loadFailed')"
        :description="nearest.text"
        data-testid="master-web-nearest-failed"
      >
        <VButton size="sm" variant="outline" @click="retryNearest(nearest.retry)">
          {{ t('common.retry') }}
        </VButton>
      </OverviewEmpty>

      <div v-else-if="nearest.kind === 'empty'" class="master-web-dashboard__empty">
        <p class="master-web-dashboard__empty-text" data-testid="master-web-nearest-empty">
          {{
            nearest.newMaster
              ? t('masterScreens.masterDashboard.emptyNewMaster')
              : t('masterScreens.masterDashboard.emptyUpcoming')
          }}
        </p>
        <VButton size="sm" variant="primary" @click="emit('create-practice')">
          {{ t('masterScreens.masterDashboard.createPractice') }}
        </VButton>
      </div>

      <ConsoleTable
        v-else
        clickable
        :columns="columns"
        :rows="rows"
        :label="t('masterScreens.masterDashboard.nearest')"
        @row-click="(row) => emit('open-practice', row.practice)"
      >
        <template #cell-when="{ row }">
          <span class="master-web-dashboard__stack">
            <span>{{ formatCardDateTime(row.practice.scheduled_at, row.practice.timezone) }}</span>
            <span class="master-web-dashboard__sub">
              {{ formatDuration(row.practice.duration_minutes) }}
            </span>
          </span>
        </template>

        <template #cell-title="{ row }">
          <span class="master-web-dashboard__practice">
            <span class="master-web-dashboard__icon">
              <component :is="practiceIconFor(row.practice)" :size="32" />
            </span>
            <span class="master-web-dashboard__stack">
              <span class="master-web-dashboard__name">{{ row.practice.title }}</span>
              <span v-if="row.meta" class="master-web-dashboard__sub master-web-dashboard__meta">{{
                row.meta
              }}</span>
              <!-- The seats and check-ins columns fold away on a tablet (ConsoleTable, below 1200 px);
                   their figures stay readable under the name. -->
              <span class="master-web-dashboard__sub master-web-dashboard__seats">
                {{ t('masterScreens.masterDashboard.web.columns.booked') }}
                {{ row.practice.current_participants }} / {{ row.practice.max_participants ?? '∞' }}
              </span>
              <span
                v-if="row.checkIns !== null"
                class="master-web-dashboard__sub master-web-dashboard__seats master-web-dashboard__arrived"
              >
                {{ t('masterScreens.masterDashboard.web.columns.checkins') }} {{ row.checkIns }}
              </span>
              <VBadge
                v-if="zoomFailed(row.practice)"
                variant="error"
                class="master-web-dashboard__note"
              >
                {{ t('masterScreens.masterDashboard.zoomCreateFailed') }}
              </VBadge>
              <VBadge
                v-else-if="zoom.offersMove(row.practice)"
                variant="warning"
                class="master-web-dashboard__note"
              >
                {{ t('user.screens.meetCall.end.unavailable.title') }}
              </VBadge>
            </span>
          </span>
        </template>

        <template #cell-booked="{ row }">
          <CapacityBar
            :booked="row.practice.current_participants"
            :capacity="row.practice.max_participants"
          />
        </template>

        <template #cell-checkins="{ row }">
          {{ row.checkIns ?? '—' }}
        </template>

        <!-- A row opens the practice; its buttons do their own thing and do not let the row hear
             the click or the Enter / Space that pressed them. -->
        <template #cell-actions="{ row }">
          <div
            class="master-web-dashboard__actions"
            @click.stop
            @keydown.enter.stop
            @keydown.space.stop
          >
            <VButton
              v-if="zoomFailed(row.practice)"
              size="sm"
              variant="primary"
              :loading="zoom.retryingId === row.practice.id"
              :disabled="zoom.retryingId === row.practice.id"
              @click="emit('retry-zoom', row.practice)"
            >
              {{ t('common.retry') }}
            </VButton>
            <VButton
              v-else-if="zoom.enabled"
              size="sm"
              variant="secondary"
              :disabled="zoom.stateFor(row.practice) !== 'ready'"
              @click="emit('zoom', row.practice)"
            >
              {{ zoom.labelFor(row.practice) }}
            </VButton>
            <VButton
              v-if="zoom.offersMove(row.practice)"
              size="sm"
              variant="secondary"
              @click="emit('move-to-zoom', row.practice)"
            >
              {{ t('user.screens.meetCall.move.action') }}
            </VButton>
            <VButton size="sm" variant="primary" @click="emit('check-ins', row.practice)">
              Check-ins
            </VButton>
          </div>
        </template>
      </ConsoleTable>
    </ConsoleCard>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, useId } from 'vue'
import { VBadge, VButton, VMenuRow, VSegment } from '@/components/ui'
import { IconGroup } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import CapacityBar from '@/components/console/content/CapacityBar.vue'
import DeltaLine from '@/components/console/overview/DeltaLine.vue'
import FigureTile from '@/components/console/overview/FigureTile.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import { formatCardDateTime, formatCount, formatDuration } from '@/utils/format'
import { practiceIconFor } from '@/utils/displayHelpers'
import type { MasterStatsResponse, PracticeResponse } from '@/api/types'
import type { ZoomEntryStateKind } from '@/utils/zoomEntryState'

/** The periods of the stats the dashboard asks for (GET /masters/me/stats). */
export type MasterDashboardPeriod = 'week' | 'month' | 'quarter'

/** One option of the period switch. */
export interface MasterDashboardPeriodOption {
  value: string
  label: string
}

/**
 * What the nearest-practices card shows. The view owns the queries and folds their states
 * into one of these, in the order the phone dashboard reads them.
 *
 * `titled: false` is for a loader or an error that is about the PAST list (it decides the
 * "no practice ever" wording): under the "Nearest practices" heading it would read as a
 * failure of the upcoming list, so the card stands without the heading.
 */
export type MasterDashboardNearest =
  | { kind: 'loading'; titled: boolean }
  | { kind: 'failed'; titled: boolean; text: string; retry: 'upcoming' | 'past' }
  | { kind: 'empty'; newMaster: boolean }
  | { kind: 'list'; rows: MasterDashboardRow[] }

/**
 * One practice of the list and the two lines the view writes for it (utils/practiceCardMeta.ts,
 * the same words the phone's card draws): the series' recurrence and remaining sessions, and
 * the check-ins against the seats. The view hands them down finished, so this lazy chunk
 * does not pull that module into a second importer set (the startup bundle is at its ceiling,
 * and a chunk that shares only part of a group splits it).
 */
export interface MasterDashboardRow {
  practice: PracticeResponse
  /** Recurrence and remaining sessions; '' when the practice has neither. */
  meta: string
  /** Check-ins against the seats; null when the practice carries no count. */
  checkIns: string | null
}

/** The Zoom entry of the master's own practices (composables/useMasterZoomEntry.ts). */
export interface MasterDashboardZoom {
  /** The Zoom option (FE-163): off -- no «Zoom» and no retry. */
  enabled: boolean
  /** The practice whose meeting retry is in flight. */
  retryingId: string | null
  /** The meeting's state for a row. */
  stateFor: (practice: PracticeResponse) => ZoomEntryStateKind
  /** The word on a row's way in. */
  labelFor: (practice: PracticeResponse) => string
  /** The row's call did not open: the move (i18n:user.screens.meetCall.move.action) stands beside the way in (FE-505). */
  offersMove: (practice: PracticeResponse) => boolean
}

const PERIODS: readonly MasterDashboardPeriod[] = ['week', 'month', 'quarter']

const props = defineProps<{
  /** The period the figures answer for. */
  period: MasterDashboardPeriod
  /** The switch's options, in order (the view's own, so one place words them). */
  periodOptions: readonly MasterDashboardPeriodOption[]
  /** The figures of the period; null until they arrive. */
  stats: MasterStatsResponse | null
  /** The figures could not be read. */
  statsFailed: boolean
  /** The reason, for the failed figures. */
  statsError: string
  /** The nearest-practices card. */
  nearest: MasterDashboardNearest
  /** The Zoom entry of the practices in the table. */
  zoom: MasterDashboardZoom
}>()

const emit = defineEmits<{
  'update:period': [period: MasterDashboardPeriod]
  'retry-stats': []
  'retry-upcoming': []
  'retry-past': []
  'open-practice': [practice: PracticeResponse]
  'check-ins': [practice: PracticeResponse]
  zoom: [practice: PracticeResponse]
  'retry-zoom': [practice: PracticeResponse]
  'move-to-zoom': [practice: PracticeResponse]
  'create-practice': []
  'open-groups': []
}>()

const figuresTitleId = useId()
/** The cabinet's zone has no console catalog: the change line reads its two words from the master's. */
const deltaLabels = computed(() => ({
  vsPrevious: t('masterScreens.masterDashboard.web.delta.vsPrevious'),
  none: t('masterScreens.masterDashboard.web.delta.none'),
}))

// The kit's switch takes a mutable list.
const segmentOptions = computed(() =>
  props.periodOptions.map(({ value, label }) => ({ value, label })),
)

// VSegment hands a plain string; anything but the three periods is ignored.
function selectPeriod(value: string): void {
  const next = PERIODS.find((period) => period === value)
  if (next !== undefined && next !== props.period) emit('update:period', next)
}

function figureText(count: number | undefined): string {
  return count === undefined ? '—' : formatCount(count)
}

/**
 * The change of a figure against the period before, as the tile writes it. A zero figure
 * has none (owner 2026-10-01): on day 1 of a month the calendar reads 0 against a fully
 * elapsed period, and "-100%" is arithmetic truth with no information.
 */
function deltaOf(count: number | undefined, pct: number | null | undefined): number | null {
  if (count === undefined || count === 0 || pct === null || pct === undefined) return null
  return Math.round(pct)
}

function zoomFailed(practice: PracticeResponse): boolean {
  return props.zoom.enabled && props.zoom.stateFor(practice) === 'failed'
}

function retryNearest(source: 'upcoming' | 'past'): void {
  if (source === 'upcoming') emit('retry-upcoming')
  else emit('retry-past')
}

const listed = computed(() => (props.nearest.kind === 'list' ? props.nearest.rows : []))
const rows = computed(() => listed.value.map((row) => ({ id: row.practice.id, ...row })))

// The heading follows the count the way the phone's does; a loader or an error about the past
// list stands without one (MasterDashboardNearest).
const cardTitle = computed((): string | undefined => {
  const nearest = props.nearest
  if ((nearest.kind === 'loading' || nearest.kind === 'failed') && !nearest.titled) return undefined
  return listed.value.length > 1
    ? t('masterScreens.masterDashboard.nearest')
    : t('masterScreens.masterDashboard.nearestOne')
})

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'when', label: t('masterScreens.masterDashboard.web.columns.when'), width: 130 },
  { key: 'title', label: t('masterScreens.masterDashboard.web.columns.title') },
  {
    key: 'booked',
    label: t('masterScreens.masterDashboard.web.columns.booked'),
    width: 130,
    secondary: true,
  },
  {
    key: 'checkins',
    label: t('masterScreens.masterDashboard.web.columns.checkins'),
    width: 90,
    secondary: true,
  },
  {
    key: 'actions',
    label: t('masterScreens.masterDashboard.web.columns.actions'),
    width: 220,
    align: 'end',
  },
])
</script>

<style scoped>
.master-web-dashboard {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.master-web-dashboard__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.master-web-dashboard__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
}

/* The console's section title (ConsoleDashboardView.vue). */
.master-web-dashboard__title {
  margin: 0;
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

/* The two figures and the way to the groups, one row; the figures' row of the console
   (.dashboard__tiles). */
.master-web-dashboard__tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
}

.master-web-dashboard__failed {
  grid-column: span 2;
}

/* A narrower area: two figures a row, the way to the groups under them. */
@media (max-width: 1099px) {
  .master-web-dashboard__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .master-web-dashboard__tiles > :last-child {
    grid-column: 1 / -1;
  }
}

.master-web-dashboard__empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
}

.master-web-dashboard__empty-text {
  margin: 0;
  font-size: var(--velo-fs-14);
  /* Secondary, not muted: the muted text is 2.14:1 on a white card in gold. */
  color: var(--velo-text-secondary);
}

.master-web-dashboard__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-hairline);
  min-width: 0;
}

.master-web-dashboard__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
}

/* Where the "Booked" and check-ins columns are: the figures are in them, not under the name. The
   breakpoint is the table's (ConsoleTable.vue): the menu folds to icons and a secondary column is
   hidden. */
.master-web-dashboard__seats {
  display: none;
}

@media (max-width: 1199px) {
  .master-web-dashboard__seats {
    display: block;
  }
}

.master-web-dashboard__practice {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  /* The row is as tall as its tallest cell and has no padding of its own: the name with a
     note under it needs room above and below. */
  padding-block: var(--space-3);
}

.master-web-dashboard__icon {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  color: var(--velo-text-primary);
}

.master-web-dashboard__name {
  overflow-wrap: anywhere;
}

/* The badge is one line in the kit; in a column of the table it wraps instead of running under
   the next column (the stack's class raises this over the kit's own rule). */
.master-web-dashboard__stack .master-web-dashboard__note {
  margin-top: var(--space-1);
  white-space: normal;
}

.master-web-dashboard__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
</style>
