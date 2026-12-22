<!--
  VELO Frontend -- MasterDashboardView (Master DS rebuild 2026-06-11)

  Master dashboard, rebuilt to the approved design (operator SVG: zero / week /
  month / scroll). Rendered inside MasterShell (fog + tab bar from the shell).

  Structure (DS-first — every value is a --velo-* token / DS component). The
  screen is a .velo-stack of blocks (the Goodo grid, FE-301): 25 px between
  blocks, 15 px from a block's title to its content, 10 px between its items.
    - Header block (FE-301; owner decision 2.12: both skins): the screen title
      (i18n:masterScreens.masterDashboard.title) on the left and the
      notification bell on the right, ONE row; the period toggle (week /
      month / quarter) 15 px under it, as wide as the working area. (From
      2026-09-08 to FE-301 the toggle and the bell shared one row and the
      screen had no title.) The bell is the USER dashboard's recipe reused
      verbatim -- 44px disc + presence-only dot (FE-11 ruling: never a number;
      supersedes the T-26 count badge). Unread fetched alongside the stats
      row; tap -> 'master-inbox' (MasterInboxView.vue). No feed on the
      dashboard itself.
    - Figures block (FE-301): 2 VStatCard with optional delta trend (E7: the
      period toggle refetches GET /masters/me/stats?period=...) and the
      my-groups row under them, ONE block, 10 px apart. The quarter option
      (i18n:masterScreens.masterDashboard.period.quarter) went live with the
      backend's third calendar period (BE-28; FE-66).
    - The my-groups row (i18n:masterScreens.masterDashboard.myGroups,
      VMenuRow) -> master-groups (P2, PROMPT №591; was
      the my-students row -> master-students).
    - Zero state only: the create-first-practice CTA (VButton) -> create.
    - Nearest practices (i18n:masterScreens.masterDashboard.nearest): up to
      2 upcoming practice cards, each with
      "Edit" -> edit and "Check-ins" -> attendance.

  At the computer workplace (FE-432; the `web` flag, set by MasterWorkplace) the screen keeps its
  title row and swaps everything under it for MasterWebDashboard: the console's dashboard
  components (figure tiles, a card with a table of the nearest practices, the practice's actions
  in its row). This view stays the owner of the queries, the stats and the navigation and hands
  them down; the phone and Telegram draw the blocks below as before (`v-if="!web"`).

  No stubs left on this screen. The stats grid is real (E7 -- GET
  /masters/me/stats, week|month|quarter, the toggle refetches it); the
  practice-card meta -- check-ins (checkin_count), recurrence
  (recurrence_days) and the remaining-sessions line
  (i18n:practice.remainingSessions; total_sessions) -- is real
  (practiceCardMeta.ts) and rendered when the practice carries it (v-if);
  the AI summary is gone (owner pass below); the bell is real (T-26).

  [owner pass] The weekly-summary section (i18n:masterScreens.masterSummary.title;
  heading + VCard teaser ->
  master-summary) is REMOVED from the dashboard entirely -- no master-AI
  backend exists and the placeholder card carried no information. The
  master-summary route itself stays (reachable elsewhere); nothing else
  here changed.
-->

