<!--
  VELO Frontend -- EditPracticeView (Phase F6.2 + F6.3, fixed W-2..W-9)

  Edit an existing practice and trigger state machine transitions.
  Protected by masterStatusGuard. Rendered inside MasterShell.

  Load order:
    1. Try the master's practice lists (instant if already loaded)
    2. Fallback: GET /api/v1/practices/:id

  Editable fields (draft / scheduled only -- completed/cancelled are readonly):
    title, description, what_to_prepare, contraindications,
    scheduled_at (date+time), duration_minutes,
    timezone, max_participants, is_free, price_cents

  T-35: there is no hand-typed link of a call. A meeting that
  failed to be made is fixed with the retry action, not with a link
  that silently breaks attendance.

  State machine action buttons (below form):
    draft      -> publish (i18n:masterScreens.editPractice.actions.publish)
                  -- PATCH status=scheduled. With unsaved edits it asks first:
                  save them and publish (one PATCH), or stay (FE-527)
                  delete draft (i18n:masterScreens.editPractice.actions.deleteDraft)
                  -- DELETE (soft-delete, draft only)
    scheduled  -> cancel (i18n:masterScreens.editPractice.actions.cancelPractice)
                  -- POST /cancel (+ confirm dialog)
    live       -> cancel (same key) -- POST /cancel (+ confirm dialog)
                  (no manual scheduled->live nor live->finalize here: going live
                   and completion are auto-by-schedule/duration, pending backend.
                   The Go-live button was removed — operator 2026-06-24.)
    completed / cancelled / deleted -> readonly info banner

  After any successful mutation:
    - myPracticesChanged() to refresh the master's lists
    - navigate back to master-practices

  FE-535: leaving with unsaved edits (Back, a menu tab, the browser's back) asks
  "Discard changes?" first. Deleting the draft and cancelling the practice do not.

  Fixes:
    W-3: anyLoading computed = saving || transitioning || cancelling || deleting
         || refreshing (the server copy still loading behind a cached placeholder).
         All action buttons and Save use :disabled="anyLoading" -- prevents
         concurrent save + publish / save + cancel / etc.
    W-5: confirm dialog overlay click blocked while confirmDialog.loading is true
    W-6: price cents <-> amount string without float arithmetic (usePracticeForm).
    W-8: the date picker never offers a day before today (PracticeSchedulePicker).
    A4 V3 (PROMPT №571): direction/style options filtered to the master's own
        CONFIRMED methods, and the taxonomy rejection codes
        (direction_not_confirmed/style_not_confirmed) get the same translated
        toast as CreatePracticeView's -- both through the shared composables.

  FE-157 (stage 4, 4A): the form model, its validation and the PATCH body
  live in composables/usePracticeForm.ts, shared with CreatePracticeView --
  one validation for both screens (a moved start must lie in the future).
-->

<template>
  <!-- A locked practice (completed / cancelled / deleted) is read-only: its
       fields are disabled and take no focus, so the screen itself is the one
       keyboard stop, named by the banner -- arrow keys scroll it (WCAG 2.1.1,
       axe scrollable-region-focusable). -->
  <div
    class="edit-practice"
    :tabindex="isTerminal ? 0 : undefined"
    :role="isTerminal ? 'group' : undefined"
    :aria-labelledby="isTerminal ? lockedTextId : undefined"
  >
    <!-- Back returns to the practice screen; that screen decides where to go next
         (dashboard or practices, depending on origin) — operator 2026-06-17.
         Deep-link-safe: pop the existing detail entry (router.back) instead of
         PUSHing a new one — pushing grew history and ping-ponged edit<->detail
         (the back-loop, operator 2026-06-24). Mirror of CreatePracticeView.onBack. -->
    <VHeader :title="t('masterScreens.editPractice.title')" show-back @back="onBack" />

    <!-- Loading -->
    <div v-if="loading" class="edit-practice__loader">
      <VLoader size="lg" />
    </div>

    <!-- Error / not found -->
    <div v-else-if="!practice" class="edit-practice__content">
      <!-- 404/403: gone, Back only; any other failure is retryable (FE-242). -->
      <VEmptyState
        v-if="loadGone"
        icon="notfound"
        :title="t('masterScreens.editPractice.notFound')"
        data-testid="not-found"
      >
        <VButton size="sm" variant="outline" @click="router.push({ name: 'master-practices' })">
          {{ t('ui.back') }}
        </VButton>
      </VEmptyState>
      <VEmptyState v-else icon="warning" :title="t('common.loadError')">
        <VButton size="sm" @click="loadPractice">{{ t('common.retry') }}</VButton>
        <VButton size="sm" variant="outline" @click="router.push({ name: 'master-practices' })">
          {{ t('ui.back') }}
        </VButton>
      </VEmptyState>
    </div>

    <template v-else>
      <!-- ================================================================
           READONLY BANNER for terminal statuses
           ================================================================ -->
      <div v-if="isTerminal" class="edit-practice__readonly-banner">
        <VBadge
          v-if="masterPracticeBadge(practice.status)"
          :variant="masterPracticeBadge(practice.status)!.variant"
        >
          {{ masterPracticeBadge(practice.status)!.label }}
        </VBadge>
        <span :id="lockedTextId" class="edit-practice__readonly-text">{{
          t('masterScreens.editPractice.editLocked')
        }}</span>
      </div>

      <div class="edit-practice__content">
        <!-- ================================================================
             FORM (editable for draft / scheduled only)
             ================================================================ -->
        <fieldset
          :disabled="isTerminal || saving"
          class="edit-practice__fieldset"
          :class="{ 'edit-practice__fieldset--saving': saving }"
        >
          <!-- Decision V (2026-06-12): fields per the Edit SVG (label-above,
               white plate), WITHOUT section headings. Difficulty/timezone stay
               omitted — they are set at creation and locked afterwards (parked
               in form, not part of a PATCH, no data lost). The price came back
               with the paid option (FE-420).
               Direction/style were ADDED (operator, T2, 2026-07-15 — an
               override of the navigator's plan: not in a separate later
               batch, but right in this one). Date and the call were returned
               by logic (see the comments below). -->
          <VInput
            v-model="form.title"
            :maxlength="PRACTICE_TITLE_MAX_CHARS"
            :label="t('masterScreens.editPractice.fields.name')"
            :error="errors.title"
          />

          <!-- Direction and style from the server catalog, see CreatePracticeView.
               The stored pair stays on offer even when it has been switched off. -->
          <PracticeTaxonomyFields
            v-model:direction="form.direction"
            v-model:style="form.style"
            labelled
            :direction-name="t('masterScreens.editPractice.fields.direction')"
            :style-name="t('masterScreens.editPractice.fields.style')"
            :direction-options="directionOptions"
            :style-options="styleOptions"
            :direction-error="errors.direction || refusals.direction"
            :style-error="refusals.style"
            :direction-hint="directionHint"
            :style-hint="styleHint"
            :loading="catalogLoading"
            :failed="pickersFailed"
            @direction-picked="onDirectionChange"
            @style-picked="onStyleChange"
            @retry="retryPickers"
          />

          <!-- The service kind (BE-318). The stored kind stays on offer when it has been
               switched off; a practice stored without one stays editable. -->
          <PracticeServiceKindField
            v-model="form.service_kind"
            labelled
            :name="t('masterScreens.editPractice.fields.serviceKind')"
            :state="serviceKindState"
            :options="serviceKindOptions"
            :error="errors.service_kind || serviceKindRefusal"
            :hint="serviceKindHint"
            @picked="onServiceKindPicked"
            @retry="reloadServiceKinds"
          />

          <!-- Date — DS picker (decision V: returned by logic — rescheduling a
               practice is a normal operation; the native type=date was
               replaced with the branded picker). Time — 24h, 5-minute step.
               A moved start must lie in the future (the shared validation). -->
          <PracticeSchedulePicker
            v-model="form.date"
            kind="date"
            class="edit-practice__field"
            :label="t('masterScreens.editPractice.fields.date')"
            :placeholder="t('ui.pickerChooseDate')"
            :error="errors.date"
            error-id="err-date"
          />
          <PracticeSchedulePicker
            v-model="form.time"
            kind="time"
            class="edit-practice__field"
            :label="t('masterScreens.editPractice.fields.time')"
            :placeholder="t('masterScreens.editPractice.pickers.time')"
            :error="errors.time"
            error-id="err-time"
          />

          <VSelect
            v-model="form.duration_minutes"
            :label="t('masterScreens.editPractice.fields.duration')"
            :options="durationChoices"
            :error="errors.duration_minutes"
          />

          <VInput
            v-if="!form.is_personal"
            :model-value="form.max_participants_raw"
            :label="t('masterScreens.editPractice.fields.maxParticipants')"
            kind="numeric"
            data-testid="practice-places"
            :error="errors.max_participants"
            @update:model-value="onPlaces"
          />

          <!-- ================================================================
               Audience (P5 port, PROMPT №606; FE-24: the shared
               PracticeAudiencePicker, the same component Create uses --
               the local copy of the chips block is gone). Edit's FLAT
               layout keeps its own field label (no velo-section-title
               sections here, decision V above).
               ================================================================ -->
          <div v-if="form.is_personal" class="edit-practice__field">
            <span class="edit-practice__field-label">{{
              t('masterScreens.personal.forWhom')
            }}</span>
            <PracticeAddresseePicker
              v-model="form.addressee_user_id"
              :current-name="practice.addressee_name"
              :locked="addresseeLocked || !ownPractice"
              :locked-hint="ownPractice && !isTerminal ? t('masterScreens.personal.locked') : ''"
              :error="errors.addressee"
            />
          </div>

          <div v-else class="edit-practice__field edit-practice__audience">
            <label class="edit-practice__field-label">{{
              t('masterScreens.editPractice.fields.audience')
            }}</label>
            <!-- BE-74: a practice of a school keeps its school for good
                 (practice_school_immutable), and the backend allows such a
                 practice only the 'public'/'schools' pair
                 (check_school_audience). FE-92 put that pair into the create
                 UI (curator-on-behalf), so Edit offers the same two radios:
                 the KIND is editable, the SCHOOL is not -- schoolLocked
                 suppresses the chips; the owning school is not shown at all
                 (owner 2026-10-05). -->
            <template v-if="practice?.school_id">
              <PracticeAudiencePicker
                v-model:kind="form.audience_kind"
                v-model:group-ids="form.audience_group_ids"
                :school-id="practice.school_id"
                :groups="customGroups"
                :schools="practiceSchool"
                :allowed-kinds="SCHOOL_AUDIENCE_KINDS"
                school-locked
                :error="errors.audience_group_ids"
              />
            </template>
            <!-- A practice without a school: the classic three kinds. No
                 schools are offered -- a school cannot be given to an
                 existing practice -- so the picker's school model is a
                 constant null that never changes. Only its master edits
                 it here, so the 'students' kind reads as on Create (FE-192). -->
            <PracticeAudiencePicker
              v-else
              v-model:kind="form.audience_kind"
              v-model:group-ids="form.audience_group_ids"
              :school-id="null"
              :groups="customGroups"
              :schools="[]"
              :groups-failed="customGroupsFailed"
              :groups-loading="customGroupsLoading"
              :error="errors.audience_group_ids"
              :students-label="t('masterScreens.createPractice.audience.allMyStudents')"
              @retry-groups="reloadCustomGroups"
            />
          </div>

          <!-- Free or paid, and the price (FE-420). Locked while somebody is
               booked: the backend refuses a change then. -->
          <div class="edit-practice__field">
            <span class="edit-practice__field-label">{{
              t('masterScreens.editPractice.fields.payment')
            }}</span>
            <PracticePaymentFields
              v-model:is-free="form.is_free"
              v-model:price="form.price_raw"
              labelled
              :name="t('masterScreens.editPractice.fields.payment')"
              :paid-offered="paidOffered"
              :error="errors.price"
              :locked="priceLocked"
            />
          </div>

          <VTextarea
            v-model="form.description"
            :label="t('masterScreens.editPractice.fields.description')"
            :rows="4"
            :error="errors.description"
            autogrow
          />

          <VTextarea
            v-model="form.contraindications"
            :label="t('masterScreens.editPractice.fields.contraindications')"
            :placeholder="t('masterScreens.editPractice.placeholder.healthConditions')"
            :rows="2"
            :error="errors.contraindications"
            autogrow
          />

          <VTextarea
            v-model="form.what_to_prepare"
            :label="t('masterScreens.editPractice.fields.whatToBring')"
            :placeholder="t('masterScreens.editPractice.placeholder.whatToBring')"
            :rows="3"
            :error="errors.what_to_prepare"
            autogrow
          />

          <!-- W-3: :disabled="anyLoading" prevents Save while an action runs. -->
          <VButton
            v-if="!isTerminal"
            variant="primary"
            block
            :loading="saving"
            :disabled="anyLoading"
            @click="save(false)"
          >
            {{ t('ui.save') }}
          </VButton>
        </fieldset>

        <!-- ================================================================
             STATE MACHINE ACTIONS
             Q2=A (2026-06-12): the lifecycle transitions are KEPT TEMPORARILY
             (the Edit SVG has none) — until the Practice-detail hub (WI-B)
             takes them over. Dropping them now = leaving the master with no
             publish/complete action at all (the hub mockup has none either).
             When WI-B is built, this block migrates there.
             W-3: all buttons :disabled="anyLoading" -- prevents concurrent
             save + publish / save + cancel / save + delete etc.
             ================================================================ -->
        <div v-if="!isTerminal" class="edit-practice__actions">
          <!-- draft -> scheduled -->
          <VButton
            v-if="practice.status === 'draft'"
            variant="primary"
            block
            :loading="transitioning"
            :disabled="anyLoading"
            @click="publish"
          >
            {{ t('masterScreens.editPractice.actions.publish') }}
          </VButton>

          <!-- The Go-live button (scheduled->live) was removed (operator
               2026-06-24): it
               surfaced only because Create now auto-publishes to `scheduled`, and
               it must not live on the edit screen. Going live is auto-by-schedule
               (Zod) / lives on the practice hub, not here. -->

          <!-- The "Complete practice" and "Attendance" buttons were removed
               (operator 2026-06-17):
               finalize is non-obvious behind the edit form; a practice is meant to
               complete automatically by its duration (unless cancelled) once the
               backend implements it — see the Zod note. Attendance/check-ins stay
               reachable from the dashboard Check-ins header and the practice screen. -->

          <!-- draft -> deleted -->
          <VButton
            v-if="practice.status === 'draft'"
            variant="danger"
            block
            :loading="deleting"
            :disabled="anyLoading"
            @click="confirmDelete"
          >
            {{ t('masterScreens.editPractice.actions.deleteDraft') }}
          </VButton>

          <!-- scheduled / live -> cancelled -->
          <VButton
            v-if="practice.status === 'scheduled' || practice.status === 'live'"
            variant="danger"
            block
            :loading="cancelling"
            :disabled="anyLoading"
            @click="confirmCancel"
          >
            {{ t('masterScreens.editPractice.actions.cancelPractice') }}
          </VButton>
        </div>
      </div>

      <!-- W-5: cancel/overlay blocked while confirmDialog.loading is true (VConfirmDialog) -->
      <VConfirmDialog
        :open="confirmDialog.visible"
        :message="confirmDialog.message"
        :confirm-label="confirmDialog.confirmLabel"
        :danger="confirmDialog.danger"
        :loading="confirmDialog.loading"
        @confirm="confirmDialog.onConfirm"
        @cancel="confirmDialog.visible = false"
      />

      <!-- FE-527: compact -- at md the long confirm label overflows a 320px screen. -->
      <VConfirmDialog
        :open="publishQuestionOpen"
        :message="t('masterScreens.editPractice.confirm.unsavedPublish')"
        :confirm-label="t('masterScreens.editPractice.saveAndPublish')"
        compact-actions
        @confirm="saveAndPublish"
        @cancel="publishQuestionOpen = false"
      />

      <!-- Branded cancel-practice modal (replaces the generic confirm for cancel;
           operator SVG «Abolish the practice»). cancelPractice = real refund;
           series-scope radio inside is captured-only (→ Zod). -->
      <CancelPracticeDialog
        :open="cancelModalOpen"
        :practice="practice"
        :loading="cancelling"
        :late="lateCancel"
        @confirm="cancel"
        @cancel="cancelModalOpen = false"
      />

      <!-- FE-385: a late move of a booked practice, asked before the save. -->
      <MovePracticeDialog
        :open="lateMoveOpen"
        :late="lateMove"
        :loading="saving"
        @confirm="commitSave(lateMove.confirmation.value)"
        @cancel="lateMoveOpen = false"
      />
    </template>

    <!-- FE-535: outside the `v-else`: a failed refresh drops the form, not an open question. -->
    <DiscardChangesDialog
      :key="questionMount"
      :open="leaveGuard.confirming.value"
      @discard="leaveGuard.discard"
      @keep-editing="leaveGuard.keepEditing"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { historyHasBack, historyPosition } from '@/platform/history'
import { ref, reactive, computed, nextTick, onMounted, onUnmounted, useId, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { VHeader } from '@/components/layout'
import {
  VButton,
  VInput,
  VTextarea,
  VSelect,
  VBadge,
  VLoader,
  VEmptyState,
  VConfirmDialog,
} from '@/components/ui'
import CancelPracticeDialog from '@/components/shared/CancelPracticeDialog.vue'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import MovePracticeDialog from '@/components/shared/MovePracticeDialog.vue'
import PracticeAddresseePicker from '@/components/shared/PracticeAddresseePicker.vue'
import PracticeAudiencePicker from '@/components/shared/PracticeAudiencePicker.vue'
import PracticeTaxonomyFields from '@/components/shared/PracticeTaxonomyFields.vue'
import PracticeServiceKindField from '@/components/shared/PracticeServiceKindField.vue'
import PracticeSchedulePicker from '@/components/shared/PracticeSchedulePicker.vue'
import PracticePaymentFields from '@/components/shared/PracticePaymentFields.vue'
import type { AudienceSchoolOption } from '@/components/shared/practiceAudience'
import { useToast } from '@/composables/useToast'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useLeaveGate } from '@/composables/useLeaveGate'
import { useNow } from '@/composables/useNow'
import { useAuthStore } from '@/stores/auth'
import {
  cachedMyPractice,
  myPracticesChanged,
  useMasterProfile,
} from '@/composables/queries/master'
import { useQueryCache } from '@pinia/colada'
import {
  getPractice,
  updatePractice,
  deletePractice,
  cancelPractice,
  previewAudienceChange,
} from '@/api/practices'
import { masterPracticeBadge } from '@/utils/practiceStatus'
import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { countDraft } from '@/utils/inputRules'
import { useAppSettings } from '@/composables/queries/appSettings'
import { useLateChange } from '@/composables/useLateChange'
import { usePracticeTaxonomyOptions } from '@/composables/usePracticeTaxonomyOptions'
import { usePracticeServiceKind } from '@/composables/usePracticeServiceKind'
import { usePracticePrice } from '@/composables/usePracticePrice'
import {
  PRACTICE_TITLE_MAX_CHARS,
  SCHOOL_AUDIENCE_KINDS,
  emptyPracticeForm,
  invalidScheduleText,
  practiceSaveErrorText,
  practiceToForm,
  revealFirstFieldError,
  scheduleChanged,
  snapshotPracticeForm,
  toPracticePatch,
  usePracticeCustomGroups,
  priceChanged,
  usePracticeForm,
  durationOptions,
  practiceLimits,
  type PracticeFormLimits,
  type PracticeFormValues,
} from '@/composables/usePracticeForm'
import type { LateChangeConfirmation, PracticeResponse } from '@/api/types'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryCache = useQueryCache()
const authStore = useAuthStore()
const now = useNow(60_000)
const { profile: masterProfile, failed: profileFailed, reload: reloadProfile } = useMasterProfile()

const practiceId = routeParam(route, 'id')

// Back to the practice screen. Deep-link-safe: if there's history, pop to the
// detail entry that pushed us here (avoids the edit<->detail back-loop); else
// (cold deep-link) push the detail route. Mirror of CreatePracticeView.onBack.
function onBack(): void {
  if (historyHasBack()) router.back()
  else void router.push({ name: 'master-practice-detail', params: { id: practiceId } })
}

// -- Practice data --
const practice = ref<PracticeResponse | null>(null)
const loading = ref(false)
/** True while the authoritative `getPractice` runs behind a cached placeholder. */
const refreshing = ref(false)

// -- Action loading states --
const saving = ref(false)
const lockedTextId = useId()
const transitioning = ref(false)
const cancelling = ref(false)
const deleting = ref(false)

/** FE-527: Publish was pressed over unsaved edits, and the question is on show. */
const publishQuestionOpen = ref(false)

// Branded cancel modal (Q3=A, 2026-06-12).
const cancelModalOpen = ref(false)
// FE-385: the word a late cancellation or move of a booked practice needs.
const lateCancel = useLateChange()
const lateMove = useLateChange()
const lateMoveOpen = ref(false)

// W-3: single guard covering all mutually exclusive actions.
// Every action button and the Save button use :disabled="anyLoading".
// Prevents concurrent save + publish, save + cancel, etc.
const anyLoading = computed(
  () =>
    saving.value || transitioning.value || cancelling.value || deleting.value || refreshing.value,
)

// -- Confirm dialog state --
const confirmDialog = reactive({
  visible: false,
  message: '',
  confirmLabel: t('ui.confirm'),
  danger: false,
  loading: false,
  onConfirm: (): void => {
    /* filled per use */
  },
})

/**
 * What the form held right after the last populate from the server. `save`
 * diffs against it, so a PATCH carries only what the master changed and
 * cannot overwrite a field somebody else edited meanwhile with a stale value.
 */
let baseline: PracticeFormValues | null = null

// P5 port (PROMPT №606): this master's own custom groups, for the
// specific-groups (i18n:practice.audience.groups) multi-select. Re-resolves
// the name->id selection once they land, in case populateForm() already ran
// against an empty list.
const {
  groups: customGroups,
  loading: customGroupsLoading,
  failed: customGroupsFailed,
  reload: reloadCustomGroups,
} = usePracticeCustomGroups(() => resolveAudienceGroupIds())

// -- Form state (populated from the practice on load) and validation: the
// shared practice-form model (usePracticeForm), the same rules as create.
// The start must lie in the future only when the schedule itself changed:
// that is exactly when the PATCH carries scheduled_at, the one case the
// backend refuses a past start (see usePracticeForm's header). A practice
// that has already started stays editable in every other field.
// FE-436: the instance's bounds, only for a value the PATCH would carry (the
// server checks only what it is sent: a practice made under other bounds stays
// editable in every other field).
const appSettings = useAppSettings()
function changedLimits(v: PracticeFormValues): PracticeFormLimits {
  const all = practiceLimits(appSettings.value)
  const same = (key: 'duration_minutes' | 'max_participants_raw'): boolean =>
    baseline !== null && v[key] === baseline[key]
  return {
    ...(same('duration_minutes') ? {} : { duration: all.duration }),
    ...(same('max_participants_raw') ? {} : { maxParticipants: all.maxParticipants }),
  }
}
const { form, errors, validate } = usePracticeForm(emptyPracticeForm(), (v) => ({
  checkFuture: scheduleChanged(v, baseline),
  limits: changedLimits(v),
  // While the groups are unread (running or failed), the saved "groups" audience
  // cannot be resolved to ids: that must not block saving an unrelated edit.
  groupsUnread:
    (customGroupsFailed.value || customGroupsLoading.value) &&
    v.audience_kind === (practice.value?.audience_kind ?? 'public'),
  directionOptional: !practice.value?.direction,
  addresseeOptional: !practice.value?.addressee_user_id,
  priceUntouched: baseline !== null && !priceChanged(v, baseline),
  storedTexts: baseline ?? undefined,
}))
const durationChoices = computed(() =>
  durationOptions(practiceLimits(appSettings.value).duration, form.duration_minutes),
)

function onPlaces(typed: string): void {
  form.max_participants_raw = countDraft(typed, form.max_participants_raw)
}

// BE-74 + FE-92: a school practice's KIND is editable, but only within the
// pair the backend accepts (SCHOOL_AUDIENCE_KINDS) -- the same pair the
// curator-on-behalf create flow offers. The SCHOOL itself never changes, so
// the picker gets exactly the practice's own school (which makes
// audienceOptions() offer the pair) with schoolLocked on: no chips.
const practiceSchool = computed<AudienceSchoolOption[]>(() => {
  const p = practice.value
  if (!p?.school_id) return []
  return [{ id: p.school_id, name: p.school_name ?? '' }]
})

// -- Derived --
const isTerminal = computed(
  (): boolean =>
    practice.value?.status === 'completed' ||
    practice.value?.status === 'cancelled' ||
    practice.value?.status === 'deleted',
)

// A4 V3 (PROMPT №571): direction/style options filtered to the confirmed
// methods, same composable and fail-CLOSED posture as CreatePracticeView.
// Before this, Edit offered the WHOLE active catalogue unfiltered and the
// master only learned from the backend's raw rejection on save.
//
// BE-63: the OTHER manager the backend accepts on PATCH is the school's
// curator, and for a foreign practice it validates direction/style against
// the OWNER's confirmed methods (_assert_master_confirmed_taxonomy) -- so
// the pickers must offer the owner's set, not the editor's. The detail
// response carries it directly (practice.master_methods, get_practice()'s
// outer join). The practices-list cache rows carry master_methods [] by
// contract ("list endpoints pass []"), and a cache hit is always the
// CALLER's own practice (GET /masters/me/practices) -- for those the
// profile fallback reads the same set. A curator therefore never reaches
// this filter without the owner's methods on the practice.
const {
  directionOptions,
  styleOptions,
  directionHint,
  styleHint,
  refusals,
  catalogLoading,
  catalogFailed,
  reloadCatalog,
  onDirectionChange,
  onStyleChange,
  clearRefusals,
  takeRefusal,
} = usePracticeTaxonomyOptions(
  form,
  () =>
    practice.value?.master_methods?.length
      ? practice.value.master_methods
      : masterProfile.value?.methods,
  () =>
    practice.value
      ? { direction: practice.value.direction ?? '', style: practice.value.style ?? '' }
      : null,
)

// FE-396 (BE-318): the service-kind picker. The stored kind stays on offer, and
// the field is optional here: the backend checks only a change of the kind.
const {
  state: serviceKindState,
  options: serviceKindOptions,
  hint: serviceKindHint,
  refusal: serviceKindRefusal,
  reload: reloadServiceKinds,
  onPicked: onServiceKindPicked,
  clearRefusal: clearServiceKindRefusal,
  takeRefusal: takeServiceKindRefusal,
} = usePracticeServiceKind(form, () => practice.value?.service_kind ?? '')

// FE-256: the options stay closed until the caller's profile has answered
// (usePracticeTaxonomyOptions), whichever methods they are filtered by; when
// that read or the catalog's failed, the empty picker would read as "no
// direction allowed", so the pickers give way to an error with Retry.
const pickersFailed = computed(() => catalogFailed.value || profileFailed.value)
function retryPickers(): void {
  if (catalogFailed.value) void reloadCatalog()
  if (profileFailed.value) void reloadProfile()
}

// FE-420: free or paid and the price, as on create. A practice stored paid keeps
// "paid" even without the option `payments`.
const { paidOffered } = usePracticePrice(form, () => practice.value?.is_free === false)
// FE-444: the person of a personal practice. The backend refuses a change once
// they are booked, the practice has left draft / scheduled, or a scheduled one
// has reached its start (addressee_locked). The list to pick from is the
// caller's students, so only the master picks.
const ownPractice = computed(() => practice.value?.master_id === authStore.user?.id)
const addresseeLocked = computed(
  () =>
    (practice.value?.status !== 'draft' && practice.value?.status !== 'scheduled') ||
    (practice.value.status === 'scheduled' &&
      Date.parse(practice.value.scheduled_at) <= now.value) ||
    (practice.value.current_participants ?? 0) > 0,
)
// The backend refuses a change of price while somebody is booked (400).
const priceLocked = computed(
  () => !isTerminal.value && (practice.value?.current_participants ?? 0) > 0,
)
// A booking learned of after the master touched the price (behind the cached
// placeholder, or on Save): the stored values come back, the rest stays typed.
watch(priceLocked, (locked) => {
  if (!locked || !baseline) return
  form.is_free = baseline.is_free
  form.price_raw = baseline.price_raw
})

// -- Populate form from practice --
function populateForm(p: PracticeResponse): void {
  Object.assign(form, practiceToForm(p), {
    // Difficulty has no field here (set at creation, decision V), so a
    // practice stored without one takes a default that keeps the shared
    // validation satisfied. A practice without a direction stays without one
    // (rules.directionOptional) until the master picks it.
    difficulty: p.difficulty ?? 'beginner',
  })
  // PracticeResponse carries audience_group_NAMES, not ids (see the field's
  // docstring in api/generated.ts) -- CheckinView composes a message from
  // the names directly and never needed ids, so the backend never added an
  // id list to this response. Resolving name -> id against customGroups is
  // safe: create_group() 409s on a duplicate name for the SAME master
  // (groups_service.py:416-424), so a name uniquely identifies one of this
  // master's groups.
  resolveAudienceGroupIds()
  baseline = snapshotPracticeForm(form)
}

// Resolve form.audience_kind === 'groups' names -> ids once customGroups is
// available. A no-op (leaves the selection empty) if either side isn't
// ready yet -- called again once customGroups.value is populated.
function resolveAudienceGroupIds(): void {
  if (form.audience_kind !== 'groups' || !practice.value) return
  const names = new Set(practice.value.audience_group_names ?? [])
  form.audience_group_ids = customGroups.value.filter((g) => names.has(g.name)).map((g) => g.id)
  // Resolving ids is part of loading, not an edit: keep the diff base in step.
  if (baseline) baseline.audience_group_ids = [...form.audience_group_ids]
}

// -- Load practice --
/** The load failed with 404/403: the practice is gone, a retry cannot help. */
const loadGone = ref(false)

async function loadPractice(): Promise<void> {
  loadGone.value = false
  // The form is always filled from the server (`getPractice`): the list cache
  // may be stale (another editor, a status change) and a PATCH built from it
  // would write old values back. The cached row is only a placeholder that
  // spares the master a spinner; Save stays disabled until the fetch lands.
  const cached = cachedMyPractice(queryCache, practiceId)
  if (cached) {
    practice.value = cached
    populateForm(cached)
    refreshing.value = true
  } else {
    loading.value = true
  }
  try {
    const fresh = await getPractice(practiceId)
    applyFresh(fresh)
  } catch (e) {
    // A failed refresh keeps the placeholder visible but unsaveable would be
    // a trap: drop it so the master sees the error state, not stale data.
    practice.value = null
    loadGone.value = e instanceof ApiResponseError && (e.status === 404 || e.status === 403)
    toast.error(extractApiError(e, t('practice.loadFailed')))
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

onMounted(loadPractice)

/**
 * Replace the placeholder with the server record. Fields the master already
 * edited on top of the placeholder keep their edits; everything else takes
 * the fresh value, and the diff base becomes the fresh state.
 */
function applyFresh(fresh: PracticeResponse): void {
  const before = baseline
  const edited = before ? snapshotPracticeForm(form) : null
  practice.value = fresh
  populateForm(fresh)
  if (!before || !edited) return
  const target = form as unknown as Record<string, unknown>
  const typedBefore = before as unknown as Record<string, unknown>
  const typedEdited = edited as unknown as Record<string, unknown>
  for (const key of Object.keys(typedEdited)) {
    if (JSON.stringify(typedEdited[key]) !== JSON.stringify(typedBefore[key])) {
      target[key] = typedEdited[key]
    }
  }
}

// -- Audience-narrowing warning (owner Q15, PROMPT №613) --
//
// True iff the FORM's audience differs from what's currently SAVED on
// `practice.value` -- gates the stranded-bookers check below so it only
// ever runs on an actual audience change, never on an unrelated save (e.g.
// title-only). Since FE-157 the PATCH carries the audience pair only when
// it changed (toPracticePatch), but the check stays keyed on the saved practice.
function audienceChanged(): boolean {
  if (!practice.value) return false
  const savedKind = practice.value.audience_kind ?? 'public'
  if (form.audience_kind !== savedKind) return true
  // A school practice's kind is editable within the public/'schools'
  // pair (see the template); either way, with the kind unchanged only a
  // change of groups is left to detect.
  if (form.audience_kind !== 'groups') return false

  // Same name -> id resolution resolveAudienceGroupIds() already uses --
  // recomputed fresh here (not read off `form`, which may have already
  // been edited) so this reflects what's actually SAVED, not the pending edit.
  const savedNames = new Set(practice.value.audience_group_names ?? [])
  const savedIds = new Set(
    customGroups.value.filter((g) => savedNames.has(g.name)).map((g) => g.id),
  )
  if (form.audience_group_ids.length !== savedIds.size) return true
  return form.audience_group_ids.some((id) => !savedIds.has(id))
}

// -- Save --
/** Set by `save`: Publish asked for this save, so its PATCH carries the status too. */
let publishOnSave = false
/** The PATCH is on its way: it goes on with what was typed, whoever leaves (FE-233). */
let patching = false
/** How many times the edits were dropped: a save started before that stops (FE-535). */
let discards = 0
/** The screen is gone: a refused PATCH has no field or dialog left to answer in. */
let screenLeft = false
onUnmounted(() => {
  screenLeft = true
})

async function save(publish: boolean): Promise<void> {
  publishOnSave = publish
  if (!validate()) {
    await revealFirstFieldError()
    return
  }
  if (saving.value) return

  if (audienceChanged()) {
    saving.value = true
    const dropped = discards
    let preview
    try {
      preview = await previewAudienceChange(practiceId, {
        audience_kind: form.audience_kind,
        group_ids: form.audience_kind === 'groups' ? form.audience_group_ids : [],
      })
    } catch (e) {
      saving.value = false
      if (discards !== dropped) return
      toast.error(extractApiError(e, t('masterScreens.editPractice.error.checkAudience')))
      return
    }
    // FE-535: nothing is written over the open question, or after "Discard".
    await questionAnswered()
    saving.value = false
    if (discards !== dropped) return

    // Owner Q15: warn ONLY when the count is above zero -- a narrowing
    // that strands nobody saves silently, same as today.
    if (preview.stranded_count > 0) {
      // Owner-picked wording (PROMPT №614, wording B): three facts -- how
      // many, why, and that the booking survives (the fact that stops the
      // master over-panicking). The NOUN's forms come from the CLDR pipe
      // key plural.bookedNoun (a Russian substantivized participle whose
      // 2-4 and 5+ forms are IDENTICAL, so
      // the 3-way split collapses to a binary one there). That same
      // one-vs-rest split also governs the sentence's verb/pronoun
      // agreement in Russian (the singular vs plural verb and pronoun
      // forms), which no noun triple covers --
      // so the SENTENCE branches on count === 1 directly (strandedHeadOne /
      // strandedHeadMany) rather than threading variants through a helper.
      const n = preview.stranded_count
      const noun = t('masterScreens.editPractice.plural.bookedNoun', n)
      confirmDialog.message =
        n === 1
          ? t('masterScreens.editPractice.confirm.strandedHeadOne', { n, noun }) +
            t('masterScreens.editPractice.confirm.single')
          : t('masterScreens.editPractice.confirm.strandedHeadMany', { n, noun }) +
            t('masterScreens.editPractice.confirm.plural')
      confirmDialog.confirmLabel = t('masterScreens.editPractice.saveAnyway')
      confirmDialog.danger = false
      confirmDialog.onConfirm = () => {
        void saveUnlessLate()
      }
      confirmDialog.visible = true
      return
    }
  }

  await saveUnlessLate()
}

/** The questions a save asks first: the stranded bookers, the late move. */
function closeConfirms(): void {
  confirmDialog.visible = false
  lateMoveOpen.value = false
}

/** Whether the form moves a booked practice late, by its old start or by the new one (FE-385). */
function asksAboutLateMove(): boolean {
  const p = practice.value
  if (!p || !baseline) return false
  const movedTo = toPracticePatch(form, baseline, false)?.scheduled_at
  if (!movedTo || Date.parse(movedTo) === Date.parse(p.scheduled_at)) return false
  return lateMove.ask(p.current_participants, [p.scheduled_at, movedTo])
}

/** Save, or first ask for the master's word when the move is a late one. */
async function saveUnlessLate(): Promise<void> {
  if (asksAboutLateMove()) {
    closeConfirms()
    lateMoveOpen.value = true
    return
  }
  await commitSave()
}

async function commitSave(word?: LateChangeConfirmation): Promise<void> {
  if (saving.value) return
  saving.value = true
  confirmDialog.loading = true
  clearRefusals()
  clearServiceKindRefusal()
  const publish = publishOnSave
  let body: ReturnType<typeof toPracticePatch> = null
  try {
    const patch = baseline ? toPracticePatch(form, baseline, audienceChanged()) : null
    if (patch === undefined) {
      toast.error(invalidScheduleText())
      return
    }
    // The edits and the status travel in one PATCH: the backend applies it
    // whole or not at all, so a refused edit is never published (FE-527).
    body = publish ? { ...patch, status: 'scheduled' } : patch
    if (body === null) {
      // Nothing differs from the server record: no request, no lost-update risk.
      closeConfirms()
      toast.success(t('ui.saved'))
      return
    }
    // The values this PATCH carries; once it succeeds they are what the
    // server holds, so the next Save diffs against them. Taken BEFORE the
    // request: an edit made while it is in flight stays unsaved.
    const sent = snapshotPracticeForm(form)
    patching = true
    const updated = await updatePractice(
      practiceId,
      word ? { ...body, late_change: word } : body,
    ).finally(() => {
      patching = false
    })
    practice.value = updated
    baseline = sent
    closeConfirms()
    if (publish) toast.success(t('masterScreens.editPractice.toast.published'))
    else toast.success(t('ui.saved'))
    await myPracticesChanged(queryCache)
    if (publish) void router.push({ name: 'master-practices' })
  } catch (e) {
    const fallback = publish
      ? t('masterScreens.editPractice.toast.publishFailed')
      : t('masterScreens.editPractice.toast.saveFailed')
    if (screenLeft) {
      toast.error(practiceSaveErrorText(e, fallback))
      return
    }
    if (lateMove.demanded(e)) {
      closeConfirms()
      lateMoveOpen.value = true
      return
    }
    // A catalog refusal reads next to its field, not as a toast -- and not
    // behind the audience confirmation that may have sent the save.
    if (takeRefusal(e) || takeServiceKindRefusal(e)) {
      closeConfirms()
      await revealFirstFieldError()
    } else if (body?.price_cents !== undefined && (await bookedMeanwhile(e))) {
      closeConfirms()
      toast.error(t('practice.price.locked'))
    } else {
      toast.error(practiceSaveErrorText(e, fallback))
    }
  } finally {
    saving.value = false
    confirmDialog.loading = false
  }
}

/**
 * Whether a refused change of price was refused for a booking (400
 * `active_bookings`, BE-404). The record is read again: the participants it
 * reports lock the price (priceLocked).
 */
async function bookedMeanwhile(e: unknown): Promise<boolean> {
  if (!(e instanceof ApiResponseError) || e.status !== 400) return false
  const fresh = await getPractice(practiceId).catch(() => null)
  if (!fresh?.current_participants || !practice.value) return false
  practice.value = { ...practice.value, current_participants: fresh.current_participants }
  return true
}

// -- Publish: draft -> scheduled --
/** Whether the form holds something the server record does not. */
function hasUnsavedEdits(): boolean {
  return baseline !== null && toPracticePatch(form, baseline, audienceChanged()) !== null
}

function saveAndPublish(): void {
  // Closed before the save: a field that fails validation must be seen.
  publishQuestionOpen.value = false
  void save(true)
}

async function publish(): Promise<void> {
  if (anyLoading.value) return
  // The status alone would drop what is typed: ask before the edits travel with it.
  if (hasUnsavedEdits()) {
    publishQuestionOpen.value = true
    return
  }
  transitioning.value = true
  try {
    const updated = await updatePractice(practiceId, { status: 'scheduled' })
    practice.value = updated
    toast.success(t('masterScreens.editPractice.toast.published'))
    await myPracticesChanged(queryCache)
    void router.push({ name: 'master-practices' })
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.editPractice.toast.publishFailed')))
  } finally {
    transitioning.value = false
  }
}

// -- Leaving with unsaved edits (FE-535) --
// Back, a menu tab and the browser's back all pass the route's leave guard. It
// refuses the move at once and asks; "discard" makes the same move again.
// Refusing (not holding the navigation) keeps the history on this screen, however
// many times Back is pressed over the question.
/** The practice is deleted or cancelled: nothing is left to keep. */
let practiceGone = false
const screenPosition = historyPosition()
let leaveAgain: (() => void) | null = null

function leavingDropsEdits(): boolean {
  // No practice: a failed load dropped the form, and the edits with it.
  return !practiceGone && !patching && practice.value !== null && hasUnsavedEdits()
}

const leaveGuard = useDiscardGuard({
  dirty: leavingDropsEdits,
  onDiscard: () => {
    discards++
    if (baseline) Object.assign(form, snapshotPracticeForm(baseline))
    leaveAgain?.()
  },
})

// Teleported overlays paint in the order they were mounted. The question is mounted
// anew for each ask, so it covers a dialog or a sheet that is already open.
const questionMount = ref(0)

function askToLeave(): void {
  if (leaveGuard.confirming.value) return
  questionMount.value++
  // Closed on its first frame, so it enters as every other dialog does.
  void nextTick(leaveGuard.ask)
}

/** Resolves once no question is open. */
function questionAnswered(): Promise<void> {
  if (!leaveGuard.confirming.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(leaveGuard.confirming, () => {
      stop()
      resolve()
    })
  })
}

// An action that changes something before it leaves (the role switch of the
// side menu) asks here: the leave guard would come too late.
useLeaveGate((proceed) => {
  if (!leavingDropsEdits()) return false
  leaveAgain = proceed
  askToLeave()
  return true
})

onBeforeRouteLeave((to) => {
  if (!leavingDropsEdits()) return true
  // A history step has moved the browser already (the router moves it back on a
  // refusal); a push has not.
  const steps = (historyPosition() ?? 0) - (screenPosition ?? 0)
  leaveAgain = steps ? () => router.go(steps) : () => void router.push(to)
  askToLeave()
  return false
})

// -- Confirm cancel: open the branded modal (CancelPracticeDialog). --
function confirmCancel(): void {
  if (practice.value) {
    lateCancel.ask(practice.value.current_participants, [practice.value.scheduled_at])
  }
  cancelModalOpen.value = true
}

// -- Cancel: scheduled/live -> cancelled (full refund). Driven by the branded
//    modal; uses the `cancelling` flag (modal :loading). --
async function cancel(scope: 'this' | 'this_and_future'): Promise<void> {
  if (cancelling.value) return
  cancelling.value = true
  try {
    const updated = await cancelPractice(practiceId, scope, lateCancel.confirmation.value)
    practiceGone = true
    practice.value = updated
    cancelModalOpen.value = false
    toast.success(t('masterScreens.editPractice.toast.cancelledRefunded'))
    await myPracticesChanged(queryCache)
    void router.push({ name: 'master-practices' })
  } catch (e) {
    // The modal asks for what the server wants to hear. It is opened anew: the
    // master may have closed it before the answer came.
    if (lateCancel.demanded(e)) {
      cancelModalOpen.value = true
      return
    }
    toast.error(extractApiError(e, t('masterScreens.editPractice.toast.cancelFailed')))
  } finally {
    cancelling.value = false
  }
}

// -- Confirm delete --
function confirmDelete(): void {
  confirmDialog.message = t('masterScreens.editPractice.draft.deleteConfirm')
  confirmDialog.confirmLabel = t('ui.delete')
  confirmDialog.danger = true
  confirmDialog.visible = true
  confirmDialog.onConfirm = () => {
    void remove()
  }
}

// -- Delete: draft -> deleted (soft) --
async function remove(): Promise<void> {
  if (confirmDialog.loading) return
  confirmDialog.loading = true
  try {
    await deletePractice(practiceId)
    practiceGone = true
    confirmDialog.visible = false
    toast.success(t('masterScreens.editPractice.toast.draftDeleted'))
    await myPracticesChanged(queryCache)
    void router.push({ name: 'master-practices' })
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.editPractice.toast.deleteFailed')))
  } finally {
    confirmDialog.loading = false
  }
}
</script>

<style scoped>
.edit-practice {
  min-height: 100%;
  background: transparent;
  display: flex;
  flex-direction: column;
}

.edit-practice__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-12) 0;
}

