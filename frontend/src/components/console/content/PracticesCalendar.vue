<!--
  VELO Frontend -- PracticesCalendar (FE-370)

  The "calendar" view of the practices screen: one week, Monday to Sunday, a
  column per day with its practices in time order. A practice falls on the day
  it has in its own time zone, as the table dates it. The week lives in the URL
  (`?week=2026-12-07`; none -- the current one) and so do the filters it shares
  with the table, except its dates: here the week is the range. A practice is a
  button that opens its card.

  Data: the date filter of the practices search (api/adminListSearch.ts,
  BE-254), so only a demo build mounts it today.
-->

<template>
  <ConsoleCard
    class="practices-calendar"
    :title="rangeLabel"
    data-demo="demo-practice:calendar"
    data-testid="practices-calendar"
  >
    <template #header-right>
      <div class="practices-calendar__nav">
        <VButton
          v-if="week !== thisWeek"
          size="sm"
          variant="ghost"
          data-testid="calendar-today"
          @click="openWeek(thisWeek)"
          >{{ t('console.practices.calendar.thisWeek') }}</VButton
        >
        <button
          type="button"
          class="practices-calendar__step practices-calendar__step--back"
          :aria-label="t('console.practices.calendar.previous')"
          data-testid="calendar-previous"
          @click="openWeek(shifted(-1))"
        >
          <IconChevronRight :size="18" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="practices-calendar__step"
          :aria-label="t('console.practices.calendar.next')"
          data-testid="calendar-next"
          @click="openWeek(shifted(1))"
        >
          <IconChevronRight :size="18" aria-hidden="true" />
        </button>
      </div>
    </template>

    <ConsoleLoading v-if="loading" data-testid="calendar-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.practices.loadFailed')"
      :description="errorText"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else-if="data">
      <p
        v-if="data.items.length === 0"
        class="practices-calendar__note"
        data-testid="calendar-none"
      >
        {{
          filtered
            ? t('adminScreens.adminReports.filterNoHits')
            : t('console.practices.calendar.empty')
        }}
      </p>
      <p
        v-if="data.total > data.items.length"
        class="practices-calendar__note"
        data-testid="calendar-truncated"
      >
        {{
          t('console.practices.calendar.truncated', {
            shown: data.items.length,
            total: data.total,
          })
        }}
      </p>
      <div class="practices-calendar__week">
        <section
          v-for="day in days"
          :key="day.iso"
          class="practices-calendar__day"
          :class="{ 'practices-calendar__day--today': day.today }"
          data-testid="calendar-day"
        >
          <h3 class="practices-calendar__date" :aria-current="day.today ? 'date' : undefined">
            {{ day.label }}
          </h3>
          <ul class="practices-calendar__list">
            <li v-for="practice in day.practices" :key="practice.id">
              <button
                type="button"
                class="practices-calendar__item"
                data-testid="calendar-practice"
                @click="emit('open', practice.id)"
              >
                <span class="practices-calendar__meta">{{
                  `${formatTime(practice.scheduled_at, practice.timezone)} · ${practice.booked}/${practice.capacity ?? '∞'}`
                }}</span>
                <span class="practices-calendar__title">{{ practice.title }}</span>
                <span class="practices-calendar__meta">{{ practice.master_name }}</span>
                <PracticeVenueBadges :venue="practice.venue" :segment="practice.segment" />
              </button>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { getLocale, t } from '@/locales'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VButton, VEmptyState } from '@/components/ui'
import { IconChevronRight } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import PracticeVenueBadges from '@/components/console/content/PracticeVenueBadges.vue'
import { anyFilterSet, practiceFiltersOf } from '@/components/console/demo/listFilters'
import { consolePracticesWeekQuery, onFailedRequest } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatTime } from '@/utils/format'

const emit = defineEmits<{
  /** A practice of the week was picked. */
  open: [practiceId: string]
}>()

const route = useRoute()
const router = useRouter()
const toast = useToast()

/** A calendar day as `YYYY-MM-DD`, read without a time zone of its own. */
const dayAt = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' })

