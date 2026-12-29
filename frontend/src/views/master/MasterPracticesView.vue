<!--
  VELO Frontend -- MasterPracticesView (Phase-3 Master DS)

  Master's own practice list. masterStatusGuard; rendered inside MasterShell.

  Tabs (VSegment):
    - upcoming (i18n:masterScreens.masterPractices.tab.upcoming) --
      draft + scheduled + live  (asc by scheduled_at), shown one DAY at a
      time: the day strip below the tabs picks the day (FE-302, below)
    - past (i18n:masterScreens.masterPractices.tab.past) --
      completed ONLY            (desc by scheduled_at)
    Cancelled practices appear in NEITHER tab — a cancelled practice did not
    happen, so it is hidden from the list (server-side data is untouched;
    operator 2026-06-25).

  Day strip (FE-302, upcoming tab only): the shared WeekStrip -- five day
  pills plus the stationary month chip, dragged sideways, a dot under a day
  that holds a practice. The selected day (default: today) filters the list.
  The month chip opens the month view (MonthSheet, FE-402): the same dots over
  a month, pages loaded on until they reach its end while it is open.
  `GET /masters/me/practices` has no date filter, so the day is filtered HERE,
  on the pages already loaded; the next pages load on their own until the
  loaded ones reach past the selected day and the five visible pills, so a day
  never reads empty only because its practices are on a page not yet asked
  for. A practice sits under its day in ITS OWN timezone -- the date its card
  shows -- and one whose day has already passed (a draft the master has not
  published or deleted, say) sits under today, so it stays reachable. A page
  that fails to load leaves the day with an error and «Retry», not "no
  practices". The selected day rides the URL (?day=, like ?tab=) so a
  back-navigation restores it.

  Card (operator SVG 2026-06-11):
    - direction icon + title + "date, time • N min"
    - meta row: participants / check-ins / "Regular" (i18n:practice.regular,
      series)
    - past: rating-distribution badges INSIDE the card

  Data reality (Q4=A):
    REAL  -- participants, date/time/duration, practice icon; check-in count
             (checkin_count / max, owner-only -- E12 swap, PROMPT №419: was
             insights.checkins mood tally, now distinct PRE check-ins, see
             practiceCardMeta.ts) + rating distribution (insights.feedbacks,
             reused from the insights cache like AnalyticsView, PAST tab only).
             Also REAL (practiceCardMeta.ts): recurrence days from
             recurrence_days ("Regular" i18n:practice.regular only for a
             series without a day list) and the remaining-sessions line
             (i18n:practice.remainingSessions) from total_sessions /
             completed_sessions.
    NOT SHOWN -- attended/no-show counts: no aggregate field, so the card
             renders nothing for them (no placeholder).
-->