/* -- Readonly banner -- */
.edit-practice__readonly-banner {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--velo-glass-blue-15);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}

.edit-practice__readonly-text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-muted);
}

/* -- Content -- */
.edit-practice__content {
  flex: 1;
  /* F-5 rail sync: ride MobileLayout's 24px rail (no local h-padding).
     Top trimmed to sit closer to the header (operator 2026-06-17). */
  padding: var(--space-2) 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

/* -- Fieldset reset -- (flat field list; spacing via each field's own
   margin-bottom, so gap is 0 to avoid double spacing). -- */
.edit-practice__fieldset {
  border: none;
  padding: 0;
  margin: 0;
  /* A fieldset never shrinks below its content (min-inline-size: min-content):
     a long option label (a service kind named at length) would push the whole
     form past the screen edge. */
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}

/* Keyboard ring of a locked screen (see the template note on the root). */
.edit-practice:focus-visible {
  outline: 2px solid var(--velo-border-input-focus);
  outline-offset: -2px;
}

.edit-practice__fieldset:disabled {
  pointer-events: none;
}

/* A save in flight dims the form for its moment. A locked practice is not dimmed: its values
   must read on the page's background (FE-556). */
.edit-practice__fieldset--saving {
  opacity: 0.6;
}

/* VChip has no disabled look of its own: in a locked practice the group chips fade like the
   radios beside them, or they would read as pressable (FE-556). */
.edit-practice__fieldset:disabled:not(.edit-practice__fieldset--saving) :deep(.v-chip) {
  cursor: default;
  opacity: 0.5;
}

/* -- A labelled field outside the DS inputs: the date/time pickers
   (PracticeSchedulePicker, which owns the plate) and the audience block. -- */
.edit-practice__field {
  margin-bottom: var(--space-4);
}

/* Each field carries its own 16px below; a field's note goes back under it. */
.edit-practice :deep(.practice-taxonomy__hint) {
  margin-top: calc(-1 * var(--space-2));
}

.edit-practice__field-label {
  display: block;
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  margin-bottom: var(--space-2);
}

/* -- Actions section (no "Actions" label/divider — just the buttons; operator
   EP-B2). The --space-5 content gap separates them from Save (i18n:ui.save)
   above. -- */
.edit-practice__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* (confirm dialog now provided by <VConfirmDialog>) */
</style>
