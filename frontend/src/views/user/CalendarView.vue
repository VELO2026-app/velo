<!--
  VELO Frontend -- CalendarView (Calendar iteration, frames 1 & 3)

  The Calendar screen:
    - Title (i18n:user.screens.calendar.titlePlain)
    - WeekStrip: week selector with day dot-markers (frame 1)
    - MonthSheet: the month view behind the strip's month button (FE-402),
      under the same filters and scope
    - The practice-picker control (i18n:user.screens.calendar.pickPractices):
        collapsed -> pill + funnel icon (opens CalendarFilterModal)
        expanded  -> active-filter chips (tap a chip to remove) + collapse
      (Variant 1: the modal is the single source of filter editing; the
       inline chips only DISPLAY the current selection and allow removal.)
    - Day sections grouped by date (i18n:common.today / i18n:common.tomorrow /
      a formatted day-month date)
    - CalendarPracticeCard per practice
    - loading / error / empty states

  The week comes from useCalendarWeek (a Colada query keyed by the
  calendar store's window, filters and scope; separate from the Dashboard feed).
  The whole visible week is loaded in one request; the selected-day list
  and dot-markers are derived client-side. The month sheet's dots come from
  useCalendarMonthMarks, asked only while the sheet is open.
-->

<template>
  <div class="calendar">
    <!-- Title + week strip float as an island above the fog (G-1); the practice
         list scrolls under it so the date nav is always in place.
         `defer` lets the teleport find the layout's island even on first mount
         (target is rendered by the parent) — avoids the "Invalid Teleport target
         on mount: null" crash that blanked the heading + broke the screen. -->
    <Teleport defer to=".mobile-layout__island" :disabled="!floating || !onStage">
      <div class="calendar__island" :class="{ 'calendar__island--floating': floating }">
        <!-- Master mode (owner 2026-09-30): a back control rides the island --
             this stacked screen is NOT the tab hub, so the viewer must have a
             way out; it returns to the master's profile deterministically. -->
        <div class="calendar__heading-row">
          <button
            v-if="masterMode || schoolMode"
            type="button"
            class="calendar__back velo-tap-target"
            :aria-label="
              masterMode
                ? t('user.screens.calendar.backToMaster')
                : t('user.screens.calendar.backToSchool')
            "
            @click="goBack"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path
                d="M15 6l-6 6 6 6"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <h1 class="calendar__heading">
            {{
              masterMode
                ? t('user.screens.calendar.titleMaster')
                : schoolMode
                  ? t('user.screens.calendar.titleSchool')
                  : t('user.screens.calendar.titlePlain')
            }}
          </h1>
        </div>

        <!-- Week selector -->
        <WeekStrip
          :days="store.days"
          :selected-date="store.selectedDate"
          :days-with-practices="daysWithPractices"
          :local-date-key="store.localDateKey"
          :max-back-days="store.maxBackDays"
          @select-day="store.selectDay"
          @shift-days="store.shiftDays"
          @open-month="openMonth"
        />
      </div>
    </Teleport>

    <!-- Practice-picker control (i18n:user.screens.calendar.pickPractices):
         the viewer's OWN practice filters. In
         master mode the feed is the master's scheduled practices -- the
         facet modal has nothing to filter, so the control sits out. -->
    <div v-if="!masterMode && !schoolMode" class="calendar__selector">
      <!-- Collapsed: pill + funnel -->
      <div v-if="!expanded" class="calendar__select-pill">
        <button type="button" class="calendar__select-expand" @click="expanded = true">
          <span class="calendar__select-label velo-type-heading">{{
            t('user.screens.calendar.pickPractices')
          }}</span>
        </button>
        <button
          type="button"
          class="calendar__funnel"
          :aria-label="t('user.screens.calendar.filter')"
          @click="showFilter = true"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M3 5h18l-7 8v6l-4 2v-8L3 5z"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </div>

      <!-- Expanded: active-filter chips + collapse -->
      <VCard v-else class="calendar__expanded" padding="sm">
        <div class="calendar__chips">
          <button type="button" class="calendar__chip calendar__chip--all" @click="openFilter">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path
                d="M3 5h18l-7 8v6l-4 2v-8L3 5z"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
            </svg>
            {{ t('user.screens.calendar.filter') }}
          </button>

          <button
            v-for="chip in activeChips"
            :key="chip.key"
            type="button"
            class="calendar__chip calendar__chip--on"
            @click="removeChip(chip)"
          >
            <IconCheck :size="12" />
            {{ chip.label }}
          </button>

          <span v-if="activeChips.length === 0" class="calendar__chips-empty">
            {{ t('user.screens.calendar.noFilters') }}
          </span>
        </div>

        <button
          type="button"
          class="calendar__collapse"
          :aria-label="t('ui.collapse')"
          @click="expanded = false"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path
              d="M6 15l6-6 6 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>
      </VCard>
    </div>

    <!-- Loading (initial): VLoadingSwap holds the day's skeleton cards for
         a visible minimum and crossfades them into whichever state lands. -->
    <VLoadingSwap
      :pending="week.loading.value && dayPractices.length === 0"
      memory-key="calendar-day"
    >
      <template #skeleton>
        <div class="calendar__loader">
          <VSkeletonPracticeCard v-for="i in daySkeletons" :key="i" />
        </div>
      </template>

      <!-- Error (only when there is nothing to show: a failed background
           refresh keeps the day's practices on screen) -->
      <VEmptyState
        v-if="weekError && dayPractices.length === 0"
        class="calendar__empty"
        icon="warning"
        :title="t('common.loadFailed')"
        :description="weekError"
      >
        <VButton size="sm" @click="week.refetch()">{{ t('common.retry') }}</VButton>
      </VEmptyState>

      <!-- Empty: no practices on the selected day -->
      <VEmptyState
        v-else-if="dayPractices.length === 0"
        class="calendar__empty"
        :title="
          masterMode || schoolMode
            ? t('user.screens.calendar.emptyMode')
            : t('user.screens.calendar.emptyPlain')
        "
        :description="
          masterMode
            ? t('user.screens.calendar.emptyDesc.master')
            : schoolMode
              ? t('user.screens.calendar.emptyDesc.school')
              : t('user.screens.calendar.emptyDesc.plain')
        "
      >
        <template #icon><IconClock :size="48" /></template>
      </VEmptyState>

      <!-- Selected-day practices -->
      <div v-else class="calendar__list">
        <h2 class="calendar__date-header">{{ dayLabel }}</h2>
        <CalendarPracticeCard
          v-for="p in dayPractices"
          :key="p.id"
          :practice="p"
          @click="goToDetail"
        />
      </div>
    </VLoadingSwap>

    <!-- The month view (FE-402) -->
    <MonthSheet
      :open="monthShown !== null"
      :month="monthShown ?? store.selectedDate.slice(0, 7)"
      :selected-date="store.selectedDate"
      :min-date="store.localDateKey(new Date(now))"
      :marked-days="markedDays"
      :loading="monthMarks.loading.value"
      :error="monthError"
      @update:month="monthShown = $event"
      @retry="monthMarks.refetch()"
      @select="store.showDay"
      @close="monthShown = null"
    />

    <!-- Filter modal -->
    <CalendarFilterModal
      :open="showFilter"
      :filters="store.filters"
      @apply="store.applyFilters"
      @close="showFilter = false"
    />
  </div>
</template>

<script setup lang="ts">
import { isDifficultyShown } from '@/utils/sessionDifficulty'
import { t } from '@/locales'
import { ref, computed, onUnmounted, onActivated, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { optionalRouteParam, routeParam } from '@/router/routeParam'
import { useCalendarStore } from '@/stores/calendar'
import { useCalendarMonthMarks, useCalendarWeek } from '@/composables/queries/calendar'
import { useTopics } from '@/composables/queries/topics'
import { extractApiError } from '@/composables/useApiError'
import { useNow } from '@/composables/useNow'
import { VSkeletonPracticeCard, VLoadingSwap, VEmptyState, VButton, VCard } from '@/components/ui'
import WeekStrip from '@/components/shared/WeekStrip.vue'
import MonthSheet from '@/components/shared/MonthSheet.vue'
import { useFloatingHeader } from '@/components/layout/useFloatingHeader'
import { useKeptActive } from '@/composables/useKeptActive'
import { historyHasBack } from '@/platform'
import CalendarPracticeCard from '@/components/shared/CalendarPracticeCard.vue'
import CalendarFilterModal from '@/components/shared/CalendarFilterModal.vue'
import { IconCheck, IconClock } from '@/components/icons'
import { formatDateShort } from '@/utils/format'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { useRememberedCount } from '@/composables/useRememberedCount'
import { useAppSettings } from '@/composables/queries/appSettings'
import { DIFFICULTY_LABEL, TIME_OF_DAY_LABEL, durationBucketLabel } from '@/utils/displayHelpers'
// A direction chip is named by directionLabel(): the app's wording, else the
// server catalog's label, else a neutral phrase. The catalog is loaded by
// CalendarFilterModal (this view's direct child, mounted alongside).
import { directionLabel } from '@/utils/methodTaxonomy'
import { practiceLanguageName } from '@/utils/languages'
import type { PracticeResponse } from '@/api/types'
import type { CalendarFacetFilters } from '@/stores/calendar'

const router = useRouter()
const route = useRoute()
const store = useCalendarStore()
// Where a "long" practice starts and whether genders are shown, for the active
// filter chips (FE-436, FE-488).
const settings = useAppSettings()
const viewerTz = useViewerTimezone()

// -- Stacked scopes: master mode (owner 2026-09-30) / school mode (owner
//    2026-10-01) --------------------------------------------------------------
// Stacked routes user-calendar-master/:masterId and user-calendar-school/
// :schoolId: the week feed switches to one master's scheduled practices
// (store.setMasterScope -- master_id + status=scheduled in the week query) or
// to one school's upcoming ones (store.setSchoolScope -- the school endpoint's
// full upcoming list, sliced per week; composables/queries/calendar.ts), and
// the viewer's facet UI sits out. The scopes MUST reset on unmount -- the
// store is a singleton the tab calendar shares; a leaked scope would poison
// the viewer's own week. They are set in SETUP, before the week query below
// is created: a scope set on mount would let the query load the tab's week
// first.
// Owner 2026-10-03: the master route may carry ?schoolId (the curator's school
// context off the profile) -- the feed then keeps only the master's practices
// in THAT school (the store's client-side filter, see setMasterScope).
const masterMode = computed(() => optionalRouteParam(route, 'masterId') !== null)
const schoolMode = computed(() => optionalRouteParam(route, 'schoolId') !== null)

// The scope THIS screen set, remembered: on unmount the route is already the
// next one (masterMode / schoolMode read it), so they cannot tell which
// scope to clear.
const ownMasterScope = optionalRouteParam(route, 'masterId')
const ownSchoolScope = optionalRouteParam(route, 'schoolId')
if (ownMasterScope !== null) {
  store.setMasterScope(ownMasterScope, String(route.query.schoolId ?? '') || null)
} else if (ownSchoolScope !== null) {
  store.setSchoolScope(ownSchoolScope)
}
// First entry of the session snaps the window to today; a re-entry keeps it.
store.init()

// The week on screen (Colada): practices, day markers, loading / error state.
const week = useCalendarWeek()
/** The screen words a failed request of its own feed (the week, or the month sheet's). */
function wordFeedError(error: unknown): string {
  return extractApiError(
    error,
    schoolMode.value
      ? t('storeErrors.calendar.schoolPractices')
      : t('storeErrors.calendar.calendar'),
  )
}
/** The error rung's text (ADR: the screen words the raw error). */
const weekError = computed(() => {
  const error = week.error.value
  // A retry running: the loader, not the old error.
  if (error == null || !week.failed.value) return ''
  return wordFeedError(error)
})

onUnmounted(() => {
  // Only the scope this screen set, and only while it is still the store's
  // (a newer stacked calendar may already have set its own).
  if (ownMasterScope !== null && store.masterScope === ownMasterScope) {
    store.setMasterScope(null)
  }
  if (ownSchoolScope !== null && store.schoolScope === ownSchoolScope) {
    store.setSchoolScope(null)
  }
})

function goBack(): void {
  // RETURN semantics, not a push (owner bug 2026-09-30): the only in-app entry
  // to a stacked calendar is the row that opened it, so history-back restores
  // it WITH its query -- ?schoolId keeps the curator context (analytics, CTA,
  // the curator menu) alive. A pushed clone stripped the query (the page's own
  // router.back() then looped straight back into the calendar). A deep link
  // has no in-app history to return to -- land on the origin page.
  if (historyHasBack()) {
    router.back()
  } else if (masterMode.value) {
    void router.push({
      name: 'user-master-public',
      params: { id: routeParam(route, 'masterId') },
    })
  } else {
    void router.push({
      name: 'user-school',
      params: { id: routeParam(route, 'schoolId') },
    })
  }
}

// Title + week strip float as an island (G-1): the date nav stays in place while
// the practice list scrolls under it.
const floating = useFloatingHeader()
// Kept alive off-stage (TabRouterView): the island heading goes home with the
// screen (moved, not remounted -- the week strip keeps its scroll).
const onStage = useKeptActive()

const expanded = ref(false)
const showFilter = ref(false)

function openFilter(): void {
  showFilter.value = true
}

// The screen's own minute clock: the selected-day list and the strip's dots
// drop a practice the moment it starts (it can no longer be booked). Owned
// here, not by the store, so it pauses while the screen is kept alive
// off-stage.
const now = useNow(60_000)
// Practices on the selected day (already sorted by useCalendarWeek).
const dayPractices = computed<PracticeResponse[]>(() => week.selectedDayPractices(now.value))
const daysWithPractices = computed<Set<string>>(() => week.daysWithPractices(now.value))

// -- The month sheet (FE-402) --
/** The month on view, 'YYYY-MM'; null while the sheet is closed. */
const monthShown = ref<string | null>(null)
const monthMarks = useCalendarMonthMarks(monthShown)
const markedDays = computed<Set<string>>(() => monthMarks.markedDays(now.value))
const monthError = computed(() =>
  monthMarks.failed.value ? wordFeedError(monthMarks.error.value) : null,
)
/** The sheet opens on the month of the selected day. */
function openMonth(): void {
  monthShown.value = store.selectedDate.slice(0, 7)
}

// Skeleton in the size of the last settled day (see useRememberedCount).
const daySkeletons = useRememberedCount(
  'calendar-day',
  () => dayPractices.value.length,
  () => !week.loading.value,
  { fallback: 3, max: 3 },
)

// Section header for the selected day (the today label i18n:common.today, the
// tomorrow label i18n:common.tomorrow, or a formatted day-month date),
// derived from the VIEWER's profile timezone (SW2) -- matching the store's
// own viewer-tz bucketing (useCalendarWeek's selectedDayPractices) and the cards'
// rendered time, never the first practice's own timezone. dayLabel is only
// read from the template's content branch (v-else, gated on
// dayPractices.length > 0), so a first practice is always present here.
const dayLabel = computed<string>(() => {
  const first = dayPractices.value[0]
  if (!first) return ''
  return formatDateShort(first.scheduled_at, viewerTz.value)
})

// -- Active filter chips (display + removal) --
type ChipKind =
  | 'topic'
  | 'direction'
  | 'difficulty'
  | 'practice_type'
  | 'duration_bucket'
  | 'time_of_day'
  | 'style'
  | 'language'
  | 'gender'
interface ActiveChip {
  key: string
  kind: ChipKind
  value: string
  label: string
}

const TYPE_LABEL: Record<string, string> = {
  live: 'Live',
  series: t('user.screens.calendar.chip.series'),
  one_on_one: t('user.screens.calendar.chip.personal'),
  replay: t('user.screens.calendar.chip.bookings'),
}

// The topics the filter offers (FE-383), for the chips' names.
const { asked: topicsAsked, list: topicList, loaded: topicsLoaded } = useTopics()

// A topic picked and hidden since would narrow the week with no chip to take it
// off by: it leaves the filter once the list answers without it. (Where the
// instance stopped asking for topics the store leaves them out of the week.)
watch(
  [topicsAsked, topicsLoaded, topicList, () => store.filters.topic],
  () => {
    const picked = store.filters.topic
    if (!picked || !topicsAsked.value || !topicsLoaded.value) return
    const offered = new Set(topicList.value.map((topic) => topic.id))
    const kept = picked.filter((id) => offered.has(id))
    if (kept.length === picked.length) return
    void store.applyFilters({ ...store.filters, topic: kept.length ? kept : undefined })
  },
  { immediate: true },
)

const activeChips = computed<ActiveChip[]>(() => {
  const f = store.filters
  const chips: ActiveChip[] = []

  for (const topic of topicList.value) {
    if (f.topic?.includes(topic.id)) {
      chips.push({ key: `top:${topic.id}`, kind: 'topic', value: topic.id, label: topic.label })
    }
  }
  for (const v of f.direction ?? []) {
    chips.push({ key: `dir:${v}`, kind: 'direction', value: v, label: directionLabel(v) })
  }
  for (const v of (isDifficultyShown() && f.difficulty) || []) {
    chips.push({ key: `dif:${v}`, kind: 'difficulty', value: v, label: DIFFICULTY_LABEL[v] })
  }
  for (const v of f.practice_type ?? []) {
    chips.push({ key: `typ:${v}`, kind: 'practice_type', value: v, label: TYPE_LABEL[v] ?? v })
  }
  if (f.duration_bucket) {
    chips.push({
      key: `dur:${f.duration_bucket}`,
      kind: 'duration_bucket',
      value: f.duration_bucket,
      label: durationBucketLabel(
        f.duration_bucket,
        settings.value.practice_duration_long_min_minutes,
      ),
    })
  }
  if (f.time_of_day) {
    chips.push({
      key: `tod:${f.time_of_day}`,
      kind: 'time_of_day',
      value: f.time_of_day,
      label: TIME_OF_DAY_LABEL[f.time_of_day],
    })
  }
  for (const v of f.language ?? []) {
    chips.push({ key: `lang:${v}`, kind: 'language', value: v, label: practiceLanguageName(v) })
  }
  // Hidden with its group where the instance hides genders (FE-488): the
  // store does not send it either.
  if (settings.value.master_gender_enabled && f.gender) {
    chips.push({
      key: `gen:${f.gender}`,
      kind: 'gender',
      value: f.gender,
      label: t(`filters.genderChips.${f.gender}`),
    })
  }
  // Style chips are intentionally NOT shown in the active-filter row: the
  // direction chip already represents the selection, and listing every style
  // (often 3-5, in transliterated names) is visual clutter. Styles stay
  // editable inside the filter modal. Removing the direction clears them.

  return chips
})

/** Remove a single active filter and reload the week. */
function removeChip(chip: ActiveChip): void {
  const f = store.filters
  const next: CalendarFacetFilters = {
    topic: f.topic ? [...f.topic] : undefined,
    direction: f.direction ? [...f.direction] : undefined,
    difficulty: f.difficulty ? [...f.difficulty] : undefined,
    practice_type: f.practice_type ? [...f.practice_type] : undefined,
    style: f.style ? [...f.style] : undefined,
    duration_bucket: f.duration_bucket,
    time_of_day: f.time_of_day,
    language: f.language ? [...f.language] : undefined,
    gender: f.gender,
  }

  switch (chip.kind) {
    case 'topic':
      next.topic = (next.topic ?? []).filter((v) => v !== chip.value)
      if (next.topic.length === 0) next.topic = undefined
      break
    case 'direction':
      next.direction = (next.direction ?? []).filter((v) => v !== chip.value)
      if (next.direction.length === 0) {
        next.direction = undefined
        // Styles belong to a direction; with no direction left they would be
        // orphaned (a style filter without its direction). Clear them too.
        next.style = undefined
      }
      break
    case 'difficulty':
      next.difficulty = (next.difficulty ?? []).filter((v) => v !== chip.value)
      if (next.difficulty.length === 0) next.difficulty = undefined
      break
    case 'practice_type':
      next.practice_type = (next.practice_type ?? []).filter((v) => v !== chip.value)
      if (next.practice_type.length === 0) next.practice_type = undefined
      break
    case 'duration_bucket':
      next.duration_bucket = undefined
      break
    case 'time_of_day':
      next.time_of_day = undefined
      break
    case 'language':
      next.language = (next.language ?? []).filter((v) => v !== chip.value)
      if (next.language.length === 0) next.language = undefined
      break
    case 'gender':
      next.gender = undefined
      break
    case 'style':
      // F-8: remove exactly ONE style value (multi-select).
      next.style = (next.style ?? []).filter((v) => v !== chip.value)
      if (next.style.length === 0) next.style = undefined
      break
  }

  void store.applyFilters(next)
}

function goToDetail(id: string): void {
  void router.push({ name: 'practice-detail', params: { id } })
}

// The tab calendar is kept alive (TabRouterView): back on the tab, the week
// on screen revalidates quietly if stale (same key -> no skeleton). The first
// call is the mount itself; stacked calendars are never kept.
let activations = 0
onActivated(() => {
  if (activations++ === 0 || masterMode.value || schoolMode.value) return
  store.init()
  void week.refresh()
})
</script>

<style scoped>
.calendar {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* Master mode: back control + title share the island's heading row. */
.calendar__heading-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}

.calendar__back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-primary);
  padding: 0;
  border: none;
  cursor: pointer;
}

.calendar__heading {
  font-family: var(--font-body);
  /* Figma 2266:2307: the heading is 18px (text-base), not text-lg. */
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

/* Title + week strip wrapper. */
.calendar__island {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* Floating island variant (G-1): teleported into MobileLayout's ISLAND LAYER
   (see the <Teleport> above) -- NOT inside __main, so the route's headerless
   clearance (main's padding) never reaches it. The island carries its own
   top offset, and the offset's SOURCE is the shared token -- same as VHeader's
   island and the diary's header row: one knob (--velo-fog-headerless-top)
   moves every screen's top together. The hand-rolled calc(space-3 + 20px)
   that used to live here was the same 34px by VALUE but a separate SOURCE --
   which is why the calendar alone didn't move when the token dropped to 20.
   The date-nav cluster (title + week strip) catches taps as a unit while the
   practice list scrolls under it. */
.calendar__island--floating {
  gap: var(--space-3);
  padding: var(--velo-fog-headerless-top) var(--velo-rail-pad-x) var(--space-3);
  pointer-events: auto;
}

/* -- Selector -- */
.calendar__selector {
  display: flex;
}

.calendar__select-pill {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--velo-size-50);
  background: var(--velo-picker-bg);
  border: 1px solid var(--velo-control-border);
  border-radius: var(--radius-full);
  transition: opacity var(--transition-fast);
}

.calendar__select-pill:hover {
  opacity: 0.92;
}

/* Two sibling buttons share the pill: the label expands, the funnel filters. */
.calendar__select-expand {
  flex: 1;
  align-self: stretch;
  display: flex;
  align-items: center;
  /* [FE-300] The label is indented by the skin's rail padding, as the design draws it (the
     core's rail is 24px, so there it is what it always was). */
  padding: 0 var(--space-3) 0 var(--velo-rail-pad-x);
  background: transparent;
  border: 0;
  border-radius: var(--radius-full);
  cursor: pointer;
  text-align: left;
}

/* [FE-300] The size, weight and line height come from the Heading role (.velo-type-heading). */
.calendar__select-label {
  font-family: var(--font-body);
  color: var(--velo-picker-fg);
}

.calendar__funnel {
  align-self: stretch;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 var(--space-5) 0 var(--space-3);
  color: var(--velo-picker-fg);
  background: transparent;
  border: 0;
  border-radius: var(--radius-full);
  cursor: pointer;
}

.calendar__expanded {
  flex: 1;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.calendar__chips {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.calendar__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border: none;
  border-radius: var(--radius-full);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  cursor: pointer;
  transition: opacity var(--transition-fast);
  white-space: nowrap;
}

.calendar__chip:hover {
  opacity: 0.85;
}

.calendar__chip--on {
  background: var(--velo-primary);
  color: var(--velo-white);
}

.calendar__chip--all {
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-secondary);
}

.calendar__chips-empty {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  align-self: center;
}

.calendar__collapse {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--velo-text-secondary);
  cursor: pointer;
}

/* [FE-300] The empty (and error) state sits 25 under the pill, as in the design: the kit's own
   top padding is dropped and the 16 of the column gap is topped up to 25. The doubled class
   beats the kit's padding whatever the CSS order. */
.calendar__empty.v-empty {
  padding-top: 0;
  margin-top: calc(var(--velo-gap-25) - var(--space-4));
}

/* -- Day list -- */
.calendar__date-header {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: var(--space-2) 0 var(--space-1);
}

.calendar__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.calendar__loader {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