<template>
  <div class="master-practices">
    <!-- Header -->
    <VHeader :title="t('masterScreens.masterPractices.title')">
      <template #action>
        <!-- At a computer (FE-429) the console's own way: a button with its label,
             right of the title, not a round "+". -->
        <VButton v-if="web" size="sm" @click="goNew">
          <IconPlusFilled :size="16" />
          {{ t('masterScreens.masterPractices.createAria') }}
        </VButton>
        <button
          v-else
          class="master-practices__add-btn"
          :aria-label="t('masterScreens.masterPractices.createAria')"
          @click="goNew"
        >
          <IconPlus :size="22" />
        </button>
      </template>
    </VHeader>

    <!-- Tabs — unified track+thumb segmented control (one solid block, two
         switches inside), the shared master idiom. Counts removed per operator. -->
    <div class="master-practices__tabs">
      <VSegmentTrack v-model="activeTab" :options="tabOptions" variant="tabs" />
    </div>

    <!-- Day strip (FE-302): upcoming only -- a past practice has no day ahead. -->
    <WeekStrip
      v-if="activeTab === 'upcoming'"
      class="master-practices__strip"
      :days="strip.days.value"
      :selected-date="strip.selectedDate.value"
      :days-with-practices="daysWithPractices"
      :local-date-key="localDateKey"
      :max-back-days="strip.maxBackDays.value"
      @select-day="strip.selectDay"
      @shift-days="strip.shiftDays"
      @open-month="monthShown = $event"
    />

    <!-- The month view of the strip (FE-402) -->
    <MonthSheet
      :open="monthShown !== null"
      :month="monthShown ?? strip.selectedDate.value.slice(0, 7)"
      :selected-date="strip.selectedDate.value"
      :min-date="strip.todayKey.value"
      :marked-days="daysWithPractices"
      :loading="monthUncovered"
      :error="monthError"
      @update:month="monthShown = $event"
      @retry="retryMonth"
      @select="strip.showDay"
      @close="monthShown = null"
    />

    <!-- Loading -->
    <div v-if="currentLoading" class="master-practices__loader">
      <VLoader size="lg" />
    </div>

    <!-- Error (INITIAL load only -- a failed page-N is toasted by onLoadMore and
         must not replace the pages already on screen; mirrors the loading rung
         above and MyBookingsView.vue:28) -->
    <div v-else-if="currentError" class="master-practices__content">
      <VEmptyState
        icon="warning"
        :title="t('masterScreens.masterPractices.loadFailed')"
        :description="currentError"
      >
        <VButton size="sm" variant="outline" @click="retryCurrent">
          {{ t('common.retry') }}
        </VButton>
      </VEmptyState>
    </div>

    <!-- List -->
    <div v-else class="master-practices__content">
      <!-- ===================== Upcoming ===================== -->
      <template v-if="activeTab === 'upcoming'">
        <template v-if="dayPractices.length > 0">
          <article
            v-for="p in dayPractices"
            :key="p.id"
            class="mp-card mp-card--clickable"
            role="button"
            :tabindex="0"
            @click="goDetail(p.id)"
            @keydown.enter.space.prevent="goDetail(p.id)"
          >
            <div class="mp-card__head">
              <span class="mp-card__icon"><component :is="practiceIconFor(p)" :size="46" /></span>
              <div class="mp-card__titles">
                <div class="mp-card__title">{{ p.title }}</div>
                <div class="mp-card__sub">
                  {{ whenLabel(p) }}, {{ formatTime(p.scheduled_at, p.timezone) }} •
                  {{ p.duration_minutes }} {{ t('masterScreens.masterPractices.durationMin') }}
                </div>
              </div>
            </div>
            <div class="mp-card__meta">
              <!-- FE-192: a draft stays in this list after its date has passed
                   (it sits under today); the mark tells it from a published one.
                   This tab holds draft/scheduled/live, so only a draft gets one. -->
              <VBadge v-if="statusBadge(p)" :variant="statusBadge(p)!.variant">{{
                statusBadge(p)!.label
              }}</VBadge>
              <span class="mp-stat"><IconGroup :size="16" /> {{ participantsLabel(p) }}</span>
              <span v-if="checkinLabel(p)" class="mp-stat"
                ><IconCheckin :size="16" /> {{ checkinLabel(p) }}</span
              >
              <span v-if="recurrenceLabel(p)" class="mp-stat"
                ><IconRepeat :size="16" /> {{ recurrenceLabel(p) }}</span
              >
            </div>
            <div v-if="remainingSessionsLabel(p)" class="mp-card__meta mp-card__meta--row2">
              <span class="mp-stat"
                ><IconHourglass :size="16" /> {{ remainingSessionsLabel(p) }}</span
              >
            </div>
            <!-- Review P2 / GT P5: the list card marks an unreachable school
                 audience too -- not only the detail view the master may never
                 open. BE-74: a statement, not a control. A flagged practice
                 always belongs to a school, whose audience is read-only on
                 the edit screen, so there is no edit to jump into; a tap on
                 the mark is a tap on the card. -->
            <div v-if="p.audience_unavailable" class="mp-card__meta mp-card__meta--row2">
              <span class="mp-stat mp-stat--warn">
                <IconWarning :size="16" />
                {{ t('masterScreens.masterPractices.schoolUnavailable') }}
              </span>
            </div>
          </article>
        </template>
        <!-- The day's practices are on a page not loaded yet: not "empty". -->
        <div v-else-if="coverPending" class="master-practices__loader">
          <VLoader size="lg" />
        </div>
        <!-- A page for the day failed: not "no practices" -- the day is unknown. -->
        <VEmptyState
          v-else-if="coverError !== null"
          icon="warning"
          :title="t('masterScreens.masterPractices.upcoming.dayFailed.title')"
          :description="coverError"
        >
          <VButton size="sm" variant="outline" @click="retryStripPages">
            {{ t('common.retry') }}
          </VButton>
        </VEmptyState>
        <!-- At a computer (FE-429) the empty list's «Create» is the one thing to do on the
             screen: the primary button, not the pale glass one that reads as switched off. -->
        <VEmptyState
          v-else-if="upcomingPractices.length > 0"
          icon="calendar"
          :title="t('masterScreens.masterPractices.upcoming.emptyDay.title')"
          :description="t('masterScreens.masterPractices.upcoming.emptyDay.text')"
        >
          <VButton size="sm" :variant="web ? 'primary' : 'outline'" @click="goNew">{{
            t('masterScreens.masterPractices.createCta')
          }}</VButton>
        </VEmptyState>
        <VEmptyState
          v-else
          icon="calendar"
          :title="t('masterScreens.masterPractices.upcoming.empty.title')"
          :description="t('masterScreens.masterPractices.upcoming.empty.text')"
        >
          <VButton size="sm" :variant="web ? 'primary' : 'outline'" @click="goNew">{{
            t('masterScreens.masterPractices.createCta')
          }}</VButton>
        </VEmptyState>
      </template>

      <!-- ===================== Past ===================== -->
      <template v-else>
        <template v-if="pastPractices.length > 0">
          <article
            v-for="p in pastPractices"
            :key="p.id"
            class="mp-card mp-card--clickable"
            role="button"
            :tabindex="0"
            @click="goDetail(p.id)"
            @keydown.enter.space.prevent="goDetail(p.id)"
          >
            <div class="mp-card__head">
              <span class="mp-card__icon"><component :is="practiceIconFor(p)" :size="46" /></span>
              <div class="mp-card__titles">
                <div class="mp-card__title">{{ p.title }}</div>
                <!-- Date • participant count (operator SVG "1 Analytics (reviews) 2").
                     The ✓/✗ presence row is removed — attendance lives on the
                     attendance screen (i18n:masterScreens.masterPracticeDetail.sections.attendance)
                     / the practice detail (operator PL-E1). -->
                <div class="mp-card__sub">{{ whenLabel(p) }} • {{ participantsCount(p) }}</div>
              </div>
            </div>
            <!-- Rating distribution (REAL, anonymous insights — eager-loaded). -->
            <VRatingBadges
              v-for="(pcts, row) in ratingRows(p.id)"
              :key="row"
              class="mp-card__rbadges"
              :pcts="pcts"
            />
          </article>
        </template>
        <VEmptyState
          v-else
          icon="list"
          :title="t('masterScreens.masterPractices.past.empty.title')"
          :description="t('masterScreens.masterPractices.past.empty.text')"
        />
      </template>

      <!-- Load more: the past tab only -- the upcoming one loads its own pages
           as the day strip reaches for them. -->
      <div v-if="pastHasMore" class="master-practices__load-more">
        <VButton variant="ghost" block :loading="pastFetching" @click="onLoadMore">
          {{ t('common.showMore') }}
        </VButton>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted, onScopeDispose, watch } from 'vue'