<template>
  <div class="master-dashboard velo-stack">
    <!-- Loading skeleton -->
    <template v-if="profileLoading">
      <div class="master-dashboard__skeleton">
        <VLoader size="lg" />
      </div>
    </template>

    <!-- A failed profile load is an error, not a dashboard that looks normal
         (FE-200). Only when no profile is held: a failed refetch keeps it. -->
    <VEmptyState
      v-else-if="profileRetryable"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="profileErrorText"
    >
      <VButton size="sm" variant="outline" @click="retryProfile">
        {{ t('common.retry') }}
      </VButton>
    </VEmptyState>

    <template v-else>
      <!-- ================================================================
           HEADER BLOCK (FE-301, the Goodo design): the screen title on the
           left and the notification bell on the right -- ONE row; the period
           toggle (week/month/quarter) under it, 15 px apart (.velo-block).
           The bell is the USER dashboard's recipe, reused verbatim: 44px
           primary disc, 17px glyph in a wrapper box, and the PRESENCE-ONLY
           coral dot -- the FE-11 "never a number" ruling now governs the
           master bell too, replacing the T-26 count badge.
           ================================================================ -->
      <div class="velo-block">
        <div class="master-dashboard__top-row">
          <h1 class="master-dashboard__title velo-type-heading">
            {{ t('masterScreens.masterDashboard.title') }}
          </h1>
          <!-- At a computer (FE-429) the menu beside the screen has «Notifications»:
               the bell would be a second door to the same place. -->
          <button
            v-if="!web"
            class="master-dashboard__bell"
            type="button"
            :aria-label="t('masterScreens.masterDashboard.notifications')"
            @click="onBell"
          >
            <span class="master-dashboard__bell-icon">
              <IconBellPlain :size="17" />
              <span v-if="unreadCount > 0" class="master-dashboard__bell-dot" aria-hidden="true" />
            </span>
          </button>
        </div>
        <div v-if="!web" class="master-dashboard__period">
          <VSegmentTrack
            v-model="period"
            :options="PERIOD_OPTIONS"
            variant="toggle"
            :aria-label="t('analytics.statsPeriod')"
          />
        </div>
      </div>

      <!-- The computer workplace (FE-432): the figures and the nearest practices as the console's
           dashboard writes them. Loaded on demand: a phone never fetches it. -->
      <MasterWebDashboard
        v-if="web"
        v-model:period="period"
        :period-options="PERIOD_OPTIONS"
        :stats="stats"
        :stats-failed="statsFailed"
        :stats-error="statsErrorText"
        :nearest="webNearest"
        :zoom="webZoom"
        @retry-stats="loadStats"
        @retry-upcoming="retryUpcoming"
        @retry-past="retryPast"
        @open-practice="openPractice"
        @check-ins="onCheckIns"
        @zoom="onZoom"
        @retry-zoom="onRetryZoom"
        @move-to-zoom="(p) => move.ask(p.id, 'choice')"
        @create-practice="onCreatePractice"
        @open-groups="onGroups"
      />

      <!-- ================================================================
           FIGURES BLOCK (FE-301): the 2 stat cards and the my-groups row are
           ONE block, 10 px apart (.velo-items). The cards narrow to equal
           halves of the working area (.velo-items--fill).
           ================================================================ -->
      <div v-if="!web" class="velo-items velo-items--column">
        <!-- Income card removed from the dashboard (operator tester-fix 2026-06-17). -->
        <!-- A failed read must not pass for a stat row of dashes: "—" reads as "still
             loading" (FE-257). -->
        <LoadErrorState
          v-if="statsFailed"
          :title="t('common.loadFailed')"
          :description="statsErrorText"
          @retry="loadStats"
        />
        <div v-else class="velo-items velo-items--fill">
          <VStatCard
            :value="practicesStat"
            :label="t('masterScreens.masterDashboard.statPractices')"
            :delta="practicesDelta"
            :delta-tone="practicesDeltaTone"
          />
          <VStatCard
            :value="participantsStat"
            :label="t('masterScreens.masterDashboard.statMembers')"
            :delta="participantsDelta"
            :delta-tone="participantsDeltaTone"
          />
        </div>

        <!-- MY GROUPS (P2, PROMPT №591 -- was the my-students row / master-students) -->
        <VMenuRow :label="t('masterScreens.masterDashboard.myGroups')" @click="onGroups">
          <template #icon><IconGroup :size="24" /></template>
        </VMenuRow>
      </div>

      <!-- ================================================================
           ZERO-STATE CTA
           ================================================================ -->
      <!-- Shown whenever there is no upcoming practice (not only brand-new
           masters) — operator tester-fix 2026-06-17; the "first" wording dropped. -->
      <VButton
        v-if="!web && nearestPractices.length === 0 && !upcomingRetryable"
        variant="primary"
        block
        @click="onCreatePractice"
      >
        {{ t('masterScreens.masterDashboard.createPractice') }}
      </VButton>

      <!-- ================================================================
           NEAREST PRACTICES BLOCK (FE-301): the title and what stands under it are
           ONE block -- 15 px from the title to the content (.velo-block), the
           practice cards 10 px apart (.velo-items). The title is hidden while the
           zero-state card waits for the past list (pastUnsettled).
           ================================================================ -->
      <div v-if="!web" class="velo-block">
        <h2 v-if="!pastUnsettled" class="velo-section-title">
          {{
            nearestPractices.length > 1
              ? t('masterScreens.masterDashboard.nearest')
              : t('masterScreens.masterDashboard.nearestOne')
          }}
        </h2>

        <template v-if="upcoming.loading.value">
          <div class="master-dashboard__loading-row">
            <VLoader size="sm" />
          </div>
        </template>

        <!-- A failed list is not "no practices" (FE-200): offering "create" here
             would invite a duplicate of what exists. -->
        <VEmptyState
          v-else-if="upcomingRetryable"
          icon="warning"
          :title="t('common.loadFailed')"
          :description="upcomingErrorText"
        >
          <VButton size="sm" variant="outline" @click="retryUpcoming">
            {{ t('common.retry') }}
          </VButton>
        </VEmptyState>

        <div v-else-if="nearestPractices.length > 0" class="velo-items velo-items--column">
          <div
            v-for="practice in nearestPractices"
            :key="practice.id"
            class="master-dashboard__practice-block velo-items velo-items--column"
          >
            <article
              class="master-dashboard__practice-card"
              role="button"
              tabindex="0"
              @click="openPractice(practice)"
              @keydown.enter.space.prevent="openPractice(practice)"
            >
              <div class="master-dashboard__practice-top">
                <span class="master-dashboard__practice-icon">
                  <component :is="practiceIconFor(practice)" :size="46" />
                </span>
                <div class="master-dashboard__practice-info">
                  <div class="master-dashboard__practice-title">{{ practice.title }}</div>
                  <div class="master-dashboard__practice-sub">{{ practiceWhen(practice) }}</div>
                </div>
              </div>
              <!-- Meta rows span the full card width BELOW the head (parity with
                   the practices screen's upcoming-tab reference card), so the
                   weekday list has
                   room and never wraps mid-word; icons match the list at :16 (DB-5). -->
              <div class="master-dashboard__practice-meta">
                <span class="master-dashboard__meta-item">
                  <IconGroup :size="16" />
                  {{ formatParticipants(practice.current_participants, practice.max_participants) }}
                </span>
                <span v-if="checkinLabel(practice)" class="master-dashboard__meta-item">
                  <IconCheckin :size="16" /> {{ checkinLabel(practice) }}
                </span>
                <span v-if="recurrenceLabel(practice)" class="master-dashboard__meta-item">
                  <IconRepeat :size="16" /> {{ recurrenceLabel(practice) }}
                </span>
              </div>
              <div
                v-if="remainingSessionsLabel(practice)"
                class="master-dashboard__practice-meta master-dashboard__practice-meta--row2"
              >
                <span class="master-dashboard__meta-item">
                  <IconHourglass :size="16" /> {{ remainingSessionsLabel(practice) }}
                </span>
              </div>
            </article>
            <!-- Like the user dashboard: left = Zoom, right = Check-ins.
                 Edit/delete moved to the practice screen, reached by tapping
                 the card (openPractice).
                 PROMPT №565 (T23-1), owner decision: ONE «Zoom» button, and
                 for the master's own practice it STARTS the meeting as host.
                 Standalone F4: it does so inside VELO -- it opens the master's
                 practice screen, which starts the Meeting SDK as host (a ZAK
                 from the server, sdk-join). No Zoom link is opened anywhere. -->
            <div class="master-dashboard__practice-actions">
              <!-- A4 V2 (PROMPT №572): create_failed replaces "Zoom" with
                   the retry label (i18n:common.retry) -- before this, a
                   permanently-failed meeting
                   showed the SAME disabled "Zoom" button as one still being
                   created, with no way for the master to act on it. -->
              <VButton
                v-if="zoomEnabled && zoomStateFor(practice) === 'failed'"
                variant="primary"
                block
                :loading="retryingId === practice.id"
                :disabled="retryingId === practice.id"
                @click="onRetryZoom(practice)"
              >
                {{ t('common.retry') }}
              </VButton>
              <VButton
                v-else-if="zoomEnabled"
                variant="secondary"
                block
                :disabled="zoomStateFor(practice) !== 'ready'"
                @click="onZoom(practice)"
              >
                {{ zoomLabelFor(practice) }}
              </VButton>
              <VButton variant="primary" block @click="onCheckIns(practice)"> Check-ins </VButton>
            </div>
            <VBadge
              v-if="zoomEnabled && zoomStateFor(practice) === 'failed'"
              variant="error"
              class="master-dashboard__zoom-note"
            >
              {{ t('masterScreens.masterDashboard.zoomCreateFailed') }}
            </VBadge>
            <!-- FE-505: the call did not open -- the master need not wait for it. -->
            <template v-if="offersMove(practice)">
              <VBadge variant="warning" class="master-dashboard__zoom-note">
                {{ t('user.screens.meetCall.end.unavailable.title') }}
              </VBadge>
              <VButton variant="secondary" block @click="move.ask(practice.id, 'choice')">
                {{ t('user.screens.meetCall.move.action') }}
              </VButton>
            </template>
          </div>
        </div>

        <!-- "New master" says "no practice EVER", which only the past list can tell:
             until it answers, or when it failed, that is not known (FE-257). -->
        <div v-else-if="past.loading.value" class="master-dashboard__loading-row">
          <VLoader size="sm" />
        </div>
        <LoadErrorState
          v-else-if="pastRetryable"
          :title="t('common.loadFailed')"
          :description="pastErrorText"
          @retry="retryPast"
        />

        <template v-else>
          <VCard>
            <p class="master-dashboard__empty-text">
              {{
                isNewMaster
                  ? t('masterScreens.masterDashboard.emptyNewMaster')
                  : t('masterScreens.masterDashboard.emptyUpcoming')
              }}
            </p>
          </VCard>
        </template>
      </div>
    </template>
  </div>

  <MoveToZoomDialog :move="move" />

  <!-- Post-approval onboarding carousel — full-screen overlay above the shell
       (tab bar + header). Teleported to body to escape any ancestor transform
       (fog / bg-stabilizer) that would otherwise trap position:fixed. -->
  <Teleport to="body">
    <div
      v-if="showMasterOnboarding"
      ref="onboardingEl"
      class="master-onboarding-overlay"
      role="dialog"
      aria-modal="true"
      :aria-label="t('masterScreens.masterOnboarding.welcome.title')"
      tabindex="-1"
      :style="{ paddingTop: contentSafeTopCss }"
    >
      <MasterOnboardingView @done="onMasterOnboardingDone" />
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { activeHTMLElement } from '@/platform/dom'
import { ref, computed, defineAsyncComponent, nextTick, onMounted, watch } from 'vue'
import { useNow } from '@/composables/useNow'
import { useRouter } from 'vue-router'
import {
  VButton,
  VLoader,
  VStatCard,
  VCard,
  VMenuRow,
  VSegmentTrack,
  VBadge,
  VEmptyState,
} from '@/components/ui'
import {
  IconBellPlain,
  IconGroup,
  IconCheckin,
  IconRepeat,
  IconHourglass,
} from '@/components/icons'
import { useMasterStore } from '@/stores/master'
import { useMasterProfile, useMyPractices } from '@/composables/queries/master'
import { useMasterZoomEntry } from '@/composables/useMasterZoomEntry'
import MoveToZoomDialog from '@/components/shared/MoveToZoomDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { useSafeArea } from '@/composables/useSafeArea'
import MasterOnboardingView from '@/views/master/MasterOnboardingView.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { isMasterOnboardingCompleted, shouldShowMasterOnboarding } from '@/utils/masterOnboarding'
import { extractApiError } from '@/composables/useApiError'
import { formatCardDateTime, formatDuration, formatParticipants } from '@/utils/format'
import { practiceIconFor } from '@/utils/displayHelpers'
import { checkinLabel, recurrenceLabel, remainingSessionsLabel } from '@/utils/practiceCardMeta'
import { practiceHasEnded } from '@/utils/practiceStatus'
import { masterWebFrame } from '@/utils/masterWeb'
import type {
  MasterDashboardNearest,
  MasterDashboardRow,
} from '@/components/masterWeb/MasterWebDashboard.vue'
import { getMasterStats } from '@/api/masters'
import { listNotifications } from '@/api/notifications'
import { ApiResponseError } from '@/api/client'
import type { PracticeResponse, MasterStatsResponse } from '@/api/types'

// The computer workplace's dashboard (FE-432) is its own chunk: it holds the console's components,
// which only a computer draws. Not a static import, so a phone never fetches it.
const MasterWebDashboard = defineAsyncComponent(
  () => import('@/components/masterWeb/MasterWebDashboard.vue'),
)

const router = useRouter()
// The computer workplace (its menu does the bell, the log out and the back; FE-429); set by
// MasterWorkplace, so it follows the window. The ref itself: a lazy screen adds no new symbol
// to the startup chunk's exports (the startup JS is at its ceiling).
const web = masterWebFrame
const masterStore = useMasterStore()
// Skipped when the guard already loaded it this session.
const {
  profile: masterProfile,
  loading: profileLoading,
  failed: profileFailed,
  error: profileError,
  reload: reloadProfile,
} = useMasterProfile()
const profileErrorText = computed(() =>
  extractApiError(profileError.value, t('common.checkConnection')),
)
// A 403 is an answer, not a failure of the road (an admin walking /master/*, a
// master whose profile is not verified): asking again returns the same 403 and
// the screen keeps its pre-FE-200 look. Only a retryable failure gets the error.
const isForbidden = (e: unknown): boolean => e instanceof ApiResponseError && e.status === 403
const profileRetryable = computed(() => profileFailed.value && !isForbidden(profileError.value))
function retryProfile(): void {
  void reloadProfile()
}
const authStore = useAuthStore()
const { contentSafeTopCss } = useSafeArea()

// -- Period toggle. Drives the period-scoped stats row (E7). `quarter` went
//    live with the backend's third calendar period (BE-28; FE-66 unblocked the
//    segment -- before that the endpoint would 422 it). A failed read of any
//    period is the stats error state, never the previous period's figures under
//    the new label (i18n:masterScreens.masterDashboard.period.quarter). --
const period = ref<'week' | 'month' | 'quarter'>('week')
const PERIOD_OPTIONS: ReadonlyArray<{ value: 'week' | 'month' | 'quarter'; label: string }> = [
  { value: 'week', label: t('common.periodWeek') },
  { value: 'month', label: t('common.periodMonth') },
  { value: 'quarter', label: t('masterScreens.masterDashboard.period.quarter') },
]

// The master's own practices (queries/master.ts). FE-53: the practice cards
// are the one section whose numbers move by ANOTHER actor's hand (a
// student's booking bumps current_participants, their PRE check-in bumps
// checkin_count) and no push exists, so the upcoming list is asked again on
// EVERY mount, as loadStats() and loadUnreadCount() are. A failed refetch of
// this list keeps the cards already on screen (Colada keeps the data on error);
// a failed stats read, by contrast, is the error state (FE-257). Past only
// feeds the zero state's total: the staleness window is enough there.
const upcoming = useMyPractices('upcoming', { refetchOnMount: 'always' })
const past = useMyPractices('past')
const upcomingErrorText = computed(() =>
  extractApiError(upcoming.error.value, t('common.checkConnection')),
)
const upcomingRetryable = computed(
  () => upcoming.failed.value && !isForbidden(upcoming.error.value),
)
function retryUpcoming(): void {
  void upcoming.refetch()
}

const pastErrorText = computed(() => extractApiError(past.error.value, t('common.checkConnection')))
const pastRetryable = computed(() => past.failed.value && !isForbidden(past.error.value))
function retryPast(): void {
  void past.refetch()
}

// True for a brand-new master with no practices at all (zero state).
const isNewMaster = computed((): boolean => upcoming.total.value + past.total.value === 0)

// =========================================================================
// Stats (E7: GET /masters/me/stats?period). Both the practices stat
// (i18n:masterScreens.masterDashboard.statPractices) and the members stat
// (i18n:masterScreens.masterDashboard.statMembers)
// are period-scoped (D1); the toggle refetches. income_cents is returned but
// rendered on Finance/Analytics, not here (D2). "—" until the fetch resolves;
// a failed fetch is the error state with Retry (FE-257), never a row of dashes.
// =========================================================================
const stats = ref<MasterStatsResponse | null>(null)
const statsFailed = ref(false)
const statsErrorText = ref('')
// Only the newest request may write: an older reply landing late must neither
// show a period's figures under another period's label nor raise a stale error.
let statsRequestId = 0

async function loadStats(): Promise<void> {
  const requestId = ++statsRequestId
  statsFailed.value = false
  // The figures on hand belong to the period the master just left.
  stats.value = null
  try {
    const loaded = await getMasterStats(period.value)
    if (requestId === statsRequestId) stats.value = loaded
  } catch (e) {
    if (requestId === statsRequestId) {
      statsErrorText.value = extractApiError(e, t('common.checkConnection'))
      statsFailed.value = true
    }
  }
}

const practicesStat = computed((): string =>
  stats.value ? String(stats.value.practices_count) : '—',
)
const participantsStat = computed((): string =>
  stats.value ? String(stats.value.participants_count) : '—',
)

/** Signed percent string for a delta; '' (hidden) when null. */
function deltaStr(pct: number | null | undefined): string {
  if (pct == null) return ''
  const r = Math.round(pct)
  if (r === 0) return '0%'
  return `${r > 0 ? '+' : '−'}${Math.abs(r)}%`
}

// Owner 2026-10-01 (the fix stays client-side; the backend contract is
// untouched): on day 1 of a month/quarter the calendar grid honestly reads 0
// against a fully elapsed previous period and the chip shows "-100%" --
// arithmetic truth with zero information that reads as a broken dashboard.
// A zero current value can only be -100 (non-empty base) or null (empty one),
// so the chip is withheld until there is something to trend. Mirrors the
// backend's own S-1 "no baseline -> no percentage" rule on the display side.
function deltaChip(value: number, pct: number | null | undefined): string {
  return value === 0 ? '' : deltaStr(pct)
}
/** Tone: positive → up (teal), negative → down (rose, D5), zero/null → muted. */
function deltaTone(pct: number | null | undefined): 'up' | 'down' | 'muted' {
  if (pct == null || Math.round(pct) === 0) return 'muted'
  return pct > 0 ? 'up' : 'down'
}

const practicesDelta = computed((): string =>
  stats.value ? deltaChip(stats.value.practices_count, stats.value.practices_delta_pct) : '',
)
const participantsDelta = computed((): string =>
  stats.value ? deltaChip(stats.value.participants_count, stats.value.participants_delta_pct) : '',
)
const practicesDeltaTone = computed(() => deltaTone(stats.value?.practices_delta_pct))
const participantsDeltaTone = computed(() => deltaTone(stats.value?.participants_delta_pct))

// Refetch the stats row when the period toggle changes.
watch(period, () => {
  void loadStats()
})

// T-26 (PROMPT №704): a real count, fetched alongside the stats row
// (onMounted below). The comms `unread` field rides the SAME response as the
// item list -- no separate unread-count endpoint exists to call here (verified
// against comms app/api/inbox.py:163-171, T-26 recon №703). A failed fetch
// leaves this at 0 silently: the badge is a courtesy, same disposition as
// UserMessagesView.vue's per-thread badges, never a reason to break the
// dashboard.
const unreadCount = ref(0)

async function loadUnreadCount(): Promise<void> {
  const page = await listNotifications()
  unreadCount.value = page.unread
}

// =========================================================================
// Nearest upcoming practices (up to 2). Scheduled/live AND not yet ended;
// soonest first. Symmetric with the user dashboard's reactive 60s clock so a
// card drops off exactly when its practice ends.
// =========================================================================
const now = useNow(60_000)

// T22-3 (PROMPT №561): the upcoming list is already server-ordered nearest
// first (draft/scheduled/live) -- no client re-sort left to hide the next
// ordering bug. Draft and already-ended occurrences are filtered out of the
// (small, already-in-order) loaded window; a genuinely correct "nearest 2"
// no longer depends on how many pages happen to be loaded, the way the old
// single futures-first cursor did.
const nearestPractices = computed((): PracticeResponse[] =>
  upcoming.practices.value
    .filter(
      (p) => (p.status === 'scheduled' || p.status === 'live') && !practiceHasEnded(p, now.value),
    )
    .slice(0, 2),
)

/**
 * The zero-state card waits for the PAST list (FE-257). Its loader or error is
 * not about the nearest practices, so it stands without the "Nearest practice"
 * heading: under that heading it would read as a failure of the upcoming list.
 */
const pastUnsettled = computed(
  () =>
    !upcoming.loading.value &&
    !upcomingRetryable.value &&
    nearestPractices.value.length === 0 &&
    (past.loading.value || pastRetryable.value),
)

// t('masterScreens.masterDashboard.nextSession.example') — rendered in the practice's own timezone (the master
// set it), matching MasterPracticesView.
function practiceWhen(p: PracticeResponse): string {
  return `${formatCardDateTime(p.scheduled_at, p.timezone)} • ${formatDuration(p.duration_minutes)}`
}

// T-26 (PROMPT №704): the bell is no longer a stub -- it opens the real feed.
function onBell(): void {
  void router.push({ name: 'master-inbox' })
}
// -- Navigation (real routes) --
function onGroups(): void {
  void router.push({ name: 'master-groups' })
}
// Tap the card → the practice screen (edit/cancel/delete live there via «…»).
function openPractice(p: PracticeResponse): void {
  void router.push({ name: 'master-practice-detail', params: { id: p.id } })
}
// The practice's action buttons, shared by the phone's card and the workplace's table row.
function onCheckIns(p: PracticeResponse): void {
  void router.push({ name: 'master-attendance', params: { id: p.id } })
}
function onCreatePractice(): void {
  void router.push({ name: 'master-practice-new' })
}
// «Zoom» on a card (FE-413: shared with the practice screen). Every card here is
// the current master's OWN practice (the upcoming list is scoped server-side),
// which useMasterZoomEntry requires.
const {
  enabled: zoomEnabled,
  retryingId,
  stateFor: zoomStateFor,
  enter: onZoom,
  labelFor: zoomLabelFor,
  retry: onRetryZoom,
  offersMove,
  move,
} = useMasterZoomEntry()

// A row of the workplace's table: the practice and its two lines, written by the same helpers
// the phone's card reads (the component takes them finished, see MasterDashboardRow).
function webRow(practice: PracticeResponse): MasterDashboardRow {
  return {
    practice,
    meta: [recurrenceLabel(practice), remainingSessionsLabel(practice)]
      .filter((part): part is string => part !== null)
      .join(' · '),
    checkIns: checkinLabel(practice),
  }
}
// What the workplace's nearest-practices card shows, in the order the phone's block reads the
// same states: the upcoming list first (loading, failed, the cards), then the past list that
// decides which empty text is true (FE-257). A loader or an error of the past list stands
// without the heading (`pastUnsettled`), as on the phone.
const webNearest = computed((): MasterDashboardNearest => {
  if (upcoming.loading.value) return { kind: 'loading', titled: true }
  if (upcomingRetryable.value) {
    return { kind: 'failed', titled: true, text: upcomingErrorText.value, retry: 'upcoming' }
  }
  if (nearestPractices.value.length > 0) {
    return { kind: 'list', rows: nearestPractices.value.map(webRow) }
  }
  if (past.loading.value) return { kind: 'loading', titled: false }
  if (pastRetryable.value) {
    return { kind: 'failed', titled: false, text: pastErrorText.value, retry: 'past' }
  }
  return { kind: 'empty', newMaster: isNewMaster.value }
})
const webZoom = computed(() => ({
  enabled: zoomEnabled,
  retryingId: retryingId.value,
  stateFor: zoomStateFor,
  labelFor: zoomLabelFor,
  offersMove,
}))

// =========================================================================
// Post-approval onboarding carousel (Phase D, slice-1). Shown ONCE to a
// freshly-verified master as a full-screen overlay (Teleport) on first
// dashboard entry. Gate + null-tolerant flag read in utils/masterOnboarding;
// the per-session guard lives in the master store so it survives this view's
// unmount/remount but resets on logout. E15 shipped (№256/257): the server
// flag (master_onboarding_completed) persists, so the carousel stays done
// across sessions and devices.
// =========================================================================
const showMasterOnboarding = computed(() =>
  shouldShowMasterOnboarding({
    role: authStore.role,
    profileStatus: masterProfile.value?.status,
    completed: isMasterOnboardingCompleted(authStore.user),
    shownThisSession: masterStore.onboardingShownThisSession,
  }),
)

/** The overlay is a modal dialog: focus moves into it when it opens and
 *  returns to the element that held it (if still attached) when it closes. */
const onboardingEl = ref<HTMLElement | null>(null)
let focusBeforeOnboarding: HTMLElement | null = null

watch(
  showMasterOnboarding,
  (open) => {
    if (open) {
      focusBeforeOnboarding = activeHTMLElement()
      void nextTick(() => onboardingEl.value?.focus())
    } else {
      const prev = focusBeforeOnboarding
      focusBeforeOnboarding = null
      if (prev?.isConnected) prev.focus()
    }
  },
  { immediate: true },
)

function onMasterOnboardingDone(): void {
  // Hide the overlay immediately (gate → false), then persist best-effort.
  masterStore.onboardingShownThisSession = true
  void persistMasterOnboarding()
}

async function persistMasterOnboarding(): Promise<void> {
  try {
    // E15 (№256/257): the field is persisted by the backend and typed on
    // UserUpdate — plain PATCH, source of truth across devices/re-login.
    await authStore.updateProfile({ master_onboarding_completed: true })
  } catch {
    // Best-effort only: the session guard already prevents a re-show this
    // session; the next successful PATCH persists it. Not surfaced to the user.
  }
}

// Bell badge (T-26, PROMPT №704); fire-and-forget, unlike loadStats below
// (whose failure is shown) -- a failed fetch leaves the badge at 0 rather than
// blocking the dashboard on a courtesy count. Only where the bell is drawn: at a
// computer the menu reads the badge itself (FE-429), and a second read here
// would be the same request twice. A window made narrow draws the bell, and asks.
watch(
  web,
  (computer) => {
    if (!computer)
      void loadUnreadCount().catch(() => {
        /* leave the badge at 0 if the fetch fails */
      })
  },
  { immediate: true },
)

// -- Load data on mount --
onMounted(() => {
  // Period-scoped stats row (E7); independent of the practices list fetch.
  void loadStats()
  // The practice lists load themselves (useMyPractices above). E12 swap
  // (PROMPT №419): the check-in meta reads checkin_count straight off the
  // practice -- no insights eager-load, one fewer network round-trip.
})
</script>

<style scoped>
/* Full-screen onboarding overlay. Replicates the app's photo background
   (PROMPT №383: now `#app-bg` in global.css, was `#app::before`) so it obscures
   the dashboard behind it and the transparent carousel reads exactly like the
   user OnboardingView. Below the toast layer (--z-toast) so error toasts
   still surface. This is a SEPARATE, intentional second paint of the same
   image -- not a bug: `#app-bg` sits BEHIND `#app` (z-index:-1), and this
   overlay sits ABOVE `#app` (z-index:var(--z-popup)) to obscure it, so it
   can't just show `#app-bg` through a transparent background -- it needs its
   own opaque copy. Audited №383: this view has no focusable inputs (a
   read-only carousel), so it never triggers the Android
   focus-scroll-bypasses-overflow-hidden path that #app::before was vulnerable
   to -- safe as `position:absolute` against body's frozen box.
   position:absolute (was fixed, bg-freeze batch): this is Teleported to
   <body>, so a `fixed` layer tracked the visual viewport directly -- on a
   platform where the keyboard resizes that viewport, this SECOND copy of the
   mandala moved independently of the real background underneath it (a
   confirmed jump vector, audit PROMPT №378). `body` is now position:relative
   (global.css) with a frozen height, so `absolute; inset:0` here resolves
   against that stable box instead -- full-bleed coverage, immune to the
   keyboard, on every platform. */
.master-onboarding-overlay {
  /* Focus lands on the dialog root programmatically; no ring on a container. */
  outline: none;
  position: absolute;
  inset: 0;
  z-index: var(--z-popup);
  background: var(--velo-app-bg-image) center / cover no-repeat;
  box-sizing: border-box;
}

.master-dashboard {
  /* F-5 rail sync: horizontal padding removed — MobileLayout supplies the screen
     rail (--velo-rail-pad-x). Top padding removed too (greeting gone — the lone
     bell rode too low under the shell's fog-top clearance; operator 2026-06-23,
     SVG «Dashboard»): the header sits right under the shared 60px clearance,
     matching the SVG's tight top band. Bottom kept for breathing room.
     The vertical rhythm is the Goodo grid (FE-301): .velo-stack on the root
     (25 px between blocks), .velo-block and .velo-items inside it. */
  padding: 0 0 var(--space-4);
}

/* -- Skeleton -- */
.master-dashboard__skeleton {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

/* -- Top row: the screen title left, the bell right, ONE row (FE-301; before it,
      from owner ask 2026-09-08, the period toggle sat here and the screen had no
      title). min-height keeps the 44px band of the bell. -- */
.master-dashboard__top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--velo-size-44);
}

