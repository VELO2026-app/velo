<!--
  VELO Frontend -- AttendanceRosterView (Phase-3 Master DS)

  Read-only attendance roster for a practice. Route: /master/practices/:id/roster
  (masterStatusGuard; inside MasterShell, no tab bar — detail route).
  Reached by the attendance CTA (i18n:masterScreens.attendanceRoster.title)
  on MasterPracticeDetailView.

  Decision R2=A (operator 2026-06-12): a SEPARATE light roster, distinct from the
  «Check-ins» screen (AttendanceView) which keeps mood faces + comments + finalize.
  This screen is purely the ✓ attended / ✗ no-show name lists — no mood, no comment,
  no finalize action.

  Sections (operator SVG "6 Attendance 1/2"):
    - VHeader (back + the screen title, i18n:masterScreens.attendanceRoster.title).
    - Hero card: direction icon + title + date·time / duration.
    - 2 VStatCard: attended (i18n:masterScreens.attendanceRoster.attendedStat,
      teal) / no-shows (i18n:masterScreens.attendanceRoster.noShowStat, rose).
    - Attended section (i18n:masterScreens.attendanceRoster.attended): ✓ rows
      (teal check + name); expands via i18n:masterScreens.attendanceRoster.showMore.
    - Missed section (i18n:masterScreens.attendanceRoster.missed): ✗ rows
      (rose cross + name); same expand control.

  Under a name: the client's address (FE-489) and request (FE-483, ClientRequest; the
  server sends it only where master_sees_client_request lets the master see it).

  Data: REAL — GET /practices/:id/attendance. Stats = attended/no_show aggregates;
  lists = items filtered by status (display_name; avatar not shown per design).
-->

<template>
  <div class="roster">
    <VHeader :title="t('masterScreens.attendanceRoster.title')" show-back @back="router.back()" />

    <!-- Loading -->
    <div v-if="loading" class="roster__loader">
      <VLoader size="lg" />
    </div>

    <!-- Error -->
    <div v-else-if="error" class="roster__content">
      <VEmptyState
        icon="warning"
        :title="t('masterScreens.attendanceRoster.loadFailed')"
        :description="error"
      >
        <VButton size="sm" variant="outline" @click="load">{{ t('common.retry') }}</VButton>
      </VEmptyState>
    </div>

    <template v-else-if="attendance">
      <div class="roster__content">
        <!-- Hero (shared PracticeHeroCard; titleSize base canon, icon-46) -->
        <PracticeHeroCard
          v-if="practice"
          :title="practice.title"
          title-size="base"
          :date="whenLabel"
          :duration="durationLabel"
          :direction="practice.direction"
        />

        <!-- Stats -->
        <div class="roster__stats">
          <VStatCard
            :value="attendance.attended"
            :label="t('masterScreens.attendanceRoster.attendedStat')"
            value-tone="teal"
          />
          <VStatCard
            :value="attendance.no_show"
            :label="t('masterScreens.attendanceRoster.noShowStat')"
            value-tone="rose"
          />
        </div>

        <!-- T21-1 (PROMPT №541): the unmatched bucket, made VISIBLE here too --
             backend has computed unmatched_count since E21 step G with no
             consumer until now (PROMPT №540 audit). Shown only when non-zero:
             this is a heads-up for the master, not a permanent stat card. -->
        <VBadge
          v-if="(attendance.unmatched_count ?? 0) > 0"
          variant="warning"
          class="roster__unmatched-note"
        >
          {{ t('masterScreens.attendanceRoster.unmatchedZoom', { n: attendance.unmatched_count }) }}
        </VBadge>

        <!-- Empty (no bookings at all) -->
        <VEmptyState
          v-if="attendedItems.length === 0 && noShowItems.length === 0"
          icon="group"
          :title="t('masterScreens.attendanceRoster.empty.title')"
          :description="t('masterScreens.attendanceRoster.empty.text')"
        />

        <!-- Attended -->
        <section v-if="attendedItems.length > 0" class="roster__section">
          <h2 class="velo-section-title">
            {{ t('masterScreens.attendanceRoster.attended') }}
          </h2>
          <div v-for="item in visibleAttended" :key="item.booking_id" class="roster__row">
            <IconCheck :size="24" class="roster__ic roster__ic--ok" />
            <div class="roster__who" :class="{ 'roster__who--lines': hasMoreLines(item) }">
              <span class="roster__name">{{ displayName(item) }}</span>
              <ClientEmail :email="item.email" />
              <ClientRequest :request="item.request" class="roster__request" />
            </div>
          </div>
          <VShowMore
            v-if="hiddenAttended > 0"
            :label="t('masterScreens.attendanceRoster.showMore')"
            @click="attendedExpanded = true"
          />
        </section>

        <!-- Missed -->
        <section v-if="noShowItems.length > 0" class="roster__section">
          <h2 class="velo-section-title">{{ t('masterScreens.attendanceRoster.missed') }}</h2>
          <div v-for="item in visibleNoShow" :key="item.booking_id" class="roster__row">
            <IconClose :size="24" class="roster__ic roster__ic--no" />
            <div class="roster__who" :class="{ 'roster__who--lines': hasMoreLines(item) }">
              <span class="roster__name">{{ displayName(item) }}</span>
              <ClientEmail :email="item.email" />
              <ClientRequest :request="item.request" class="roster__request" />
            </div>
          </div>
          <VShowMore
            v-if="hiddenNoShow > 0"
            :label="t('masterScreens.attendanceRoster.showMore')"
            @click="noShowExpanded = true"
          />
        </section>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { cachedMyPractice } from '@/composables/queries/master'