import { useNow } from '@/composables/useNow'
import { masterWebFrame } from '@/utils/masterWeb'
import { useDayStrip } from '@/composables/useDayStrip'
import { useRoute, useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import WeekStrip from '@/components/shared/WeekStrip.vue'
import MonthSheet from '@/components/shared/MonthSheet.vue'
import {
  VBadge,
  VButton,
  VLoader,
  VEmptyState,
  VSegmentTrack,
  VRatingBadges,
} from '@/components/ui'
import {
  IconPlus,
  IconPlusFilled,
  IconGroup,
  IconCheckin,
  IconRepeat,
  IconHourglass,
  IconWarning,
} from '@/components/icons'
import { useMyPractices } from '@/composables/queries/master'
import { extractApiError } from '@/composables/useApiError'
import { usePracticeInsights } from '@/composables/queries/diary'
import { useToast } from '@/composables/useToast'
import { practiceIconFor } from '@/utils/displayHelpers'
import { zonePercents, zoneTotal, type MoodScaleKey } from '@/utils/moodScale'
import { checkinLabel, recurrenceLabel, remainingSessionsLabel } from '@/utils/practiceCardMeta'
import { relativeDayCode, formatShortDate, formatTime, dayKeyOf } from '@/utils/format'
import { localDateKey } from '@/stores/calendar'
import { clampToToday, shiftDayKey } from '@/utils/dayKeys'
import { daysInMonth } from '@/utils/calendarMath'
import {
  masterPracticeBadge,
  practiceHasEnded,
  type PracticeStatusBadge,
} from '@/utils/practiceStatus'
import type { PracticeResponse } from '@/api/types'

const route = useRoute()
const router = useRouter()
// The computer workplace (its menu does the bell, the log out and the back; FE-429); set by
// MasterWorkplace, so it follows the window. The ref itself: a lazy screen adds no new symbol
// to the startup chunk's exports (the startup JS is at its ceiling).
const web = masterWebFrame
const toast = useToast()
// Practices' insights in the Colada cache, shared with Analytics / the
// practice screen -- often warm (composables/queries/diary.ts).
const insightsCache = usePracticeInsights()

// Active tab is mirrored in the URL query (?tab=past) so that returning from a
// practice detail via router.back() restores the tab the user left from
// (otherwise a fresh mount always reset to the upcoming tab
// i18n:masterScreens.masterPractices.tab.upcoming).
const activeTab = ref<'upcoming' | 'past'>(route.query.tab === 'past' ? 'past' : 'upcoming')

// T22-3/T22-5 (PROMPT №561): the server now owns both the filter AND the
// ordering per bucket (nearest-first for upcoming, most-recent-first for
// past) -- no client-side filter/sort left to hide the next ordering bug.
//
// A4 V5 (PROMPT №571): the upcoming list is cached (queries/master.ts) --
// but the backend transitions a practice scheduled/live -> completed BY WALL
// CLOCK (the autofinalize worker, practices/service.py's state machine), not
// on request. Without a local time check, a class that ended five minutes ago
// stays rendered under t('masterScreens.masterPractices.tab.upcoming') until
// the list is asked again (a change of a practice, the staleness window, a
// hard reload). Mirrors MasterDashboardView's own 60s clock + practiceHasEnded
// filter (nearestPractices) exactly -- same fix, same idiom, applied to
// the full list instead of the dashboard's top-2 preview. Draft is
// deliberately EXCLUDED from this filter (unlike Dashboard's narrower
// widget): a draft's scheduled_at can be stale from the moment it was
// created and still legitimately belongs in t('masterScreens.masterPractices.tab.upcoming') until the
// master publishes or deletes it -- it is not something the clock auto-
// finalizes away.
const now = useNow(60_000)

// The day strip (FE-302). Opens on the day the URL names (?day=, a back-
// navigation from a practice), else on today.
const strip = useDayStrip(now, typeof route.query.day === 'string' ? route.query.day : null)

// Each tab's list loads when the tab is shown (T22-3/T22-5): the past one is
// never asked for until the master opens it.
const upcoming = useMyPractices('upcoming', { enabled: () => activeTab.value === 'upcoming' })
const past = useMyPractices('past', { enabled: () => activeTab.value === 'past' })

/** The status mark of an upcoming card (utils/practiceStatus, the master's single source). */
function statusBadge(p: PracticeResponse): PracticeStatusBadge | null {
  return masterPracticeBadge(p.status)
}

const upcomingPractices = computed(() =>
  upcoming.practices.value.filter(
    (p) => !((p.status === 'scheduled' || p.status === 'live') && practiceHasEnded(p, now.value)),
  ),
)

// -- Upcoming, by day (FE-302) ---------------------------------------------------

/**
 * The strip day a practice sits under: its calendar day in ITS OWN timezone --
 * the date its card shows -- and never before today. A practice whose day has
 * passed but which is still listed (a draft keeps its date until it is published
 * or deleted) would otherwise hang on a day the strip cannot select, out of the
 * master's reach.
 */
function dayKeyFor(p: PracticeResponse): string {
  return clampToToday(dayKeyOf(p.scheduled_at, p.timezone), strip.todayKey.value)
}

// Server order (nearest first) is kept inside each day.
const practicesByDay = computed(() => {
  const byDay = new Map<string, PracticeResponse[]>()
  for (const p of upcomingPractices.value) {
    const key = dayKeyFor(p)
    const day = byDay.get(key)
    if (day) day.push(p)
    else byDay.set(key, [p])
  }
  return byDay
})
const daysWithPractices = computed(() => new Set(practicesByDay.value.keys()))
const dayPractices = computed(() => practicesByDay.value.get(strip.selectedDate.value) ?? [])

// -- Past: completed ONLY, most-recent first -- server-side now (T22-5). --
const pastPractices = computed(() => past.practices.value)

// Tab-aware state: the list the current tab shows. Loading / error are the
// INITIAL load's only (nothing to show yet): a failed page-N is toasted by
// onLoadMore and must not replace the pages already on screen (MyBookingsView).
const current = computed(() => (activeTab.value === 'past' ? past : upcoming))
const currentLoading = computed(() => current.value.loading.value)
const currentError = computed(() =>
  current.value.failed.value
    ? extractApiError(current.value.error.value, t('common.checkConnection'))
    : null,
)
// The past tab's own "show more" (the upcoming tab loads its pages by itself).
const pastFetching = computed(() => past.fetching.value)
const pastHasMore = computed(() => activeTab.value === 'past' && past.hasMore.value)

/** The error state's retry: ask the current tab's list again. */
function retryCurrent(): void {
  void current.value.refetch()
}

const tabOptions = [
  { value: 'upcoming' as const, label: t('masterScreens.masterPractices.tab.upcoming') },
  { value: 'past' as const, label: t('masterScreens.masterPractices.tab.past') },
]

// -- Card subtitle helpers --------------------------------------------------

/** Relative t('masterScreens.masterPractices.today')/t('masterScreens.masterPractices.tomorrow'), else compact t('masterScreens.masterPractices.dateExample') (timezone-safe). */
function whenLabel(p: PracticeResponse): string {
  // tz-i18n §3.1 item 2: branch on the day CODE, never on rendered labels.
  const code = relativeDayCode(p.scheduled_at, p.timezone)
  if (code === 'today') return t('common.today')
  if (code === 'tomorrow') return t('common.tomorrow')
  return formatShortDate(p.scheduled_at, p.timezone)
}

function participantsLabel(p: PracticeResponse): string {
  return p.max_participants != null
    ? `${p.current_participants}/${p.max_participants}`
    : `${p.current_participants}`
}

/** The participants line (i18n:masterScreens.masterPractices.participantsLine)
 *  with Russian plural agreement — past-card sub-line (PL-E1). */
function participantsCount(p: PracticeResponse): string {
  return t('masterScreens.masterPractices.participantsLine', p.current_participants)
}

// -- Insights-derived (REAL) ------------------------------------------------

function totalFeedbacks(id: string): number {
  const i = insightsCache.get(id)
  return i ? zoneTotal(i.feedbacks) : 0
}

// checkinLabel / recurrenceLabel / remainingSessionsLabel moved to
// utils/practiceCardMeta (shared with the master dashboard card — DB-2).

/** The card's rating badges: one entry once feedback is cached, none before. A
 *  `v-for` source, so the template gets the data narrowed, without a cast. */
function ratingRows(id: string): Record<MoodScaleKey, number>[] {
  const insights = insightsCache.get(id)
  return insights && totalFeedbacks(id) > 0 ? [zonePercents(insights.feedbacks)] : []
}

/** Eager-load insights for the visible tab (idempotent: cached ids are skipped).
 *  E12 swap (PROMPT №419): the t('masterScreens.masterPractices.tab.upcoming') tab's check-in badge now reads
 *  checkin_count straight off the practice, not insights -- so insights are
 *  only fetched for t('masterScreens.masterPractices.tab.past') (rating badges). Upcoming skips the round-trip
 *  entirely. */
function loadTabInsights(): Promise<void[]> {
  if (activeTab.value !== 'past') return Promise.resolve([])
  return Promise.all(pastPractices.value.map((p) => insightsCache.load(p.id)))
}

/** Eager-load insights for the visible tab. Bounded to the currently-loaded page;
 *  idempotent. */
async function loadTabData(): Promise<void> {
  await loadTabInsights()
}

// -- Navigation -------------------------------------------------------------

function goNew(): void {
  void router.push({ name: 'master-practice-new' })
}
function goDetail(id: string): void {
  void router.push({ name: 'master-practice-detail', params: { id } })
}

async function onLoadMore(): Promise<void> {
  try {
    await past.loadMore()
  } catch (e) {
    // A failed page-N keeps the list but would be SILENT without this. Toast
    // it, as the six admin lists do.
    toast.error(extractApiError(e, t('masterScreens.masterPractices.loadFailed')))
  }
  // The new page's rating badges: the pastPractices watch below.
}

// -- Pages the strip reaches for (FE-302) ------------------------------------------
//
// The day filter works on the pages already loaded, and the server sorts by
// scheduled_at (UTC) while a practice's day is read in its own timezone, so a
// loaded page proves a day complete only when it reaches this far past it.
const TZ_SLACK_DAYS = 2

/** The month the month sheet shows, 'YYYY-MM'; null while it is closed (FE-402). */
const monthShown = ref<string | null>(null)
const monthEndKey = computed(() => {
  const month = monthShown.value
  if (month === null) return null
  const days = daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)))
  return `${month}-${days}`
})

