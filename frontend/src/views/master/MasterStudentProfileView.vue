<!--
  VELO Frontend -- MasterStudentProfileView (Master DS, 2026-06-11; block +
  report flow P3, PROMPT №592)

  The student profile screen (i18n:masterScreens.masterStudentProfile.title) —
  one student's card: hero, GROUP CHIPS, stats, recent check-ins, feedbacks,
  the write-message action (i18n:common.writeMessage), and (P3) a destructive
  block CTA (i18n:masterScreens.masterStudentProfile.blockAction) at the
  bottom. Rendered inside MasterShell.

  LIVE (E5): getStudent(id) → GET /api/v1/masters/me/students/{id} →
  StudentDetailResponse { name, avatar_url, practices_count, hours,
  satisfaction_pct, recent_checkins[], feedbacks[], blocked, can_add_to_group,
  email, request }. The request (FE-483) is a section of its own above the
  check-ins, only when the server sends one (instance setting, BE-390).
  Reuses the real MoodAvatar (diary mood faces) for check-ins. The write-message action
  (i18n:common.writeMessage)
  posts into the eternal DM with THIS student (SendMessageModal --
  REAL since the T3 chat backend: POST /chats/students).

  P3 additions:
    - Group chips (VTag): GET /masters/me/students/{id}/groups (this
      master's CUSTOM groups the student is in). Empty -> no chips row.
    - The block CTA (i18n:masterScreens.masterStudentProfile.blockAction,
      VButton danger) -> block confirm
      (VConfirmDialog, destructive) -> POST .../block (P1) -> toast -> THEN
      the report-offer (VConfirmDialog) -> optionally ReportUserSheet
      (POST /api/v1/reports, the EXISTING backend table -- recon #589).

  T24-9/10/19/20 (PROMPT №638): the per-row "..." menu that used to live on
  every member-list row (MasterGroupDetailView.vue) moved HERE -- a dots
  trigger top-right (horizontal at rest, rotates vertical open, T24-9) opens
  tag / add-to-group / remove-from-group (T24-10), reusing the SAME three
  sheets the row used to open, just targeting THIS profile's own student
  instead of a clicked row. Hidden entirely while blocked (T24-20) -- same
  reasoning the row itself already used for a blocked member ("everything
  else is meaningless for a blocked student"), just relocated. The bottom
  action (T24-20) reads the unblock label
  (i18n:masterScreens.masterStudentProfile.unblockConfirm) instead of the
  block label (i18n:masterScreens.masterStudentProfile.blockAction) when
  `detail.blocked` is true, and opens the
  unblock confirm instead of the block confirm -- otherwise byte-identical
  (still `variant="danger"`, same position).
-->

<template>
  <div class="profile">
    <VHeader :title="t('masterScreens.masterStudentProfile.title')" show-back @back="router.back()">
      <template v-if="detail && !detail.blocked" #action>
        <VMenu :ariaLabel="t('masterScreens.masterStudentProfile.menuAria')">
          <!-- T24-9: horizontal at rest, rotates to vertical open -- the
               OPPOSITE resting orientation of the diary's own dots override
               (DiaryFeedView.vue: vertical at rest, rotates to horizontal).
               Same mechanic (a #trigger override + a CSS rotate class), not
               the same starting SVG -- reused per the owner's spec, not
               promoted into VMenu itself (the two screens want opposite
               motion, so a shared default would need a direction prop for
               exactly two call sites -- not worth it). -->
          <template #trigger="{ open }">
            <svg
              class="profile__dots"
              :class="{ 'profile__dots--open': open }"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="2.5" />
              <circle cx="12" cy="12" r="2.5" />
              <circle cx="19" cy="12" r="2.5" />
            </svg>
          </template>
          <template #default="{ close }">
            <VMenuItem
              :icon="IconTag"
              :ariaLabel="t('masterScreens.masterStudentProfile.tagAria')"
              @click="onTagClick(close)"
            />
            <!-- BE-185 (FE-126): a contact reached only through a chat cannot be
                 added to a group -- the POST answers 404 for them. The server says
                 so up front; only an explicit false hides the item, and the POST
                 stays the gate. -->
            <VMenuItem
              v-if="detail.can_add_to_group !== false"
              :icon="IconPen"
              :ariaLabel="t('masterScreens.masterStudentProfile.addToGroup')"
              @click="onAddToGroupClick(close)"
            />
            <VMenuItem
              :icon="IconTrash"
              :ariaLabel="t('masterScreens.masterStudentProfile.removeFromGroup')"
              danger
              @click="onRemoveFromGroupClick(close)"
            />
            <!-- Menu scope (owner 2026-09-30): custom groups are the MASTER
                 zone's own CRM -- a school has none. A curator who is also a
                 master prunes HIS groups here for his outside-school clients;
                 school membership is handled by the school screens. -->
            <!-- The lock is the owner's own artwork (2026-09-30): blocking
                 earned its own menu entry instead of borrowing the trash. -->
            <VMenuItem
              :icon="IconLock"
              :ariaLabel="t('common.block')"
              danger
              @click="onBlockMenuClick(close)"
            />
          </template>
        </VMenu>
      </template>
    </VHeader>

    <div class="profile__content">
      <!-- Loading -->
      <div v-if="loading" class="profile__state">
        <VLoader size="lg" />
      </div>

      <!-- Error -->
      <VEmptyState
        v-else-if="error"
        icon="warning"
        :title="t('masterScreens.masterStudentProfile.toast.loadFailed')"
        :description="error"
      >
        <VButton size="sm" variant="outline" @click="load">{{ t('common.retry') }}</VButton>
      </VEmptyState>

      <template v-else>
        <!-- Hero (name comes from the list nav — see script note) -->
        <div class="profile__hero">
          <VAvatar :name="name" :url="avatarUrl" size="xl" class="profile__hero-ava" />
          <div class="profile__hero-name">{{ name }}</div>
          <ClientEmail :email="detail?.email" />
        </div>

        <!-- Group chips (P3): this master's custom groups the student is in. -->
        <div v-if="groupChips.length" class="profile__groups">
          <VTag v-for="g in groupChips" :key="g.id" class="profile__group">{{ g.name }}</VTag>
        </div>

        <!-- Stats (% card removed — PROMPT №157; two cards widen under the hero) -->
        <div class="profile__stats">
          <VStatCard
            :value="practicesCount"
            :label="t('masterScreens.masterStudentProfile.practicesStat')"
          />
          <VStatCard :value="hours" :label="t('masterScreens.masterStudentProfile.hoursStat')" />
        </div>

        <!-- What the client comes with (FE-483), next to the check-ins: only where the
             instance lets a master see it (the server sends null otherwise). -->
        <template v-if="hasClientRequest(detail?.request)">
          <h2 class="velo-section-title">{{ t('masterScreens.clientRequest.title') }}</h2>
          <ClientRequest :request="detail?.request" :labelled="false" class="profile__request" />
        </template>

        <!-- Recent check-ins (cap 3; rest behind the show-more pill
             i18n:masterScreens.masterStudentProfile.showMore — PROMPT №157) -->
        <h2 class="velo-section-title">
          {{ t('masterScreens.masterStudentProfile.sections.recentCheckins') }}
        </h2>
        <div v-if="checkinRows.length === 0" class="profile__empty">
          {{ t('masterScreens.masterStudentProfile.empty.checkins') }}
        </div>
        <div v-for="(ci, i) in visibleCheckins" :key="`ci-${i}`" class="profile__ci">
          <MoodAvatar :mood="ci.mood" :size="46" />
          <div class="profile__ci-body">
            <div class="profile__ci-text">{{ ci.comment || moodLabelFromScore(ci.mood) }}</div>
            <div class="profile__ci-date">{{ ci.date }}</div>
          </div>
        </div>
        <VShowMore
          v-if="!ciExpanded && hiddenCheckins > 0"
          :label="t('masterScreens.masterStudentProfile.showMore')"
          @click="ciExpanded = true"
        />

        <!-- Feedbacks (cap 3; rest behind the show-more pill
             i18n:masterScreens.masterStudentProfile.showMore — PROMPT №157) -->
        <h2 class="velo-section-title">Feedbacks</h2>
        <div v-if="feedbackRows.length === 0" class="profile__empty">
          {{ t('masterScreens.masterStudentProfile.empty.reviews') }}
        </div>
        <div v-for="(fb, i) in visibleFeedbacks" :key="`fb-${i}`" class="profile__fb">
          <span class="profile__fb-ic">
            <component :is="fb.icon" :size="30" />
          </span>
          <div class="profile__fb-body">
            <div class="profile__fb-row">
              <span class="profile__fb-title">{{ fb.label }}</span>
              <span class="profile__fb-date">{{ fb.date }}</span>
            </div>
            <div v-if="fb.comment" class="profile__fb-text">{{ fb.comment }}</div>
          </div>
        </div>
        <VShowMore
          v-if="!fbExpanded && hiddenFeedbacks > 0"
          :label="t('masterScreens.masterStudentProfile.showMore')"
          @click="fbExpanded = true"
        />

        <!-- Action: posts into the eternal DM with THIS student (T3). -->
        <VButton variant="primary" block class="profile__cta" @click="msgOpen = true">
          {{ t('common.writeMessage') }}
        </VButton>

        <!-- P3 (PROMPT №592): destructive, bottom of the screen (design variant 3).
             T24-20: label + target swap when blocked -- otherwise byte-identical
             (still variant="danger", same position). -->
        <VButton variant="danger" block class="profile__block-cta" @click="onBlockActionClick">
          {{ blockActionLabel }}
        </VButton>
      </template>
    </div>

    <SendMessageModal
      :open="msgOpen"
      :student-id="studentId"
      :name="name"
      @close="msgOpen = false"
    />

    <!-- Block confirm (destructive). TargetUserCard (owner Q9, PROMPT №610)
         via the default slot + warning-panel for the consequences text
         (same peach recipe as ReportUserSheet's notice, WITH an icon --
         that dialog deliberately has none). -->
    <VConfirmDialog
      :open="blockConfirmOpen"
      :title="t('masterScreens.masterStudentProfile.blockConfirm')"
      :message="t('masterScreens.masterStudentProfile.blockMoveText')"
      :confirm-label="t('common.block')"
      danger
      warning-panel
      cancel-variant="primary"
      :loading="blocking"
      @confirm="onBlockConfirm"
      @cancel="blockConfirmOpen = false"
    >
      <TargetUserCard :name="name" :avatar-url="avatarUrl" class="profile__dialog-card" />
    </VConfirmDialog>

    <!-- Report-offer (optional step -- dismiss is fine). compact-actions
         (PROMPT №609, G10) + confirm-label shortened to the support CTA
         (i18n:masterScreens.masterStudentProfile.toSupport; owner Q1,
         PROMPT №610) -- the earlier, longer "report to support" label was
         still overflowing even at compact size; see the delivery report
         for the measured fit with the new label. -->
    <VConfirmDialog
      :open="reportOfferOpen"
      :title="t('masterScreens.masterStudentProfile.toast.blocked')"
      :message="t('masterScreens.masterStudentProfile.blockedBanner')"
      :confirm-label="t('masterScreens.masterStudentProfile.toSupport')"
      :cancel-label="t('masterScreens.masterStudentProfile.notNow')"
      compact-actions
      warning-panel
      :warning-panel-icon="false"
      danger
      cancel-variant="primary"
      @confirm="onReportOfferAccept"
      @cancel="reportOfferOpen = false"
    >
      <TargetUserCard :name="name" :avatar-url="avatarUrl" class="profile__dialog-card" />
    </VConfirmDialog>

    <ReportUserSheet
      :open="reportFormOpen"
      :student-id="studentId"
      :student-name="name"
      :student-avatar-url="avatarUrl"
      @close="reportFormOpen = false"
    />

    <!-- Unblock confirm (T24-20). Structure taken from the row's own
         unblock dialog before T24-19 removed it (MasterGroupDetailView.vue,
         P3 PROMPT №592 + T24-28..31 styling, PROMPT №634).
         NO LONGER VERBATIM: the title dropped the name (the TargetUserCard
         below it already shows it -- the old copy named her three times in
         one dialog) and the `danger` flag is gone (unblocking is not a
         destructive action; the red icon read as a warning against doing
         it). The MESSAGE keeps the name on purpose. -->
    <VConfirmDialog
      :open="unblockConfirmOpen"
      :title="t('masterScreens.masterStudentProfile.unblockConfirmTitle')"
      :message="t('masterScreens.masterStudentProfile.unblockText', { name })"
      :confirm-label="t('masterScreens.masterStudentProfile.unblockCta')"
      warning-panel
      cancel-variant="primary"
      title-strong
      :loading="unblocking"
      @confirm="onUnblockConfirm"
      @cancel="unblockConfirmOpen = false"
    >
      <TargetUserCard :name="name" :avatar-url="avatarUrl" class="profile__dialog-card" />
    </VConfirmDialog>

    <!-- T24-10: the profile's own "..." menu, reusing the SAME three sheets
         the row used to open (MasterGroupDetailView.vue, before T24-19).
         currentGroupId is null for both -- the profile has no single "this
         group" context the way a member row did (AddToGroupSheet already
         supported null; RemoveFromGroupSheet was widened to support it,
         T24-10, PROMPT №638 -- see that component's own comment). -->
    <AddTagSheet
      :open="tagSheetOpen"
      :student-id="studentId"
      :student-name="name"
      :current-tag="null"
      @close="tagSheetOpen = false"
    />

    <AddToGroupSheet
      :open="addToGroupSheetOpen"
      :student-id="studentId"
      :student-name="name"
      :avatar-url="avatarUrl"
      :custom-groups="customGroups"
      :groups-failed="customGroupsFailed"
      :groups-loading="customGroupsLoading"
      :existing-group-ids="groupChips.map((g) => g.id)"
      :current-group-id="null"
      @close="addToGroupSheetOpen = false"
      @saved="loadGroups"
      @retry-groups="loadCustomGroups"
    />

    <RemoveFromGroupSheet
      :open="removeFromGroupSheetOpen"
      :student-id="studentId"
      :student-name="name"
      :avatar-url="avatarUrl"
      :current-group-id="null"
      :custom-groups="customGroups"
      :groups-failed="customGroupsFailed"
      :groups-loading="customGroupsLoading"
      @close="removeFromGroupSheetOpen = false"
      @saved="loadGroups"
      @retry-groups="loadCustomGroups"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { optionalRouteParam, routeParam } from '@/router/routeParam'
import { VHeader } from '@/components/layout'
import {
  VAvatar,
  VStatCard,
  VButton,
  VLoader,
  VEmptyState,
  VTag,
  VConfirmDialog,
  VMenu,
  VMenuItem,
} from '@/components/ui'
import ClientEmail from '@/components/shared/ClientEmail.vue'
import ClientRequest from '@/components/shared/ClientRequest.vue'
import { hasClientRequest } from '@/utils/clientRequest'
import MoodAvatar from '@/components/shared/MoodAvatar.vue'
import SendMessageModal from '@/components/shared/SendMessageModal.vue'
import ReportUserSheet from '@/components/shared/ReportUserSheet.vue'
import TargetUserCard from '@/components/shared/TargetUserCard.vue'
import VShowMore from '@/components/shared/VShowMore.vue'
import AddTagSheet from '@/components/shared/AddTagSheet.vue'
import AddToGroupSheet from '@/components/shared/AddToGroupSheet.vue'
import RemoveFromGroupSheet from '@/components/shared/RemoveFromGroupSheet.vue'
import { IconLock, IconTag, IconPen } from '@/components/icons'
// IconTrash is not re-exported from the icons barrel (same pattern as
// EntryView.vue's delete action / MasterGroupDetailView.vue's header menu).
import { IconTrash } from '@/components/icons'
import { moodKeyFromScore, moodLabelFromScore } from '@/utils/moodScale'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import { formatShortDate } from '@/utils/format'
import { getStudent } from '@/api/masters'
import type { StudentDetailResponse } from '@/api/types'
import { getStudentGroups, getGroups, blockStudent, unblockStudent } from '@/api/groups'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import type { StudentGroupItem, GroupListItem } from '@/api/groups'

const route = useRoute()
const router = useRouter()
// The template reads it reactively (a leaving screen sees the next route);
// the requests read the required param when they run.
const studentId = computed(() => optionalRouteParam(route, 'id') ?? '')

// Identity comes from StudentDetailResponse (name/avatar_url, E5). The list
// still forwards ?name= for an instant pre-fetch render; the generic student
// label (i18n:masterScreens.masterStudentProfile.studentFallback) is only a
// last-resort fallback (e.g. before the fetch resolves on a direct deep-link),
// never the unconditional placeholder.
const name = computed((): string => {
  const q = route.query.name
  return (
    detail.value?.name ||
    (typeof q === 'string' && q) ||
    t('masterScreens.masterStudentProfile.studentFallback')
  )
})
const avatarUrl = computed((): string => detail.value?.avatar_url ?? '')

// -- Per-student aggregate (E5: GET /masters/me/students/{id}). --
const detail = ref<StudentDetailResponse | null>(null)
const loading = ref(true)
const error = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    detail.value = await getStudent(routeParam(route, 'id'))
  } catch {
    error.value = t('common.tryAgain')
  } finally {
    loading.value = false
  }
}
onMounted(load)

// -- Group chips (P3): this master's custom groups the student is in. --
// Non-fatal on failure -- the profile still renders without them.
const groupChips = ref<StudentGroupItem[]>([])
async function loadGroups(): Promise<void> {
  try {
    const res = await getStudentGroups(routeParam(route, 'id'))
    groupChips.value = res.groups
  } catch {
    groupChips.value = []
  }
}
onMounted(loadGroups)

// T24-10 (PROMPT №638): EVERY custom group of this master's -- feeds
// AddToGroupSheet / RemoveFromGroupSheet's chip palette (distinct from
// groupChips above, which is only the groups THIS student is already in --
// same distinction MasterGroupDetailView.vue's own allGroups/customGroups
// made). A failure does not break the profile, but the two sheets must not read
// it as "this master has no groups": they show an error with Retry (FE-257).
const allGroups = ref<GroupListItem[]>([])
const customGroups = computed(() => allGroups.value.filter((g) => g.kind === 'custom'))
const customGroupsFailed = ref(false)
const customGroupsLoading = ref(false)
async function loadCustomGroups(): Promise<void> {
  customGroupsLoading.value = true
  customGroupsFailed.value = false
  try {
    const res = await getGroups()
    allGroups.value = res.items
  } catch {
    customGroupsFailed.value = true
  } finally {
    customGroupsLoading.value = false
  }
}
onMounted(loadCustomGroups)

// -- T24-9/10: the profile's own "..." menu (tag / add-to-group / remove
// from group), always targeting THIS profile's student -- unlike the row's
// old per-member menu, there is only ever one target here, so no "which
// member was clicked" ref is needed. -- --
const tagSheetOpen = ref(false)
const addToGroupSheetOpen = ref(false)
const removeFromGroupSheetOpen = ref(false)
function onTagClick(close: () => void): void {
  tagSheetOpen.value = true
  close()
}
function onAddToGroupClick(close: () => void): void {
  addToGroupSheetOpen.value = true
  close()
}
function onRemoveFromGroupClick(close: () => void): void {
  removeFromGroupSheetOpen.value = true
  close()
}

const practicesCount = computed((): number => detail.value?.practices_count ?? 0)
const hours = computed((): number => detail.value?.hours ?? 0)

const checkinRows = computed(() =>
  (detail.value?.recent_checkins ?? []).map((ci) => ({
    mood: ci.mood,
    comment: ci.comment ?? '',
    date: formatShortDate(ci.created_at),
  })),
)

const feedbackRows = computed(() =>
  (detail.value?.feedbacks ?? []).map((fb) => ({
    // The unified scale: a saved rating reads as the emotion it was picked as
    // (tz-mood-scale §1) -- the same labels/faces the student saw on submit.
    label: moodLabelFromScore(fb.rating),
    icon: MOOD_SCALE_ICON[moodKeyFromScore(fb.rating)],
    comment: fb.comment ?? '',
    date: formatShortDate(fb.created_at),
  })),
)

// Show the 3 most recent of each; the rest hide behind a show-more pill
// (i18n:masterScreens.masterStudentProfile.showMore) until tapped (operator,
// PROMPT №157). Client-side expand of the already-loaded (backend-capped)
// set — no pagination.
const PREVIEW_CAP = 3
const ciExpanded = ref(false)
const fbExpanded = ref(false)
const visibleCheckins = computed(() =>
  ciExpanded.value ? checkinRows.value : checkinRows.value.slice(0, PREVIEW_CAP),
)
const visibleFeedbacks = computed(() =>
  fbExpanded.value ? feedbackRows.value : feedbackRows.value.slice(0, PREVIEW_CAP),
)
const hiddenCheckins = computed((): number => Math.max(0, checkinRows.value.length - PREVIEW_CAP))
const hiddenFeedbacks = computed((): number => Math.max(0, feedbackRows.value.length - PREVIEW_CAP))

// t('common.writeMessage') — posts into the eternal DM with THIS student (T3).
const msgOpen = ref(false)

// -- Block -> report-offer -> report form (P3, PROMPT №592) --
const toast = useToast()

const blockConfirmOpen = ref(false)
const blocking = ref(false)
async function onBlockConfirm(): Promise<void> {
  blocking.value = true
  try {
    await blockStudent(routeParam(route, 'id'))
    toast.success(t('masterScreens.masterStudentProfile.toast.blocked'))
    blockConfirmOpen.value = false
    // T24-20: refresh detail.blocked so the "..." menu hides and the bottom
    // button relabels itself if the master dismisses the report-offer below
    // and stays on this screen.
    await load()
    reportOfferOpen.value = true
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterStudentProfile.toast.blockFailed')))
  } finally {
    blocking.value = false
  }
}

const reportOfferOpen = ref(false)
function onReportOfferAccept(): void {
  reportOfferOpen.value = false
  reportFormOpen.value = true
}

const reportFormOpen = ref(false)

// -- Unblock (T24-20, PROMPT №638) -- relocated from the row's own menu
// (MasterGroupDetailView.vue, removed by T24-19) to this profile's bottom
// action. Same VConfirmDialog copy, targeting this profile's student instead
// of a clicked row.
const blockActionLabel = computed((): string =>
  detail.value?.blocked
    ? t('masterScreens.masterStudentProfile.unblockConfirm')
    : t('masterScreens.masterStudentProfile.blockAction'),
)
function onBlockActionClick(): void {
  if (detail.value?.blocked) unblockConfirmOpen.value = true
  else blockConfirmOpen.value = true
}

// The menu's lock item opens the SAME destructive confirm the bottom CTA
// opens -- one block flow, two entries. The menu is hidden while blocked
// (T24-20), so this always lands on the block path.
function onBlockMenuClick(close: () => void): void {
  close()
  onBlockActionClick()
}

const unblockConfirmOpen = ref(false)
const unblocking = ref(false)
async function onUnblockConfirm(): Promise<void> {
  unblocking.value = true
  try {
    await unblockStudent(routeParam(route, 'id'))
    toast.success(t('masterScreens.masterStudentProfile.toast.unblocked'))
    unblockConfirmOpen.value = false
    // Restores detail.blocked=false -- the "..." menu reappears and the
    // bottom button relabels back to t('masterScreens.masterStudentProfile.blockAction').
    await load()
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterStudentProfile.toast.unblockFailed')))
  } finally {
    unblocking.value = false
  }
}
</script>

<style scoped>
.profile {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

/* T24-9: horizontal at rest, rotates to vertical open -- same rotate
   mechanic as the diary's own dots override (DiaryFeedView.vue), opposite
   starting orientation (that one is vertical-at-rest / rotates horizontal).
   Same approved 500ms soft ease-out. */
.profile__dots {
  transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1);
}

.profile__dots--open {
  transform: rotate(90deg);
}

.profile__content {
  flex: 1;
  /* F-5 rail sync: ride MobileLayout's 24px rail (no local h-padding). */
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.profile__state {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}

.profile__empty {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* -- Hero -- */
.profile__hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-5) var(--space-4);
}

.profile__hero-ava {
  width: 100px;
  height: 100px;
  font-size: var(--velo-fs-32);
}

.profile__hero-name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  /* A name with no break wraps inside the hero instead of panning the screen (FE-352).
     `anywhere`, not `break-word`: this is a centred flex item, sized by its
     content, and only `anywhere` lets the longest word count as breakable. */
  overflow-wrap: anywhere;
}

/* -- Group chips (P3, PROMPT №592) -- */
.profile__groups {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
}

/* A group's name is shown whole, on as many lines as it takes, a word with no
   break included (FE-521). */
.profile__groups .profile__group {
  min-width: 0;
  max-width: 100%;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
}

/* -- Stats (VStatCard ×2: practices + hours) -- */
.profile__stats {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-3);
}

/* -- Section title -- */

/* -- Check-in card -- */
.profile__request {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
}

.profile__ci {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
}

.profile__ci-body {
  flex: 1;
  min-width: 0;
}

.profile__ci-text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  /* The student's own text: a link wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.profile__ci-date {
  font-family: var(--font-body);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  margin-top: var(--velo-gap-2);
}

/* -- Feedback card -- */
.profile__fb {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--space-4);
}

.profile__fb-ic {
  flex-shrink: 0;
  color: var(--velo-peach-500);
  display: flex;
  align-items: center;
}

.profile__fb-body {
  flex: 1;
  min-width: 0;
}

.profile__fb-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--space-2);
}

.profile__fb-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

.profile__fb-date {
  font-family: var(--font-body);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  flex-shrink: 0;
}

.profile__fb-text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin-top: var(--velo-gap-3);
  /* The student's own text: a link wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.profile__cta {
  margin-top: var(--space-2);
}

.profile__block-cta {
  margin-top: var(--space-2);
}

/* TargetUserCard inside the two block-flow dialogs (owner Q9, PROMPT №610). */
.profile__dialog-card {
  margin-bottom: var(--space-4);
}
</style>