import { useQueryCache } from '@pinia/colada'
import { getPractice, getAttendance } from '@/api/practices'
import { extractApiError } from '@/composables/useApiError'
import { VStatCard, VButton, VLoader, VEmptyState, VBadge } from '@/components/ui'
import ClientEmail from '@/components/shared/ClientEmail.vue'
import ClientRequest from '@/components/shared/ClientRequest.vue'
import VShowMore from '@/components/shared/VShowMore.vue'
import PracticeHeroCard from '@/components/shared/PracticeHeroCard.vue'
import { VHeader } from '@/components/layout'
import { IconCheck, IconClose } from '@/components/icons'
import { formatDateShort, formatTime } from '@/utils/format'
import { hasClientRequest } from '@/utils/clientRequest'
import type { PracticeResponse, AttendanceResponse, AttendanceItemResponse } from '@/api/types'

const route = useRoute()
const router = useRouter()
const queryCache = useQueryCache()

const practiceId = routeParam(route, 'id')

const COLLAPSE_THRESHOLD = 10

// -- Data --
const practice = ref<PracticeResponse | null>(null)
const attendance = ref<AttendanceResponse | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

const attendedExpanded = ref(false)
const noShowExpanded = ref(false)

// -- Hero meta --
const whenLabel = computed((): string => {
  if (!practice.value) return ''
  const day = formatDateShort(practice.value.scheduled_at, practice.value.timezone)
  const time = formatTime(practice.value.scheduled_at, practice.value.timezone)
  return `${day}, ${time}`
})

const durationLabel = computed((): string =>
  practice.value ? t('practice.durationMinutes', { n: practice.value.duration_minutes }) : '',
)

// -- Roster lists (from items, filtered by status) --
const attendedItems = computed((): AttendanceItemResponse[] =>
  (attendance.value?.items ?? []).filter((i) => i.status === 'attended'),
)
const noShowItems = computed((): AttendanceItemResponse[] =>
  (attendance.value?.items ?? []).filter((i) => i.status === 'no_show'),
)

const visibleAttended = computed((): AttendanceItemResponse[] =>
  attendedExpanded.value ? attendedItems.value : attendedItems.value.slice(0, COLLAPSE_THRESHOLD),
)
const visibleNoShow = computed((): AttendanceItemResponse[] =>
  noShowExpanded.value ? noShowItems.value : noShowItems.value.slice(0, COLLAPSE_THRESHOLD),
)

const hiddenAttended = computed((): number =>
  attendedExpanded.value ? 0 : Math.max(0, attendedItems.value.length - COLLAPSE_THRESHOLD),
)
const hiddenNoShow = computed((): number =>
  noShowExpanded.value ? 0 : Math.max(0, noShowItems.value.length - COLLAPSE_THRESHOLD),
)

// -- Display helper --
function displayName(item: AttendanceItemResponse): string {
  return item.user_display_name || `#${item.user_id.slice(0, 8)}`
}

// An address or a request (FE-483) puts lines under the name: the row then takes air.
function hasMoreLines(item: AttendanceItemResponse): boolean {
  return !!item.email || hasClientRequest(item.request)
}

// -- Load --
async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const cached = cachedMyPractice(queryCache, practiceId)
    if (cached) {
      practice.value = cached
    }
    const [attendanceData] = await Promise.all([
      getAttendance(practiceId),
      cached ? Promise.resolve() : loadPractice(),
    ])
    attendance.value = attendanceData
  } catch (e) {
    error.value = extractApiError(e, t('common.loadError'))
  } finally {
    loading.value = false
  }
}

async function loadPractice(): Promise<void> {
  try {
    practice.value = await getPractice(practiceId)
  } catch {
    // Non-critical: the hero card just won't render; stats/roster still show.
  }
}

onMounted(load)
</script>

<style scoped>
.roster {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.roster__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

.roster__content {
  flex: 1;
  /* F-5 rail sync: ride MobileLayout's 24px rail (no local h-padding).
     Top tightened (operator PROMPT №161): back-button → hero sits closer. */
  padding: var(--space-2) 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* ===== Stats (2-col, coloured values) ===== */
.roster__stats {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-3);
}

.roster__unmatched-note {
  display: block;
  width: fit-content;
  text-align: center;
}

/* ===== Section ===== */
/* Row-to-row spacing tightened (operator PROMPT №161). */
.roster__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* ===== Roster row ===== */
.roster__row {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  min-height: 47px;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0 var(--velo-inset-row);
}

.roster__who {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* Air around two or more lines only: a row with the name alone keeps its own height. */
.roster__who--lines {
  padding-block: var(--space-2);
}

/* The client's request (FE-483) under the name and the address. */
.roster__request {
  margin-top: var(--space-1);
}

.roster__ic {
  flex-shrink: 0;
}

.roster__ic--ok {
  color: var(--velo-success);
}

.roster__ic--no {
  color: var(--velo-error);
}

.roster__name {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  /* A name with no break wraps inside the row instead of panning the screen (FE-352). */
  overflow-wrap: anywhere;
}
</style>