/** Day keys sort as dates: the latest of the selected day, the last visible pill
 *  and the end of the month on view. */
const wantedThrough = computed(() =>
  [strip.selectedDate.value, strip.visibleEndKey.value, monthEndKey.value ?? ''].reduce((a, b) =>
    a > b ? a : b,
  ),
)

/** True while the loaded pages do not yet reach past `dayKey`. */
function pagesMissingThrough(dayKey: string): boolean {
  const last = upcoming.practices.value.at(-1)
  if (!upcoming.hasMore.value || !last) return false
  return dayKeyFor(last) <= shiftDayKey(dayKey, TZ_SLACK_DAYS)
}

// A page of the loop below is on its way.
const pageInFlight = ref(false)
// An empty day waits for a page it needs instead of reading "no practices". Only
// the SELECTED day's need counts (the month sheet and the later pills ask for
// pages too), read live: a day may be picked while a page is on its way.
const coverPending = computed(
  () => pageInFlight.value && pagesMissingThrough(strip.selectedDate.value),
)
// The text of a page that failed while the selected day is still unknown (empty):
// the day shows it with «Retry» instead of "no practices".
const coverError = ref<string | null>(null)
// The text of the last page that failed, whatever the selected day holds: the
// month sheet needs it for a month the loaded pages do not reach the end of.
const pageError = ref<string | null>(null)
let covering = false
// The screen is gone: no more pages, no toast for one that was in flight.
let leaving = false
onScopeDispose(() => {
  leaving = true
})

