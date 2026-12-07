<!--
  VELO Frontend -- MasterSummaryView (Master DS, 2026-06-11; E6 wiring PROMPT №420)

  The weekly summary (i18n:masterScreens.masterSummary.title) — what the
  master reaches from the dashboard summary card (i18n:ui.more). Rendered
  inside MasterShell.

  E6 = three pieces (insight + key feedbacks + needs attention). Recon
  (PROMPT №420) found two of three already real, just not wired together on
  this one screen:
    - insight: HONEST STUB. No AI provider exists in this project (backend/
      app/modules/ai/ is a Protocol + MockAIService, explicitly out-of-MVP-
      scope) -- operator 2026-07-15: AI work is Zod's, once the infra exists.
    - key feedbacks: REAL as of this batch. GET /masters/me/reviews
      (MasterReviewItem) already carries a real reviewer user_id (E1
      "remainder", already shipped -- the roadmap doc calling this open was
      stale), so cards are fully navigable to the student profile. No new
      backend needed -- same endpoint AnalyticsView's needs-attention section
      (i18n:masterScreens.analytics.sections.attention)
      already calls, just without the attention=true filter (this section
      wants a highlight reel, not only the negative bucket).
    - needs attention: was ALREADY real (E5, GET /masters/me/students) before
      this batch -- untouched here.
-->

