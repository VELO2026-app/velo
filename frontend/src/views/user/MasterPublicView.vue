<!--
  VELO Frontend -- MasterPublicView (Calendar iteration, S-4)

  Public master profile shown to users who tap the more link (i18n:ui.more)
  on a practice's
  master card (frame 4). Figma node 541:2065:
    - Hero card: avatar, name, the experience pill
      (i18n:user.screens.masterPublic.experienceLine), bio -- in the
      client's language when the answer has a translation, with the note
      (i18n:user.screens.masterPublic.bio.translated) and the switch to the
      own words (FE-487). The verified check badge is hidden product-wide
      (owner 2026-10-03)
    - Two stat cards: practices_count
      (i18n:user.screens.masterPublic.practicesLabel) / reviews_count
      (i18n:user.screens.masterPublic.reviewsLabel)
    - Methods accordion (i18n:user.screens.masterPublic.methodsSection;
      method chips)
    - Topics accordion (i18n:user.screens.masterPublic.topicsSection, BE-314):
      the master's shown topics, only where the instance asks masters for them
      (settings `master_topics_enabled`); no section otherwise, or where the
      master has none
    - Education accordion (i18n:education.title, FE-405): the documents an
      admin has checked, a tap opens the scan; no section without them -- the
      answer lists none where the instance does not show them (setting
      `education_documents_public`)
    - Practice languages accordion (FE-400, owner 2026-12-21;
      i18n:user.screens.editProfile.languages.title): language chips, absent
      when the master names none
    - Upcoming-practices nav row
      (i18n:user.screens.masterPublic.sections.upcoming, owner 2026-09-30)
      -> the stacked
      user-calendar-master route (the master's practice calendar)
    - Analytics accordion (i18n:user.screens.masterPublic.analyticsSection),
      curator-of-the-school only (?schoolId=):
      PLACEHOLDER until the curator-analytics contract exists
    - Nearest practices (i18n:user.screens.masterPublic.sections.nearest):
      plain heading + up to 5 upcoming-practice cards
      (owner 2026-09-30 -- the collapsed accordion is retired; reuses
      getPractices with master_id -- no new endpoint, no dedicated store).
      Owner 2026-10-03: in the curator's school context (?schoolId=) only the
      master's practices in THAT school are listed -- a larger page is fetched
      and filtered client-side by the practices' school_id (the public
      feed has no school param); the upcoming-practices nav row
      (i18n:user.screens.masterPublic.sections.upcoming) hands ?schoolId to
      the master calendar for the same filter.
    - The write-to-master button (i18n:common.writeMessage, owner 2026-12-16,
      FE-468) after the nearest practices -> the message composer.
    - The «⋯» menu, in the curator's school context only: change role
      (i18n:user.screens.masterPublic.role.switchCta, BE-59) and block
      (i18n:common.block, BE-79 (2)).

  Backend: GET /api/v1/masters/:id (MasterPublicResponse). Only verified
  masters resolve; 404 otherwise -> the not-found title
  (i18n:user.screens.masterPublic.notFound; no retry, nothing to
  retry). A 5xx/network failure is a DIFFERENT empty state -- the
  load-failed title (i18n:common.loadFailed) with a retry control
  (i18n:common.retry) -- since the master may well exist
  (B11 item 2, PROMPT №587; before this both collapsed into the single
  not-found state).

  Route: /user/masters/:id  (name: user-master-public)
-->