/**
 * Checked before EVERY page, not only the first: the master may leave a long chain
 * of pages behind, by the tab or by the screen.
 */
function pagesStillWanted(): boolean {
  return !leaving && activeTab.value === 'upcoming' && pagesMissingThrough(wantedThrough.value)
}

async function loadPagesForStrip(): Promise<void> {
  // A request in flight: asked now, loadMore would join it and add nothing.
  // The watch below asks again when it settles.
  if (covering || upcoming.fetching.value) return
  covering = true
  coverError.value = null
  pageError.value = null
  try {
    while (pagesStillWanted()) {
      const loaded = upcoming.practices.value.length
      pageInFlight.value = true
      await upcoming.loadMore()
      // A page that adds nothing would ask again for ever.
      if (upcoming.practices.value.length === loaded) break
    }
  } catch (e) {
    if (leaving) return
    pageError.value = extractApiError(e, t('common.checkConnection'))
    // A day the loaded pages settle (it has practices, or they reach past it)
    // keeps what it shows and the master is told; an unknown day shows the error
    // and a way to retry.
    if (dayPractices.value.length === 0 && pagesMissingThrough(strip.selectedDate.value)) {
      coverError.value = extractApiError(e, t('common.checkConnection'))
    } else {
      toast.error(extractApiError(e, t('masterScreens.masterPractices.loadFailed')))
    }
  } finally {
    covering = false
    pageInFlight.value = false
  }
}

