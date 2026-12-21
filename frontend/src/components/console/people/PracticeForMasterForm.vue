<!--
  VELO Frontend -- PracticeForMasterForm (FE-451)

  The admin's form of a practice for one verified master (BE-373): the fields
  of the master's own create form (PracticeFormFields) with everything taken
  from the chosen master, not from the admin:

    - direction / style: the master's confirmed methods, read against the
      admin's catalog (it holds the master's private directions too);
    - audience: everyone, the master's students, a school or company. The
      API gives no admin the master's groups, so "specific groups" is not
      offered; it names no school the master belongs to either, so every
      active one is (the server refuses one that is not the master's);
    - a personal practice: the person is one of the master's students (GET
      /admin/masters/{id}/students, FE-492); no one-time link, it is the
      master's to hand out;
    - the draft: kept per admin AND master, never the admin's own one;
    - the timezone: no admin read carries the master's, so it is a field here,
      starting from the admin's own zone;
    - templates: none, the API lists no master's practices to an admin.

  The practice is born published and the master gets one message, so there is
  no publish step. After the send: the practice's console card; a repeat that
  turned out to be a draft of the master's goes back to the master.
-->

<template>
  <div class="practice-for-master">
    <Banner
      v-if="showDraftBanner"
      variant="info"
      :title="t('masterScreens.createPractice.draft.resumeConfirm')"
    >
      <template #body>
        <p class="practice-for-master__note">
          {{ t('masterScreens.createPractice.draft.resumeText') }}
        </p>
        <div class="practice-for-master__row">
          <VButton variant="secondary" size="sm" @click="onRestoreDraft">{{
            t('masterScreens.createPractice.draft.restore')
          }}</VButton>
          <VButton variant="ghost" size="sm" @click="discardDraft">{{
            t('masterScreens.createPractice.draft.startOver')
          }}</VButton>
        </div>
      </template>
    </Banner>

    <div class="create-practice__fields">
      <!-- Whose practice this is: fixed, the card the admin came from. -->
      <div class="create-practice__section">
        <h2 class="velo-section-title">{{ t('masterScreens.createPractice.fields.master') }}</h2>
        <VCard class="create-practice__repeat" padding="none">
          <div class="create-practice__repeat-title" data-testid="practice-for-master-name">
            {{ masterDisplayName(master) }}
          </div>
        </VCard>
      </div>

      <PracticeFormFields
        :fields="fields"
        :pickers-failed="catalog.failed.value"
        :about-placeholder="t('console.masters.newPractice.about')"
        personal-offered
        @retry-pickers="reloadCatalog"
      >
        <template #schedule-extra>
          <div class="practice-for-master__zone">
            <span class="practice-for-master__zone-name" data-testid="practice-for-master-zone">
              {{ t('console.masters.newPractice.timezone') }}: {{ form.timezone }} ({{
                formatUtcOffset(form.timezone)
              }})
            </span>
            <VButton
              variant="ghost"
              size="sm"
              data-testid="practice-for-master-zone-change"
              @click="zoneOpen = true"
              >{{ t('console.masters.newPractice.changeTimezone') }}</VButton
            >
          </div>
          <p class="practice-for-master__note">
            {{ t('console.masters.newPractice.timezoneNote') }}
          </p>
        </template>

        <template #addressee>
          <PracticeAddresseePicker
            v-model="form.addressee_user_id"
            :error="errors.addressee"
            :read="readStudents"
            :empty-hint="t('console.masters.newPractice.noStudents')"
            hide-invite
            drop-unknown
          />
        </template>

        <template #audience>
          <PracticeAudiencePicker
            v-model:kind="form.audience_kind"
            v-model:group-ids="form.audience_group_ids"
            v-model:school-id="form.audience_school_id"
            :groups="[]"
            :schools="schools"
            :schools-failed="schoolsOn && schoolsFailed"
            :schools-loading="schoolsOn && schoolsLoading"
            :allowed-kinds="AUDIENCE_KINDS"
            :error="errors.audience_group_ids"
            :students-label="t('console.masters.newPractice.students')"
            @retry-schools="schoolsQuery.refetch()"
          />
          <p class="practice-for-master__note practice-for-master__note--inset">
            {{ t('console.masters.newPractice.noGroups') }}
          </p>
          <p
            v-if="form.audience_kind === 'schools'"
            class="practice-for-master__note practice-for-master__note--inset"
          >
            {{ t('console.masters.newPractice.allSchools') }}
          </p>
        </template>
      </PracticeFormFields>
    </div>

    <VButton variant="primary" block size="lg" :loading="submitting" @click="submit">
      {{ t('masterScreens.createPractice.submit') }}
    </VButton>

    <VModal :open="zoneOpen" @close="zoneOpen = false">
      <TimezoneCityPicker
        v-if="zoneOpen"
        :model-value="form.timezone"
        @update:model-value="pickZone"
      />
    </VModal>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VCard, VModal } from '@/components/ui'