<template>
  <div class="master-public">
    <VHeader :title="t('user.screens.masterPublic.title')" show-back @back="router.back()">
      <!-- The ⋯ menu holds only the curator's actions, so it exists only in the
           school context (the roster's master rows navigate here with
           ?schoolId=): change role
           (i18n:user.screens.masterPublic.role.switchCta, BE-59 demote) and
           block (i18n:common.block, BE-79 (2) block). -->
      <template v-if="schoolContext" #action>
        <VMenu :aria-label="t('user.screens.masterPublic.actionsAria')">
          <template #default="{ close }">
            <VMenuItem
              :icon="IconPen"
              :ariaLabel="t('user.screens.masterPublic.role.switchCta')"
              @click="onRoleClick(close)"
            />
            <VMenuItem
              :icon="IconLock"
              :ariaLabel="t('common.block')"
              danger
              @click="onBlockClick(close)"
            />
          </template>
        </VMenu>
      </template>
    </VHeader>

    <!-- Loading -->
    <div v-if="loading" class="master-public__loader">
      <VLoader size="lg" />
    </div>

    <!-- Not found (404): the master genuinely doesn't exist / isn't verified. -->
    <VEmptyState
      v-else-if="notFound"
      icon="warning"
      :title="t('user.screens.masterPublic.notFound')"
      :description="error ?? undefined"
    >
      <VButton size="sm" @click="router.back()">{{ t('ui.back') }}</VButton>
    </VEmptyState>

    <!-- Server/network error (B11 item 2): distinct from "not found" -- this
         master may well exist, the load just failed and is worth retrying. -->
    <VEmptyState
      v-else-if="error || !profile"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error ?? undefined"
    >
      <VButton size="sm" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <!-- Content -->
    <div
      v-else
      class="master-public__content"
      :class="{ 'master-public__content--with-cta': schoolContext }"
    >
      <!-- Hero -->
      <VCard class="master-public__hero" padding="none">
        <!-- No verification checkmark on the avatar: hidden product-wide
             (owner 2026-10-03). -->
        <VAvatar :url="profile.avatar_url ?? ''" :name="displayName" size="xl" />

        <h1 class="master-public__name">{{ displayName }}</h1>

        <div v-if="profile.experience_years != null" class="master-public__pills">
          <span class="master-public__pill">
            {{ t('user.screens.masterPublic.experienceLine', profile.experience_years) }}
          </span>
        </div>

        <!-- The About text in the client's language (FE-487, BE-394): the
             automatic translation when the answer has one, with a note and a
             switch to the master's own words and back. No translation (the
             text is already in this language, not ready yet, failed): the own
             words, with neither the note nor the switch. -->
        <p v-if="shownBio" class="master-public__bio">{{ shownBio }}</p>
        <p v-if="bioTranslated" class="master-public__bio-note">
          <span v-if="!showOriginalBio">{{ t('user.screens.masterPublic.bio.translated') }}</span>
          <button
            type="button"
            class="master-public__bio-toggle"
            @click="showOriginalBio = !showOriginalBio"
          >
            {{
              showOriginalBio
                ? t('user.screens.masterPublic.bio.showTranslation')
                : t('user.screens.masterPublic.bio.showOriginal')
            }}
          </button>
        </p>
      </VCard>

      <!-- Stats -->
      <div class="master-public__stats">
        <VStatCard
          layout="row"
          :value="profile.practices_count"
          :label="t('user.screens.masterPublic.practicesLabel', profile.practices_count)"
        />
        <VStatCard
          layout="row"
          :value="profile.reviews_count"
          :label="t('user.screens.masterPublic.reviewsLabel', profile.reviews_count)"
        />
      </div>

      <!-- Methods accordion (owner 2026-09-30: ALWAYS renders -- like
           the nearest-practices section
           (i18n:user.screens.masterPublic.sections.nearest), the section
           never disappears; default-open, an empty
           profile gets the honest note, the header stays as the entry
           point). -->
      <VAccordion :title="t('user.screens.masterPublic.methodsSection')" default-open>
        <div v-if="profile.methods?.length" class="master-public__chips">
          <VTag
            v-for="(chip, i) in methodChips"
            :key="`${i}:${chip.label}`"
            :variant="TAG_VARIANTS[i % TAG_VARIANTS.length]"
          >
            <component :is="chip.icon" :size="12" aria-hidden="true" />
            {{ chip.label }}
          </VTag>
        </div>
        <p v-else class="master-public__note">{{ t('user.screens.masterPublic.methods.empty') }}</p>
      </VAccordion>

      <!-- Education (FE-405): every document in the answer is a checked one. -->
      <VAccordion v-if="documents.length" :title="t('education.title')" default-open>
        <div class="master-public__documents">
          <EducationDocumentRow
            v-for="doc in documents"
            :key="doc.id"
            :document="doc"
            @open="viewing = doc.id"
          />
        </div>
      </VAccordion>

      <!-- Topics (BE-314): what a client can come with. -->
      <VAccordion
        v-if="topics.length"
        :title="t('user.screens.masterPublic.topicsSection')"
        default-open
      >
        <div class="master-public__chips master-public__chips--topics">
          <VTag
            v-for="(topic, i) in topics"
            :key="topic.id"
            :variant="TAG_VARIANTS[i % TAG_VARIANTS.length]"
          >
            {{ topic.label }}
          </VTag>
        </div>
      </VAccordion>

      <!-- Practice languages (FE-400, owner 2026-12-21): a section of its own,
           like the methods, and no section when the master names none. The
           title is the profile editor's, so a brand's wording for it applies
           here too. -->
      <VAccordion
        v-if="languageNames.length"
        :title="t('user.screens.editProfile.languages.title')"
        default-open
      >
        <div class="master-public__chips">
          <VTag
            v-for="(name, i) in languageNames"
            :key="`${i}:${name}`"
            :variant="TAG_VARIANTS[i % TAG_VARIANTS.length]"
          >
            {{ name }}
          </VTag>
        </div>
      </VAccordion>

      <!-- Upcoming practices
           (i18n:user.screens.masterPublic.sections.upcoming,
           owner 2026-09-30): nav row to the stacked
           master-practice calendar. A row, not an accordion -- it only
           navigates. -->
      <button type="button" class="master-public__nav" @click="goToCalendar">
        <span class="master-public__nav-label">{{
          t('user.screens.masterPublic.sections.upcoming')
        }}</span>
        <IconChevronRight :size="16" />
      </button>

      <!-- Analytics (i18n:user.screens.masterPublic.analyticsSection):
           curator-of-THIS-school only (the ?schoolId= marker).
           PLACEHOLDER until the curator-analytics contract exists (same
           pattern as the blocked-members tab,
           i18n:user.screens.schoolMembers.tabs.blocked) -- no endpoint
           serves a member master's
           figures to the school curator yet. -->
      <VAccordion v-if="schoolContext" :title="t('user.screens.masterPublic.analyticsSection')">
        <p class="master-public__note">
          {{ t('user.screens.masterPublic.analyticsStub') }}
        </p>
      </VAccordion>

      <!-- Nearest practices
           (i18n:user.screens.masterPublic.sections.nearest,
           owner 2026-09-30): the title ALWAYS shows --
           with cards when the master has scheduled practices, with the honest
           none-planned note
           (i18n:user.screens.masterPublic.sections.nonePlanned) when not
           (≤5 cards; the collapsed
           accordion from operator 2026-06-05 is retired; the ⋯ menu keeps
           floating above). show-date: the practices fall on different
           days. -->
      <section class="master-public__upcoming">
        <h2 class="master-public__section-title">
          {{ t('user.screens.masterPublic.sections.nearest') }}
        </h2>
        <!-- "Nothing planned" is said only by an answer that has none: while
             the practices are on their way the section shows a loader
             (the profile may land first -- the two leave in parallel). -->
        <div v-if="upcomingLoading" class="master-public__upcoming-loader">
          <VLoader size="sm" />
        </div>
        <div v-else-if="upcoming.length" class="master-public__practices">
          <CalendarPracticeCard
            v-for="p in upcoming"
            :key="p.id"
            :practice="p"
            show-date
            @click="goToPractice"
          />
        </div>
        <!-- A failed list is not "nothing planned" (FE-242): say so, offer Retry. -->
        <VEmptyState v-else-if="upcomingFailed" icon="warning" :title="t('common.loadError')">
          <VButton size="sm" variant="secondary" @click="upcomingQuery.refetch()">{{
            t('common.retry')
          }}</VButton>
        </VEmptyState>
        <p v-else class="master-public__note">
          {{ t('user.screens.masterPublic.sections.nonePlanned') }}
        </p>
      </section>

      <!-- In the place of the old ask-a-question button (FE-468). Secondary
           in the school context: the create-practice CTA is the primary
           action there. -->
      <WriteToMasterButton
        :master-id="masterId"
        :name="displayName"
        :variant="schoolContext ? 'secondary' : 'primary'"
      />
    </div>

    <DocumentViewer v-model="viewing" :documents="documents" :load="loadDocument" />

    <!-- Create practice (i18n:user.screens.masterPublic.createPractice,
         owner 2026-09-30): hangs above the tab bar,
         curator-of-THIS-school only (?schoolId=). Same §1.6 hand-off as the
         school page: master AND school go to the create flow (FE-92). -->
    <div v-if="schoolContext" class="master-public__cta">
      <VButton variant="primary" block size="lg" @click="goCreatePractice">
        {{ t('user.screens.masterPublic.createPractice') }}
      </VButton>
    </div>

    <!-- Change role (i18n:user.screens.masterPublic.role.switchCta) for a
         SCHOOL MASTER (owner ruling 2026-09-30). The
         radio preselects the member's current role (master); choosing
         student (i18n:user.screens.masterPublic.role.student) is a DEMOTE
         request -- its contract does not exist yet
         (§7.1 №6 + BE-59's extensible field), so confirm is a marked no-op
         (info toast) and the copy stays a draft. -->
    <VModal :open="roleOpen" :show-close="false" @close="onRoleClose">
      <div class="master-public__role">
        <h2 class="master-public__role-title">
          {{ t('user.screens.masterPublic.role.switchCta') }}
        </h2>
        <TargetUserCard :name="displayName" :avatar-url="profile?.avatar_url ?? null" />
        <p class="master-public__role-sub">{{ t('user.screens.masterPublic.role.chooseTitle') }}</p>
        <VRadioGroup v-model="roleKind" :options="roleOptions" />
        <div class="master-public__role-actions">
          <VButton variant="danger" block @click="onRoleClose">{{ t('ui.cancel') }}</VButton>
          <VButton
            variant="primary"
            block
            :loading="demoting"
            :disabled="roleConfirmDisabled"
            @click="onRoleConfirm"
          >
            {{ t('user.screens.masterPublic.change') }}
          </VButton>
        </div>
      </div>
    </VModal>

    <!-- Block confirm (owner ruling 2026-09-30: blocking covers masters too).
         Confirm sends POST …/members/{id}/block (BE-79 (2)); the copy is
         DSGN-10 popup 1 verbatim (FE-97, owner-approved 2026-11-03). -->
    <VConfirmDialog
      :open="blockConfirmOpen"
      :title="t('user.screens.masterPublic.block.confirmTitle')"
      :message="blockCopy"
      :confirm-label="t('common.block')"
      danger
      warning-panel
      cancel-variant="primary"
      @confirm="onBlockConfirm"
      @cancel="blockConfirmOpen = false"
    >
      <TargetUserCard :name="displayName" :avatar-url="profile?.avatar_url ?? null" />
    </VConfirmDialog>

    <!-- Post-block (DSGN-10 popup 2, FE-97): mirrors the student-profile
         chain verbatim -- warning panel WITHOUT the icon + compact pills.
         The report CTA (i18n:user.screens.masterPublic.report.cta) opens the
         report form; dismissing leaves the profile
         the way the curator came in. Shown after the server's 204 only. -->
    <VConfirmDialog
      :open="blockedDialogOpen"
      :title="t('user.screens.masterPublic.block.doneTitle')"
      :message="t('user.screens.masterPublic.block.doneText')"
      :confirm-label="t('user.screens.masterPublic.report.cta')"
      :cancel-label="t('user.screens.masterPublic.report.dismiss')"
      compact-actions
      warning-panel
      :warning-panel-icon="false"
      danger
      cancel-variant="primary"
      @confirm="onReportOfferAccept"
      @cancel="leaveAfterBlock"
    >
      <div class="master-public__block-card">
        <TargetUserCard :name="displayName" :avatar-url="profile?.avatar_url ?? null" />
      </div>
    </VConfirmDialog>

    <ReportUserSheet
      :open="reportOpen"
      :student-id="masterId"
      :student-name="displayName"
      :student-avatar-url="profile?.avatar_url ?? null"
      @close="onReportClose"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import {
  MASTER_UPCOMING_LIMIT,
  masterUpcomingQuery,
  publicMasterQuery,
} from '@/composables/queries/publicMaster'
import { useAuthStore } from '@/stores/auth'
import { isTakenByAnother } from '@/utils/format'
import { screenQueryState } from '@/composables/queries/screenState'
import { useTaxonomyCatalog } from '@/composables/queries/taxonomy'
import { useAppSettings } from '@/composables/queries/appSettings'
import { useRoute, useRouter } from 'vue-router'
import { optionalRouteParam } from '@/router/routeParam'
import {
  VLoader,
  VEmptyState,
  VButton,
  VAccordion,
  VTag,
  VAvatar,
  VStatCard,
  VCard,
  VConfirmDialog,
  VMenu,
  VMenuItem,
  VModal,
  VRadioGroup,
} from '@/components/ui'
import { VHeader } from '@/components/layout'
import { IconChevronRight, IconLock, IconPen } from '@/components/icons'
import DocumentViewer from '@/components/shared/DocumentViewer.vue'
import EducationDocumentRow from '@/components/shared/EducationDocumentRow.vue'
import CalendarPracticeCard from '@/components/shared/CalendarPracticeCard.vue'
import ReportUserSheet from '@/components/shared/ReportUserSheet.vue'
import WriteToMasterButton from '@/components/shared/WriteToMasterButton.vue'
import TargetUserCard from '@/components/shared/TargetUserCard.vue'
import { getPublicDocumentFile } from '@/api/masters'
import { blockSchoolMember, demoteSchoolMaster } from '@/api/schools'
import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { methodChipFor } from '@/utils/methodChips'
import { orderedLanguages, practiceLanguageName } from '@/utils/languages'
import type { MasterPublicResponse, PracticeResponse } from '@/api/types'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const auth = useAuthStore()

const masterId = computed(() => optionalRouteParam(route, 'id') ?? '')
// The roster's master rows navigate here with ?schoolId= -- the curator's
// school context (see the school-context actions below).
const schoolId = computed(() => String(route.query.schoolId ?? ''))
const schoolContext = computed(() => schoolId.value !== '')

// -- Page state (Pinia Colada, FE-166 step 6: queries/publicMaster.ts) --
//
// Two queries leave together: the profile paints as soon as it lands, the
// upcoming practices when theirs does. Each master id has its own entries,
// so a slow answer for the previous master (B11 item 2: a route reuse, A's
// page -> B's) lands in A's entry, never on this screen.
const masterQuery = useQuery(() => publicMasterQuery(masterId.value))
const upcomingQuery = useQuery(() =>
  masterUpcomingQuery({ masterId: masterId.value, schoolId: schoolId.value }),
)
const masterState = screenQueryState(masterQuery)

/** B11 item 2: 404 (master genuinely doesn't exist) is a DIFFERENT state
 *  from a 5xx/network failure (server down, worth retrying) -- collapsing
 *  them both into the not-found title
 *  (i18n:user.screens.masterPublic.notFound) told the user to give up on a
 *  master who might well exist. Derived from the error's own status, no
 *  backend field added. A 404 wins over a cached copy: the master is gone. */
const notFound = computed(() => {
  const e = masterQuery.error.value
  return e instanceof ApiResponseError && e.status === 404
})
const profile = computed<MasterPublicResponse | null>(() =>
  notFound.value ? null : (masterQuery.data.value ?? null),
)
/** Nothing to show yet and an answer awaited (the first load, a retry after a failure). */
const loading = computed(() => masterQuery.status.value === 'pending' || masterState.loading.value)
/** The error text of a load with nothing to show (a 404 or a failure). */
const error = computed<string | null>(() => {
  if (profile.value || !masterQuery.error.value) return null
  return extractApiError(
    masterQuery.error.value,
    notFound.value
      ? t('user.screens.masterPublic.profileUnavailable')
      : t('user.screens.masterPublic.tryLater'),
  )
})
/**
 * The upcoming cards, without the sessions somebody else has taken (FE-453).
 * A failure is non-fatal -- the profile renders without them.
 */
const upcoming = computed<PracticeResponse[]>(() =>
  (upcomingQuery.data.value ?? [])
    .filter((p) => !isTakenByAnother(p, auth.user?.id))
    .slice(0, MASTER_UPCOMING_LIMIT),
)
/** No answer yet and one on its way: neither the cards nor the "nothing planned" note. */
const upcomingLoading = computed(
  () =>
    upcomingQuery.data.value === undefined &&
    (upcomingQuery.status.value === 'pending' || upcomingQuery.asyncStatus.value === 'loading'),
)

const upcomingFailed = screenQueryState(upcomingQuery).failed

function retry(): void {
  void masterQuery.refetch()
  void upcomingQuery.refetch()
}

const displayName = computed(
  () => profile.value?.display_name ?? t('user.screens.masterPublic.role.master'),
)

// The About text (FE-487, BE-394): `bio` is the master's own words,
// `bio_translated` their automatic translation into the viewer's language --
// null when none is shown (same language, not ready, failed). A translation
// without own words to switch back to is not offered.
const bioTranslated = computed(() =>
  profile.value?.bio ? profile.value.bio_translated || null : null,
)
/** The viewer asked for the master's own words instead of the translation. */
const showOriginalBio = ref(false)
const shownBio = computed(() =>
  bioTranslated.value && !showOriginalBio.value
    ? bioTranslated.value
    : (profile.value?.bio ?? null),
)
// Another master on the same screen (a route reuse) opens on the translation again.
watch(masterId, () => {
  showOriginalBio.value = false
})

// Topics (BE-314): the answer alone does not say whether to show them -- an
// admin can give a master topics on an instance that asks masters for none.
const settings = useAppSettings()
const topics = computed(() =>
  settings.value.master_topics_enabled ? (profile.value?.topics ?? []) : [],
)

// Education documents (FE-405): the checked ones, an empty list where the
// instance does not show them.
const documents = computed(() => profile.value?.education_documents ?? [])
/** The document open in the viewer. */
const viewing = ref<string | null>(null)
const loadDocument = (id: string): Promise<Blob> => getPublicDocumentFile(masterId.value, id)

// Method, topic and language tags cycle through three tints (same as MasterCard).
const TAG_VARIANTS = ['blue', 'pink', 'sand'] as const

// -- Curator's school-context actions (owner ruling 2026-09-30) ---------------
//
// The roster's master rows navigate here with ?schoolId= -- that marker turns
// on the action menu for the curator of THAT school. The plain public profile
// (any other entry) renders no menu. Change role
// (i18n:user.screens.masterPublic.role.switchCta) is the BE-59 demote
// (wired); block (i18n:common.block) sends the BE-79 block (wired,
// BE-79 (2)).

const roleOpen = ref(false)
type MemberKind = 'student' | 'master'
const roleKind = ref<MemberKind>('master')
const roleOptions: { value: MemberKind; label: string }[] = [
  { value: 'student', label: t('user.screens.masterPublic.role.student') },
  { value: 'master', label: t('user.screens.masterPublic.role.master') },
]
const roleConfirmDisabled = computed(() => roleKind.value === 'master')

function onRoleClick(close: () => void): void {
  close()
  roleKind.value = 'master'
  roleOpen.value = true
}

function onRoleClose(): void {
  roleOpen.value = false
}

// The demote (BE-59 B1): a school master becomes a student of THIS school.
// No consent asked (owner ruling) -- the backend notifies the person. The
// confirm is demote-only (roleConfirmDisabled guards the master pick), the
// API is idempotent 204, so a double tap is harmless.
const demoting = ref(false)

async function onRoleConfirm(): Promise<void> {
  if (demoting.value) return
  demoting.value = true
  try {
    await demoteSchoolMaster(schoolId.value, masterId.value)
    roleOpen.value = false
    toast.success(t('user.screens.masterPublic.toast.roleChanged'))
  } catch (e) {
    toast.error(extractApiError(e, t('user.screens.masterPublic.toast.roleFailed')))
  } finally {
    demoting.value = false
  }
}

const blockConfirmOpen = ref(false)

const blockCopy = t('user.screens.masterPublic.block.warning')

function onBlockClick(close: () => void): void {
  close()
  blockConfirmOpen.value = true
}

// BE-79 (2): 204 -> the DSGN-10 popup 2 chain (FE-97) -- the report offer
// first, leaving the profile only when the curator dismisses it (or closes
// the report form). 404 -> not a member any more -> the same way back.
// Anything else (409, 403 in user mode -- the server decides by the CURRENT
// role, network) -> the error toast, stay.
const blocking = ref(false)
const blockedDialogOpen = ref(false)
const reportOpen = ref(false)

async function onBlockConfirm(): Promise<void> {
  if (blocking.value) return
  blocking.value = true
  try {
    await blockSchoolMember(schoolId.value, masterId.value)
    blockConfirmOpen.value = false
    blockedDialogOpen.value = true
  } catch (e) {
    blockConfirmOpen.value = false
    if (e instanceof ApiResponseError && e.status === 404) {
      toast.error(t('user.screens.masterPublic.toast.alreadyLeftSchool'))
      router.back()
      return
    }
    toast.error(extractApiError(e, t('user.screens.masterPublic.toast.blockFailed')))
  } finally {
    blocking.value = false
  }
}

function leaveAfterBlock(): void {
  blockedDialogOpen.value = false
  router.back()
}

function onReportOfferAccept(): void {
  blockedDialogOpen.value = false
  reportOpen.value = true
}

// The report sheet is reached only after a block: closing it leaves too.
function onReportClose(): void {
  reportOpen.value = false
  router.back()
}

// The method strings are recognized against the catalog; reading it here
// re-renders the chips once it lands.
useTaxonomyCatalog()

// FE-61/62: one chip = direction icon + SHORT skill label. The direction word
// embedded in a style label (a master-data string, e.g. a silence-meditation
// style name under the Meditation direction) is stripped so a pill never
// says the word twice (FE-64) — see utils/methodChips.ts.
const methodChips = computed(() => (profile.value?.methods ?? []).map(methodChipFor))

// Stored values are endonyms: each is named in the interface language
// (FE-416), in the order the instance offers them (FE-458).
const languageNames = computed(() =>
  orderedLanguages(profile.value?.languages ?? []).map(practiceLanguageName),
)

function goToPractice(id: string): void {
  void router.push({ name: 'practice-detail', params: { id } })
}

// The upcoming-practices row: the stacked MASTER-practice calendar. The
// curator's school context travels along (?schoolId) -- the calendar then shows
// only this master's practices in THAT school (owner 2026-10-03).
function goToCalendar(): void {
  void router.push({
    name: 'user-calendar-master',
    params: { masterId: masterId.value },
    ...(schoolContext.value ? { query: { schoolId: schoolId.value } } : {}),
  })
}

// The hanging create-practice CTA: §1.6 hand-off naming the master --
// the create flow preselects (and locks) this master from the query. FE-92:
// the school travels too -- the backend creates for another master only IN
// a school (BE-102), and the CTA exists only in the school context.
function goCreatePractice(): void {
  void router.push({
    name: 'master-practice-new',
    query: { masterId: masterId.value, schoolId: schoolId.value },
  })
}
</script>

<style scoped>
.master-public {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.master-public__upcoming-loader {
  display: flex;
  justify-content: center;
  padding: var(--space-4) 0;
}

.master-public__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-8) 0;
}