/** «Retry» of a day whose pages failed. */
function retryStripPages(): void {
  void loadPagesForStrip()
}

// -- The month sheet (FE-402) -------------------------------------------------

/** The loaded pages do not hold the whole month on view yet: its dots are not all in. */
const monthUncovered = computed(
  () =>
    monthEndKey.value !== null &&
    (upcoming.loading.value || upcoming.failed.value || pagesMissingThrough(monthEndKey.value)),
)
const monthError = computed(() =>
  monthUncovered.value ? (currentError.value ?? pageError.value) : null,
)

/** «Retry» in the sheet: the list's first load, or the page that failed. */
function retryMonth(): void {
  if (currentError.value !== null) retryCurrent()
  else retryStripPages()
}

watch(
  [
    wantedThrough,
    strip.selectedDate,
    activeTab,
    () => upcoming.practices.value.length,
    () => upcoming.hasMore.value,
    () => upcoming.fetching.value,
  ],
  () => void loadPagesForStrip(),
)

// The selected day rides the URL like the tab; today is the default and stays out of it.
watch(strip.selectedDate, (day) => {
  const query = { ...route.query }
  if (day === strip.todayKey.value) delete query.day
  else query.day = day
  void router.replace({ query })
})

watch(activeTab, async (tab) => {
  // Persist the tab in the URL so a back-navigation from detail restores it.
  if (route.query.tab !== tab) {
    void router.replace({ query: { ...route.query, tab } })
  }
  await loadTabData()
})