import Banner from '@/components/shared/Banner.vue'
import PracticeAddresseePicker from '@/components/shared/PracticeAddresseePicker.vue'
import PracticeAudiencePicker from '@/components/shared/PracticeAudiencePicker.vue'
import PracticeFormFields from '@/components/shared/PracticeFormFields.vue'
import TimezoneCityPicker from '@/components/shared/TimezoneCityPicker.vue'
import type { AudienceSchoolOption } from '@/components/shared/practiceAudience'
import { adminPracticeRefusalText } from '@/components/console/people/adminPracticeRefusals'
import { createPracticeForMaster } from '@/api/admin'
import { getMasterStudentsForAdmin } from '@/api/adminPracticeActs'
import { ApiResponseError } from '@/api/client'
import { getFinancePrices } from '@/api/financePrices'
import type {
  AdminCreatePracticeRequest,
  AdminMasterDetail,
  PracticeAudienceKind,
  PracticeResponse,
} from '@/api/types'
import { useAdminTaxonomyCatalog } from '@/composables/console/useAdminTaxonomyCatalog'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { adminActiveSchoolsQuery, useAdminMutation } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { useFormDraft } from '@/composables/useFormDraft'
import { usePracticeCreateFields } from '@/composables/usePracticeCreateFields'
import {
  invalidScheduleText,
  isMeaningfulPracticeDraft,
  revealFirstFieldError,
  toCreatePayload,
} from '@/composables/usePracticeForm'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { masterDisplayName } from '@/utils/adminHelpers'
import { formatUtcOffset } from '@/utils/practiceOptions'

const props = defineProps<{
  /** The verified master the practice is created for. */
  master: AdminMasterDetail
}>()

const emit = defineEmits<{
  /** A refusal says the card read is out of date: read the master again. */
  masterStale: []
}>()

// The refusals that mean the master on screen is no longer what the server holds.
const STALE_MASTER_CODES = ['master_not_verified', 'direction_not_confirmed', 'style_not_confirmed']

// "Specific groups" is left out: the API gives an admin no master's groups.
const AUDIENCE_KINDS: PracticeAudienceKind[] = ['public', 'students', 'schools']

const router = useRouter()
const toast = useToast()
const authStore = useAuthStore()

const catalog = useAdminTaxonomyCatalog()
const readStudents = (limit: number, offset: number, signal: AbortSignal) =>
  getMasterStudentsForAdmin(props.master.id, limit, offset, signal)

const { maySeeMoney } = useConsoleAccess()
// The default price of a paid practice: the master's route is closed to an
// admin, the admin's prices hold the same value.
async function loadDefaultPrice(): Promise<number | null> {
  if (!maySeeMoney()) return null
  return (await getFinancePrices()).default_practice_price.current?.amount_cents ?? null
}

const fields = usePracticeCreateFields({
  timezone: authStore.user?.timezone,
  methods: () => props.master.methods,
  catalog,
  loadDefaultPrice,
})
const { form, errors, validate } = fields
const {
  releasePlaces,
  takeRefusal: takeServiceKindRefusal,
  clearRefusal: clearServiceKindRefusal,
} = fields.serviceKind
const { clearRefusals, takeRefusal, reloadCatalog } = fields.taxonomy