.master-public__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  /* The horizontal padding comes from the shell (--velo-rail-pad-x=24) as on
   * every screen; only the vertical one is set locally -- otherwise there
   * would be double padding and the content would sit narrower than on the
   * other screens (operator 2026-06-04). */
  padding: var(--space-4) 0;
}

/* Hero */
.master-public__hero {
  padding: var(--space-5) var(--space-4);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2);
}

.master-public__name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: 0;
}

.master-public__pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
}

.master-public__pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-full);
  /* The light-blue fill and the text step the skin sets for it (--velo-blue-100/400).
     Owner 2026-12-21 (FE-245): gold text #4C6589 on #E2F0FD, Goodo #345778 on
     #D8D2FF; the gold #619CD2 of 2026-09-30 was under 4.5:1. */
  background: var(--velo-blue-100);
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-blue-400);
}

.master-public__bio {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.6;
  margin: var(--space-1) 0 0;
}

/* The translation note and the switch to the own words (FE-487): one small
   line under the text, centred like the hero. */
.master-public__bio-note {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: center;
  gap: 0 var(--space-2);
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.master-public__bio-toggle {
  padding: var(--space-1) 0;
  border: none;
  background: none;
  font: inherit;
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

/* Stats — two compact baseline-row VStatCards (layout="row"), each flexes equally. */
.master-public__stats {
  display: flex;
  gap: var(--space-3);
}

.master-public__stats > * {
  flex: 1;
}

/* Sections */
.master-public__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.master-public__documents {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* A topic's name is the admin's own, up to 100 characters: it wraps. */
.master-public__chips--topics :deep(.v-tag) {
  white-space: normal;
}

/* The change-role popup (owner ruling 2026-09-30): title / who / role picker
   / pills -- the same skeleton the school student profile uses. */
.master-public__role {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.master-public__role-title {
  margin: 0;
  text-align: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
}

.master-public__role-sub {
  margin: 0;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
}

.master-public__role-actions {
  display: flex;
  gap: var(--space-2);
}

/* Post-block dialog: air between the who-card (slot content) and the warning
   panel -- VConfirmDialog spaces only its own elements (same as the student
   profile's block card). */
.master-public__block-card {
  margin-bottom: var(--space-3);
}

/* The upcoming-practices nav row (owner 2026-09-30): card plate, label
   + chevron, tap-only. */
.master-public__nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  /* Same vertical rhythm + font size as the page's :deep(.v-accordion__header)
     (text-base) -- the three panel headers must read identically. */
  padding: var(--space-3) var(--space-4);
  /* Header parity: the accordion header's text-base line makes it ~58px --
     match it so the label reads at the same optical size. */
  min-height: 58px;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  color: var(--velo-text-primary);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  cursor: pointer;
}

.master-public__nav :deep(svg) {
  color: var(--velo-text-muted);
}

.master-public__note {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.6;
  margin: 0;
}

/* The hanging curator CTA (owner 2026-09-30): the dock is HIDDEN in this
   mode (UserShell's isMasterCuratorRoute), so the button takes the dock's
   own place -- same floor (--space-8) + safe area, on the content rail. The
   content reserves matching tail room via --with-cta. */
.master-public__cta {
  position: fixed;
  left: var(--velo-rail-pad-x);
  right: var(--velo-rail-pad-x);
  bottom: calc(var(--space-8) + var(--velo-safe-bottom));
  z-index: var(--z-sticky);
}

.master-public__content--with-cta {
  padding-bottom: var(--size-cta-clearance);
}

/* Nearest practices: plain heading, --text-base like the other panel
   headers (owner 2026-09-30), cards always open -- no accordion. */
.master-public__section-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: 0 0 var(--space-3);
}

.master-public__practices {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.master-public__actions {
  margin-top: var(--space-2);
}

/* The methods accordion: a white card plate (the same technique as the
   accordions on the practice screen; local, without touching the shared
   VAccordion). */
:deep(.v-accordion) {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  border-bottom: none;
  overflow: hidden;
}

:deep(.v-accordion__header) {
  padding: var(--space-3) var(--space-4);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

:deep(.v-accordion__body) {
  padding: 0 var(--space-4) var(--space-3);
}

:deep(.v-accordion__arrow) {
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
}
</style>