const mondayOf = (day: DateTime): string => day.startOf('week').toFormat('yyyy-MM-dd')

// The admin's own today: it names the current week and marks its column.
const today = DateTime.now().toFormat('yyyy-MM-dd')
const thisWeek = mondayOf(dayAt(today))

// The URL's week, by any of its days; a value that is no date is the current one.
const week = computed(() => {
  const raw = route.query.week
  const day = typeof raw === 'string' ? dayAt(raw) : null
  return day?.isValid ? mondayOf(day) : thisWeek
})

const dates = computed(() =>
  Array.from({ length: 7 }, (_, i) => dayAt(week.value).plus({ days: i }).toFormat('yyyy-MM-dd')),
)

function shifted(weeks: number): string {
  return dayAt(week.value).plus({ weeks }).toFormat('yyyy-MM-dd')
}

function openWeek(next: string): void {
  const { week: _week, ...rest } = route.query
  void router.replace({ query: next === thisWeek ? rest : { ...rest, week: next } })
}

// The filters of the table, its date range replaced by the week.
const urlFilters = computed(() => practiceFiltersOf(route.query))
const filtered = computed(() => anyFilterSet({ ...urlFilters.value, from: '', to: '' }))

const query = useQuery(() =>
  consolePracticesWeekQuery({
    ...urlFilters.value,
    from: dates.value[0] as string,
    to: dates.value[6] as string,
  }),
)
const data = computed(() => query.data.value)
const { loading, failed } = screenQueryState(query)
const errorText = computed(() => extractApiError(query.error.value, t('common.loadError')))

// A failed refetch over a week shown (a return to the app) is told.
onFailedRequest(query, (e) => {
  if (query.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.loadFailed')))
})

function retry(): void {
  void query.refetch()
}

/** Noon UTC of a calendar day: a formatter in UTC cannot move it to another one. */
const noon = (iso: string): Date => new Date(`${iso}T12:00:00Z`)

const rangeLabel = computed(() =>
  new Intl.DateTimeFormat(getLocale(), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).formatRange(noon(dates.value[0] as string), noon(dates.value[6] as string)),
)

const days = computed(() => {
  const format = new Intl.DateTimeFormat(getLocale(), {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const placed = (data.value?.items ?? []).map((practice) => ({
    practice,
    day: DateTime.fromISO(practice.scheduled_at, { zone: practice.timezone }).toFormat(
      'yyyy-MM-dd',
    ),
  }))
  return dates.value.map((iso) => ({
    iso,
    label: format.format(noon(iso)),
    today: iso === today,
    practices: placed
      .filter((entry) => entry.day === iso)
      .map((entry) => entry.practice)
      .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at)),
  }))
})
</script>

<style scoped>
.practices-calendar__nav {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.practices-calendar__step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  border: var(--velo-border-width) solid var(--velo-border-light);
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--velo-primary);
  cursor: pointer;
}

.practices-calendar__step--back svg {
  transform: rotate(180deg);
}

.practices-calendar__step:hover {
  background: var(--velo-bg-subtle);
}

.practices-calendar__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* Seven days side by side; a window too narrow for them scrolls the week. */
.practices-calendar__week {
  display: grid;
  grid-template-columns: repeat(7, minmax(128px, 1fr));
  gap: var(--space-2);
  overflow-x: auto;
}

.practices-calendar__day {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.practices-calendar__date {
  margin: 0;
  padding: var(--space-2);
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
  font-size: var(--velo-fs-12);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.practices-calendar__day--today .practices-calendar__date {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.practices-calendar__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.practices-calendar__item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  width: 100%;
  box-sizing: border-box;
  padding: var(--space-2);
  border: var(--velo-border-width) solid var(--velo-border-light);
  border-radius: var(--velo-radius-10);
  background: transparent;
  font-family: inherit;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-align: left;
  cursor: pointer;
}

.practices-calendar__item:hover {
  background: var(--velo-bg-subtle);
}

.practices-calendar__step:focus-visible,
.practices-calendar__item:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.practices-calendar__title {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.practices-calendar__meta {
  max-width: 100%;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}
</style>