// -- Schools and companies of the audience --
const schoolsOn = isOptionEnabled('schools')
const schoolsQuery = useQuery(() => adminActiveSchoolsQuery(schoolsOn))
const { loading: schoolsLoading, failed: schoolsFailed } = screenQueryState(schoolsQuery)
// The ones the master curates lead: they are known to be theirs.
const schools = computed((): AudienceSchoolOption[] => {
  const all = schoolsOn ? (schoolsQuery.data.value ?? []) : []
  const curated = all.filter((s) => s.curator.user_id === props.master.id)
  const rest = all.filter((s) => s.curator.user_id !== props.master.id)
  return [...curated, ...rest].map((s) => ({ id: s.id, name: s.name }))
})

// -- Timezone --
const zoneOpen = ref(false)
function pickZone(zone: string): void {
  form.timezone = zone
  zoneOpen.value = false
}

// -- Draft: per admin and master, so neither the admin's own draft nor
// another master's is offered here. --
const {
  offered: showDraftBanner,
  restore: restoreDraft,
  discard: discardDraft,
  finish: finishDraft,
} = useFormDraft(form, {
  key: () => `velo:admin-create-practice-draft:${authStore.user?.id ?? 'anon'}:${props.master.id}`,
  isMeaningful: isMeaningfulPracticeDraft,
})

// FE-457: the places of a draft are the person's, not a default to take back.
function onRestoreDraft(): void {
  releasePlaces()
  restoreDraft()
}

// -- Submit --
const create = useAdminMutation(
  'createMasterPractice',
  (body: AdminCreatePracticeRequest) => createPracticeForMaster(body),
  { waitForRefetch: false },
)
const submitting = ref(false)

async function submit(): Promise<void> {
  // FP-04: the double-submit guard comes before validate().
  if (submitting.value) return
  if (!validate()) {
    await revealFirstFieldError()
    return
  }
  const payload = toCreatePayload(form)
  if (!payload) {
    toast.error(invalidScheduleText())
    return
  }
  submitting.value = true
  clearRefusals()
  clearServiceKindRefusal()
  try {
    const created = await create.mutateAsync({ ...payload, master_id: props.master.id })
    finishDraft()
    leave(created)
  } catch (e) {
    // A catalog refusal reads next to its field, not as a toast.
    if (takeRefusal(e) || takeServiceKindRefusal(e)) await revealFirstFieldError()
    else toast.error(adminPracticeRefusalText(e))
    if (e instanceof ApiResponseError && STALE_MASTER_CODES.includes(e.code ?? '')) {
      emit('masterStale')
    }
  } finally {
    submitting.value = false
  }
}

/** Tell the outcome and move on. */
function leave(created: PracticeResponse): void {
  // A repeat may hit a draft of the master's: nothing was published.
  if (created.status === 'draft') {
    toast.info(t('console.masters.newPractice.draftExists'))
    void router.replace({ name: 'console-masters-detail', params: { id: props.master.id } })
    return
  }
  if (created.deduplicated) toast.info(t('masterScreens.createPractice.toast.duplicate'))
  else toast.success(t('masterScreens.createPractice.toast.published'))
  void router.replace({ name: 'console-practices-detail', params: { id: created.id } })
}
</script>

<style scoped src="../../shared/practiceFormSections.css"></style>

<style scoped>
.practice-for-master {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: min(560px, 100%);
}

.create-practice__fields {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* The DS fields carry a margin of their own; this form spaces them by the
   section gap and the error slot, as CreatePracticeView does. */
.practice-for-master :deep(.v-input),
.practice-for-master :deep(.v-select),
.practice-for-master :deep(.v-textarea) {
  margin-bottom: 0;
}

.practice-for-master__row {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.practice-for-master__zone {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.practice-for-master__zone-name {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.practice-for-master__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
}

/* Inside the audience card the notes line up with the radio. */
.practice-for-master__note--inset {
  padding: 0 var(--space-3);
  color: var(--velo-text-secondary);
}
</style>