// The rating badges follow the past list: its first page, a next page, a refetch.
watch(pastPractices, () => void loadTabData())

onMounted(() => {
  void loadTabData()
  void loadPagesForStrip()
})
</script>

<style scoped>
.master-practices {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

/* -- "+" add button (filled primary circle + white plus, operator SVG) -- */
.master-practices__add-btn {
  width: var(--velo-size-46);
  height: var(--velo-size-46);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--velo-white);
  background: var(--velo-primary);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  box-shadow: var(--velo-shadow-glow);
  transition: background-color var(--transition-fast);
}

.master-practices__add-btn:hover {
  background: var(--velo-primary-dark);
}

/* -- Tabs (F-5 rail sync: ride MobileLayout's 24px rail, no local h-padding) -- */
.master-practices__tabs {
  /* Top padding dropped so the tab block sits closer to the «+»/title header
     (operator 2026-06-25). The remaining header→tabs gap is MobileLayout's
     global island clearance (shared, untouched). Bottom keeps the gap to the
     first card. */
  padding: 0 0 var(--space-3);
  background: transparent;
}

/* -- Day strip (FE-302): 25 px (--velo-gap-25) above and below it. The 14 px under
   the tabs and over the list are already there (their padding), so the strip's own
   margin is the rest: the layout around it stays as it was. -- */
.master-practices__strip {
  margin: calc(var(--velo-gap-25) - var(--space-3)) 0;
}

/* -- Content -- */
.master-practices__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-12) 0;
}

.master-practices__content {
  flex: 1;
  padding: var(--space-3) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.master-practices__load-more {
  padding-top: var(--space-2);
}

/* ===== Practice card ===== */
.mp-card {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--velo-card-padding-x);
  display: flex;
  flex-direction: column;
}

/* Past cards are tappable → practice detail (R1=A). */
.mp-card--clickable {
  cursor: pointer;
  transition: transform var(--transition-fast);
}

.mp-card--clickable:active {
  transform: scale(0.99);
}

.mp-card__head {
  display: flex;
  align-items: center;
  gap: var(--velo-inset-12);
}

.mp-card__icon {
  flex-shrink: 0;
  color: var(--velo-text-primary);
  display: flex;
}

.mp-card__title {
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
  letter-spacing: 0.3px;
}

.mp-card__sub {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin-top: var(--velo-gap-3);
}

.mp-card__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
  margin-top: var(--space-3);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

/* Second meta row (the remaining-sessions line,
   i18n:practice.remainingSessions) sits tighter under the first and
   is centered in the card (operator 2026-06-25, Figma ref). */
.mp-card__meta--row2 {
  margin-top: var(--space-2);
  justify-content: center;
}

.mp-stat {
  display: inline-flex;
  align-items: center;
  gap: var(--velo-gap-6);
}

/* Review P2: the unreachable-school-audience warning inside a list card --
   peach attention pair (the same tokens the detail screen's banner uses).
   BE-74: a statement, not a control -- no pointer cursor of its own. */
.mp-stat--warn {
  color: var(--velo-peach-700);
}

.mp-stat :deep(svg) {
  opacity: 0.8;
}

/* Margin only — the five-zone badge row itself is the shared VRatingBadges
   component. */
.mp-card__rbadges {
  margin-top: var(--space-3);
}
</style>