/* The size, weight and line height come from the role class (.velo-type-heading);
   a long title wraps in its own column instead of running under the bell. */
.master-dashboard__title {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* The period toggle under the title (FE-301): as wide as the working area, the
   three options in equal thirds (the Goodo design). The kit's "toggle" variant
   is a compact auto-width pill; this fills its track from outside. */
.master-dashboard__period :deep(.v-segment-track) {
  width: 100%;
}

.master-dashboard__period :deep(.v-segment-track__btn) {
  flex: 1 1 0;
  min-width: 0;
}

/* The USER dashboard's bell recipe, reused verbatim (owner ask 2026-09-08):
   a 44px primary disc (FE-249; it was 36px) with a white 17px glyph, presence
   dot instead of the old T-26 number badge. */
.master-dashboard__bell {
  position: relative;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-primary);
  color: var(--velo-white);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.master-dashboard__bell:active {
  opacity: 0.85;
}

.master-dashboard__bell:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

/* The dot anchors to the GLYPH box (not the 44px target), so it hugs the
   icon corner. */
.master-dashboard__bell-icon {
  position: relative;
  display: inline-flex;
  line-height: 0;
}

/* Presence-only unread dot (the user bell's recipe, FE-11 ruling): coral
   10px with a 1px white ring, anchored -0.7px into the glyph's top-right
   corner. No number, ever. */
.master-dashboard__bell-dot {
  position: absolute;
  top: -0.7px;
  right: -0.7px;
  width: var(--velo-size-10);
  height: var(--velo-size-10);
  border: 1px solid var(--velo-white);
  border-radius: var(--radius-full);
  background: var(--velo-pink-300);
}

/* -- Section title -- */

/* -- Empty/placeholder card text -- */
.master-dashboard__empty-text {
  margin: 0;
  text-align: center;
  color: var(--velo-text-muted);
  font-size: var(--velo-fs-16);
  line-height: 1.5;
  padding: var(--space-1) var(--space-2);
}

/* -- Loading row -- */
.master-dashboard__loading-row {
  display: flex;
  justify-content: center;
  padding: var(--space-4) 0;
}

.master-dashboard__practice-card {
  display: flex;
  flex-direction: column;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--velo-card-padding-x);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.master-dashboard__practice-card:active {
  opacity: 0.85;
}

.master-dashboard__practice-top {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.master-dashboard__practice-icon {
  flex-shrink: 0;
  color: var(--velo-text-primary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.master-dashboard__practice-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--velo-card-gap-icon-title);
}

.master-dashboard__practice-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: var(--velo-card-letter-spacing-title);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.master-dashboard__practice-sub {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: var(--velo-card-letter-spacing-meta);
}

/* Full-width meta row below the head (parity with the practices screen's
   reference
   card): flex-wrap so items reflow as whole chips, generous column gap so the
   weekday list fits without splitting mid-word (DB-5). */
.master-dashboard__practice-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: var(--velo-card-letter-spacing-meta);
  margin-top: var(--space-3);
}

/* Second meta row (remaining sessions, i18n:practice.remainingSessions) —
   tighter under the first and
   centered, mirroring the reference card's row-2. */
.master-dashboard__practice-meta--row2 {
  margin-top: var(--space-2);
  justify-content: center;
}

.master-dashboard__meta-item {
  display: inline-flex;
  align-items: center;
  gap: var(--velo-card-gap-icon-title);
  white-space: nowrap;
}

/* Practice block (card + actions row + the failed-Zoom note): .velo-items
   .velo-items--column in the template, 10 px between its items. */
.master-dashboard__practice-actions {
  display: grid;
  /* Halves that never grow with the label (FE-376): at the golden 20 px a long one takes the
     button's padding on a 320 px screen instead of pushing the row off the screen. */
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--velo-gap-10);
  /* [FE-300] The buttons span the rail, 163 each with the 10 between them (the
     design's final dashboard); the side inset of the old design is gone. */
}

.master-dashboard__zoom-note {
  display: block;
  width: fit-content;
  align-self: center;
  text-align: center;
}

/* Card action buttons: their label size is the skin's (FE-376: core 14, the golden
   design 20, Goodo 15, its Button role); secondary action is a light glass fill
   (blue-200 @ .15) — far more transparent than the default secondary. The Zoom fill
   stays as it is (FE-300). */
.master-dashboard__practice-actions :deep(.v-btn) {
  font-size: var(--velo-dashboard-action-fs);
  /* The design's dashboard button is 53 high (the kit's md is 50). */
  min-height: var(--velo-size-53);
}

.master-dashboard__practice-actions :deep(.v-btn--secondary) {
  background: var(--velo-glass-blue-200-15);
}
</style>