<template>
  <div class="summary">
    <VHeader
      :title="t('masterScreens.masterSummary.title')"
      show-back
      @back="router.push({ name: 'master-dashboard' })"
    />

    <div class="summary__content">
      <!-- AI insight (honest placeholder — no AI provider exists in this
           project yet; Zod builds this once the infra lands). -->
      <h2 class="velo-section-title">
        {{ t('masterScreens.masterSummary.aiWeeklyInsights') }}
      </h2>
      <VCard>
        <p class="summary__insight">{{ insight }}</p>
      </VCard>

      <!-- Key feedbacks (REAL: GET /masters/me/reviews, cross-practice named
           feed, E1's user_id makes each card navigable). -->
      <h2 class="velo-section-title">{{ t('masterScreens.masterSummary.keyReviews') }}</h2>
      <div v-if="feedbacksLoading" class="summary__attn-state">
        <VLoader />
      </div>
      <VEmptyState
        v-else-if="feedbacksError"
        icon="warning"
        :title="t('common.loadFailed')"
        :description="feedbacksError"
      >
        <VButton size="sm" variant="outline" @click="loadFeedbacks">{{
          t('common.retry')
        }}</VButton>
      </VEmptyState>
      <template v-else>
        <div
          v-for="(item, i) in keyFeedbacks"
          :key="i"
          class="summary__feedback"
          role="button"
          tabindex="0"
          @click="goStudentFromReview(item)"
          @keydown.enter.space.prevent="goStudentFromReview(item)"
        >
          <component :is="MOOD_SCALE_ICON[item.rating]" :size="36" />
          <div class="summary__feedback-body">
            <div class="summary__feedback-name">{{ item.reviewer_name }}</div>
            <div class="summary__feedback-practice">{{ item.practice_title }}</div>
            <div v-if="item.comment" class="summary__feedback-quote">«{{ item.comment }}»</div>
          </div>
        </div>
        <VEmptyState
          v-if="keyFeedbacks.length === 0"
          variant="note"
          :title="t('masterScreens.masterSummary.reviewsAppearWhen')"
        />
      </template>

      <!-- Needs attention (REAL: the master's students with needs_attention).
           Each row taps through to the real student profile; the message button
           is @click.stop so it does not navigate. -->
      <h2 class="velo-section-title">{{ t('masterScreens.masterSummary.needsAttention') }}</h2>
      <div v-if="attnLoading" class="summary__attn-state">
        <VLoader />
      </div>
      <VEmptyState
        v-else-if="attnError"
        icon="warning"
        :title="t('common.loadFailed')"
        :description="attnError"
      >
        <VButton size="sm" variant="outline" @click="loadStudents">{{ t('common.retry') }}</VButton>
      </VEmptyState>
      <template v-else>
        <div
          v-for="student in needsAttention"
          :key="student.id"
          class="summary__attn summary__attn--clickable"
          role="button"
          tabindex="0"
          @click="openProfile(student)"
          @keydown.enter.space.prevent="openProfile(student)"
        >
          <VAvatar :name="student.name" size="md" />
          <div class="summary__attn-body">
            <div class="summary__attn-name">{{ student.name }}</div>
            <div class="summary__attn-meta">
              {{ t('masterScreens.masterCommon.practicesCount', { n: student.practices_count }) }}
            </div>
            <span class="summary__attn-badge"
              ><IconWarning :size="14" />{{
                t('masterScreens.masterSummary.needsAttentionSingular')
              }}</span
            >
          </div>
          <button
            class="summary__msg"
            :aria-label="t('common.writeMessage')"
            @click.stop="openMessage(student.id, student.name)"
          >
            <IconMessages :size="22" />
          </button>
        </div>
        <VEmptyState
          v-if="needsAttention.length === 0"
          icon="group"
          :title="t('masterScreens.masterSummary.allWell')"
          :description="t('masterScreens.masterSummary.attentionAppearHere')"
        />
        <p v-if="!studentsComplete" class="summary__partial">
          {{
            t('masterScreens.masterSummary.checkedOf', {
              shown: students.length,
              total: studentsTotal,
            })
          }}
        </p>
      </template>
    </div>

    <SendMessageModal
      :open="msgOpen"
      :student-id="msgId"
      :name="msgName"
      @close="msgOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import { VCard, VAvatar, VLoader, VEmptyState, VButton } from '@/components/ui'
import { IconMessages, IconWarning } from '@/components/icons'
import SendMessageModal from '@/components/shared/SendMessageModal.vue'
import { getStudents, getMasterReviews } from '@/api/masters'
import { useAllPages } from '@/composables/useAllPages'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import type { StudentListItem, MasterReviewItem } from '@/api/types'

const router = useRouter()

// -- HONEST STUB: no AI provider exists in this project (backend/app/
//    modules/ai/ is a Protocol + MockAIService, explicitly out-of-MVP-scope)
//    -- operator 2026-07-15: AI work is Zod's, once that infra lands. --
const insight = ref(t('masterScreens.masterSummary.summaryAfterConnect'))

// -- Key feedbacks — REAL (E6, PROMPT №420): GET /masters/me/reviews, same
//    cross-practice named feed AnalyticsView's needs-attention section
//    (i18n:masterScreens.analytics.sections.attention) uses, but
//    WITHOUT the attention=true filter -- this section is a highlight reel
//    (positive included), not only the attention zones. The zone's face
//    via the shared utils/ratingIcons MOOD_SCALE_ICON (BE-77). --
const FEEDBACKS_PAGE = 3
const keyFeedbacks = ref<MasterReviewItem[]>([])
const feedbacksLoading = ref(true)
const feedbacksError = ref('')

async function loadFeedbacks(): Promise<void> {
  feedbacksLoading.value = true
  feedbacksError.value = ''
  try {
    const res = await getMasterReviews(FEEDBACKS_PAGE, 0, false)
    keyFeedbacks.value = res.items
  } catch {
    feedbacksError.value = t('common.tryAgain')
  } finally {
    feedbacksLoading.value = false
  }
}

// user_id is real on MasterReviewItem (E1 remainder, already shipped) --
// mirrors AnalyticsView.goStudent.
function goStudentFromReview(item: MasterReviewItem): void {
  void router.push({
    name: 'master-student-profile',
    params: { id: item.user_id },
    query: { name: item.reviewer_name },
  })
}

// -- Needs attention (i18n:masterScreens.masterSummary.needsAttention) — REAL
//    (E5: GET /masters/me/students). Same source as MasterStudentsView,
//    every page of it (FE-260: the first page alone missed students past
//    it); show only students flagged needs_attention. --
const {
  items: students,
  total: studentsTotal,
  complete: studentsComplete,
  loading: attnLoading,
  failed: attnFailed,
  load: loadStudents,
} = useAllPages<StudentListItem>(getStudents, true)
const attnError = computed(() => (attnFailed.value ? t('common.tryAgain') : ''))
onMounted(() => {
  void loadStudents()
  void loadFeedbacks()
})

const needsAttention = computed((): StudentListItem[] =>
  students.value.filter((s) => s.needs_attention),
)

// The detail endpoint carries no name → pass it forward (mirror MasterStudentsView).
function openProfile(student: StudentListItem): void {
  void router.push({
    name: 'master-student-profile',
    params: { id: student.id },
    query: { name: student.name },
  })
}

const msgOpen = ref(false)
const msgId = ref('')
const msgName = ref('')
function openMessage(id: string, name: string): void {
  msgId.value = id
  msgName.value = name
  msgOpen.value = true
}
</script>

<style scoped>
.summary {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.summary__content {
  flex: 1;
  /* F-5 rail sync: ride MobileLayout's 24px rail (no local h-padding). */
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.summary__insight {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  line-height: 1.55;
}

/* -- Key feedbacks (tappable card → student profile; mirrors AnalyticsView's
   .analytics__attention shape, no message-button action here). -- */
.summary__feedback {
  width: 100%;
  text-align: left;
  font: inherit;
  cursor: pointer;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--velo-card-padding-x);
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
  transition: opacity var(--transition-fast);
}

.summary__feedback:active {
  opacity: 0.85;
}

.summary__feedback-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  /* A name or a link with no break wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.summary__feedback-name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

.summary__feedback-practice {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
}

.summary__feedback-quote {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  font-style: italic;
}

/* Loader while the students fetch is in flight. */
.summary__attn-state {
  display: flex;
  justify-content: center;
  padding: var(--space-6) 0;
}

/* -- Needs-attention row (mirrors MasterStudentsView .students__row) -- */
.summary__attn {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--space-4);
}

.summary__attn--clickable {
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.summary__attn--clickable:active {
  opacity: 0.85;
}

.summary__attn-body {
  flex: 1;
  min-width: 0;
}

.summary__attn-name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  /* A name with no break wraps inside the row instead of panning the screen (FE-352). */
  overflow-wrap: anywhere;
}

.summary__partial {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  text-align: center;
}

.summary__attn-meta {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin-top: var(--velo-gap-2);
}

/* Needs-attention chip (i18n:masterScreens.masterSummary.needsAttentionSingular) — same DS treatment as MasterStudentsView. */
.summary__attn-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--velo-card-gap-icon-title);
  margin-top: var(--velo-gap-6);
  padding: var(--velo-gap-3) var(--velo-gap-11);
  border-radius: var(--velo-radius-badge);
  background: var(--velo-warning-bg);
  color: var(--velo-peach-500);
  font-size: var(--velo-fs-14);
}

.summary__attn-badge svg {
  color: var(--velo-warning);
}

.summary__msg {
  width: var(--velo-size-46);
  height: var(--velo-size-46);
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-primary);
  color: var(--velo-white);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

.summary__msg:active {
  opacity: 0.85;
}
</style>
