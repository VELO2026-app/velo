<!--
  VELO Frontend -- PracticeAdminEditForm (FE-492, BE-398)

  An admin's edit of a master's practice, on the console card: the fields of the
  master's edit screen (EditPracticeView), with everything taken from the
  practice's master, not from the admin:

    - direction / style: the master's confirmed methods, read against the
      admin's catalog;
    - the addressee of a personal practice: the master's students (admin route). The
      API gives no name of the stored person, so a locked one is named from the
      roster;
    - audience: everyone, the master's students or the master's groups (FE-506,
      BE-404: the admin's read of the master's groups; the record names its
      groups by name, so the chosen ones are matched by name among the master's
      own groups); a school practice keeps its school; a series occurrence has
      none of its own;
    - no service kind here: the card changes it (FE-396).

  Only what changed is sent (toPracticePatch), by the admin's routes: the edit,
  then the price by its own one (BE-346). A price refused after a saved edit is
  told and the form stays. A record refreshed underneath keeps what was typed
  and takes the rest.
-->

<template>
  <div class="practice-admin-edit" data-testid="practice-edit">
    <VInput
      v-model="form.title"
      :maxlength="PRACTICE_TITLE_MAX_CHARS"
      :label="t('masterScreens.editPractice.fields.name')"
      :error="errors.title"
    />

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
      :loading="catalogLoading || masterState.loading.value"
      :failed="pickersFailed"
      @direction-picked="onDirectionChange"
      @style-picked="onStyleChange"
      @retry="retryPickers"
    />

    <PracticeSchedulePicker
      v-model="form.date"
      kind="date"
      :label="t('masterScreens.editPractice.fields.date')"
      :placeholder="t('ui.pickerChooseDate')"
      :error="errors.date"
      error-id="err-date"
    />
    <PracticeSchedulePicker
      v-model="form.time"
      kind="time"
      :label="t('masterScreens.editPractice.fields.time')"
      :placeholder="t('masterScreens.editPractice.pickers.time')"
      :error="errors.time"
      error-id="err-time"
    />
    <p class="practice-admin-edit__note">
      {{
        t('console.practices.detail.edit.zoneNote', {
          zone: `${record.timezone} (${formatUtcOffset(record.timezone)})`,
        })
      }}
    </p>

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

    <div v-if="form.is_personal" class="practice-admin-edit__field">
      <span class="practice-admin-edit__label">{{ t('masterScreens.personal.forWhom') }}</span>
      <VCard padding="none">
        <PracticeAddresseePicker
          v-model="form.addressee_user_id"
          :current-name="addresseeName"
          :locked="addresseeLocked"
          :locked-hint="t('masterScreens.personal.locked')"
          :error="errors.addressee"
          :read="readStudents"
          :empty-hint="t('console.masters.newPractice.noStudents')"
          hide-invite
        />
      </VCard>
    </div>

    <div v-else class="practice-admin-edit__field" data-testid="practice-edit-audience">
      <span class="practice-admin-edit__label">{{
        t('masterScreens.editPractice.fields.audience')
      }}</span>
      <p v-if="record.parent_practice_id" class="practice-admin-edit__note">
        {{ t('console.practices.detail.edit.seriesAudience') }}
      </p>
      <VCard v-else padding="none">
        <PracticeAudiencePicker
          v-if="record.school_id"
          v-model:kind="form.audience_kind"
          v-model:group-ids="form.audience_group_ids"
          :school-id="record.school_id"
          :groups="[]"
          :schools="[{ id: record.school_id, name: record.school_name ?? '' }]"
          :allowed-kinds="SCHOOL_AUDIENCE_KINDS"
          school-locked
        />
        <PracticeAudiencePicker
          v-else
          v-model:kind="form.audience_kind"
          v-model:group-ids="form.audience_group_ids"
          :school-id="null"
          :groups="groups"
          :schools="[]"
          :allowed-kinds="AUDIENCE_KINDS"
          :students-label="t('console.masters.newPractice.students')"
          :groups-failed="groupsFailed"
          :groups-loading="groupsLoading"
          :error="errors.audience_group_ids"
          @retry-groups="retryGroups"
        />
      </VCard>
    </div>

    <!-- The price: only for a role that may see money (BE-346). -->
    <div v-if="priceShown" class="practice-admin-edit__field">
      <span class="practice-admin-edit__label">{{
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

    <div class="practice-admin-edit__buttons">
      <VButton variant="primary" :loading="saving" data-testid="practice-edit-save" @click="save">{{
        t('ui.save')
      }}</VButton>
      <VButton
        variant="ghost"
        :disabled="saving"
        data-testid="practice-edit-cancel"
        @click="emit('close')"
        >{{ t('ui.cancel') }}</VButton
      >
    </div>

    <VConfirmDialog
      :open="stranded !== null"
      :message="strandedText"
      :confirm-label="t('masterScreens.editPractice.saveAnyway')"
      :loading="saving"
      @confirm="commitSave"
      @cancel="stranded = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VCard, VConfirmDialog, VInput, VSelect, VTextarea } from '@/components/ui'
import PracticeAddresseePicker from '@/components/shared/PracticeAddresseePicker.vue'
import PracticeAudiencePicker from '@/components/shared/PracticeAudiencePicker.vue'
import PracticePaymentFields from '@/components/shared/PracticePaymentFields.vue'
import PracticeSchedulePicker from '@/components/shared/PracticeSchedulePicker.vue'
import PracticeTaxonomyFields from '@/components/shared/PracticeTaxonomyFields.vue'
import { adminPracticeRefusalText } from '@/components/console/people/adminPracticeRefusals'
import {
  editPracticeForMaster,
  getMasterStudentsForAdmin,
  previewAudienceForMaster,
  setPracticePriceForMaster,
} from '@/api/adminPracticeActs'
import { getFinancePrices } from '@/api/financePrices'
import type {
  AdminRosterEntry,
  AdminUpdatePracticeRequest,
  PracticeAudienceKind,
  PracticeResponse,
  SetPracticePriceRequest,
} from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useAdminTaxonomyCatalog } from '@/composables/console/useAdminTaxonomyCatalog'
import {
  adminMasterGroupsQuery,
  adminMasterQuery,
  onFailedRequest,
  useAdminMutation,
  writePracticeRecord,
} from '@/composables/queries/admin'
import { useAppSettings } from '@/composables/queries/appSettings'
import { screenQueryState } from '@/composables/queries/screenState'
import { useNow } from '@/composables/useNow'
import { usePracticePrice } from '@/composables/usePracticePrice'
import { usePracticeTaxonomyOptions } from '@/composables/usePracticeTaxonomyOptions'
import {
  PRACTICE_TITLE_MAX_CHARS,
  SCHOOL_AUDIENCE_KINDS,
  durationOptions,
  invalidScheduleText,
  practiceLimits,
  practiceToForm,
  priceChanged,
  revealFirstFieldError,
  scheduleChanged,
  snapshotPracticeForm,
  toPracticePatch,
  usePracticeForm,
  type PracticeFormLimits,
  type PracticeFormValues,
} from '@/composables/usePracticeForm'
import { useToast } from '@/composables/useToast'
import { countDraft } from '@/utils/inputRules'
import { formatUtcOffset } from '@/utils/practiceOptions'

const props = defineProps<{
  /** The practice's whole record (adminPracticeRecordQuery). */
  record: PracticeResponse
  /** Its bookings: they name a locked addressee. */
  roster: AdminRosterEntry[]
}>()

const emit = defineEmits<{
  /** The edit is saved or given up: back to the card. */
  close: []
}>()

const AUDIENCE_KINDS: PracticeAudienceKind[] = ['public', 'students', 'groups']

const toast = useToast()
const queryCache = useQueryCache()
const now = useNow(60_000)
const { maySeeMoney } = useConsoleAccess()
const priceShown = maySeeMoney()

// -- The master's groups (FE-506, BE-404) --
// Read where the picker of groups is drawn: not for a personal practice, an
// occurrence of a series (its audience is the series') or a school's (its
// audience is the school's pair).
const groupsShown = computed(
  () =>
    !props.record.school_id &&
    !props.record.parent_practice_id &&
    props.record.practice_type !== 'one_on_one',
)
const groupsQuery = useQuery(() => ({
  ...adminMasterGroupsQuery(props.record.master_id),
  enabled: groupsShown.value,
}))
const { loading: groupsLoading, failed: groupsFailed } = screenQueryState(groupsQuery)
// The two groups every master has ("Students", "Deleted") are not a target of a
// practice, and a group of the master's own may be called like one of them: only
// the master's own are offered and matched.
const groups = computed(() => (groupsQuery.data.value ?? []).filter((g) => g.kind === 'custom'))
// A failed refetch over the groups shown (a return to the app) is told once; a
// first read that failed is the picker's own error with Retry.
onFailedRequest(groupsQuery, () => {
  if (groupsQuery.data.value !== undefined)
    toast.error(t('masterScreens.createPractice.error.loadGroups'))
})
function retryGroups(): void {
  void groupsQuery.refetch()
}

/**
 * The ids of the groups the record names. It names them by name, and the name
 * of a master's own group is unique among those: nothing is matched until the
 * groups are read.
 */
function savedGroupIds(record: PracticeResponse): string[] {
  if (record.audience_kind !== 'groups') return []
  const names = new Set(record.audience_group_names ?? [])
  return groups.value.filter((g) => names.has(g.name)).map((g) => g.id)
}

// A practice stored without a difficulty takes one, so that the validation of a
// field this form does not show stays quiet; an unchanged one is not sent.
function formOf(record: PracticeResponse): PracticeFormValues {
  return {
    ...practiceToForm(record),
    difficulty: record.difficulty ?? 'beginner',
    audience_group_ids: savedGroupIds(record),
  }
}

let baseline = formOf(props.record)

// FE-436: the instance's bounds, only for a value the PATCH would carry.
const appSettings = useAppSettings()
function changedLimits(v: PracticeFormValues): PracticeFormLimits {
  const all = practiceLimits(appSettings.value)
  return {
    ...(v.duration_minutes === baseline.duration_minutes ? {} : { duration: all.duration }),
    ...(v.max_participants_raw === baseline.max_participants_raw
      ? {}
      : { maxParticipants: all.maxParticipants }),
  }
}

const { form, errors, validate } = usePracticeForm(formOf(props.record), (v) => ({
  checkFuture: scheduleChanged(v, baseline),
  limits: changedLimits(v),
  // While the groups are not read, or are not drawn, the stored "groups" audience
  // cannot be matched to ids: that must not block an unrelated save.
  groupsUnread:
    v.audience_kind === props.record.audience_kind &&
    (!groupsShown.value || groupsFailed.value || groupsLoading.value),
  directionOptional: !props.record.direction,
  addresseeOptional: !props.record.addressee_user_id,
  priceUntouched: !priceChanged(v, baseline),
  storedTexts: baseline,
}))
const durationChoices = computed(() =>
  durationOptions(practiceLimits(appSettings.value).duration, form.duration_minutes),
)

function onPlaces(typed: string): void {
  form.max_participants_raw = countDraft(typed, form.max_participants_raw)
}

// A background read of the record replaces what was not typed over.
watch(
  () => props.record,
  (record) => {
    const next = formOf(record)
    const target = form as unknown as Record<string, unknown>
    const typedOver = baseline as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(next)) {
      if (JSON.stringify(target[key]) === JSON.stringify(typedOver[key])) target[key] = value
    }
    baseline = snapshotPracticeForm(next)
  },
)

// The chosen groups are known once the master's groups are read (and again when
// they are renamed): taken over what was not typed over.
watch(groups, () => {
  const saved = savedGroupIds(props.record)
  if (JSON.stringify(form.audience_group_ids) === JSON.stringify(baseline.audience_group_ids)) {
    form.audience_group_ids = saved
  }
  baseline.audience_group_ids = [...saved]
})

// -- Direction and style: the master's confirmed methods --
// The record of a public practice carries them; the admin's own answers (a
// closed practice) carry none, so they are read from the master's card.
const hasMethods = computed(() => !!props.record.master_methods?.length)
const masterQuery = useQuery(() => ({
  ...adminMasterQuery(props.record.master_id),
  enabled: !hasMethods.value,
}))
const masterState = screenQueryState(masterQuery)
const catalog = useAdminTaxonomyCatalog()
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
  () => (hasMethods.value ? props.record.master_methods : masterQuery.data.value?.methods),
  () => ({ direction: props.record.direction ?? '', style: props.record.style ?? '' }),
  catalog,
)
const pickersFailed = computed(
  () => catalogFailed.value || (!hasMethods.value && masterState.failed.value),
)
function retryPickers(): void {
  if (catalogFailed.value) void reloadCatalog()
  if (masterState.failed.value) void masterQuery.refetch()
}

// -- The price (BE-346) --
// The master's default price route is closed to an admin: his prices hold it.
const { paidOffered } = usePracticePrice(
  form,
  () => props.record.is_free === false,
  async () =>
    priceShown
      ? ((await getFinancePrices()).default_practice_price.current?.amount_cents ?? null)
      : null,
)
// The backend refuses a change of price while somebody is booked (400).
const priceLocked = computed(() => props.record.current_participants > 0)
watch(priceLocked, (locked) => {
  if (!locked) return
  form.is_free = baseline.is_free
  form.price_raw = baseline.price_raw
})

// -- The addressee of a personal practice --
// The backend refuses a change once they are booked, the practice has left
// draft / scheduled, or a scheduled one has reached its start.
const addresseeLocked = computed(() => {
  const { status, scheduled_at, current_participants } = props.record
  if (status !== 'draft' && status !== 'scheduled') return true
  if (status === 'scheduled' && Date.parse(scheduled_at) <= now.value) return true
  return current_participants > 0
})
const addresseeName = computed(() => {
  const id = props.record.addressee_user_id
  if (!id) return null
  return (
    props.record.addressee_name ??
    props.roster.find((r) => r.user_id === id)?.name ??
    t('console.practices.detail.edit.addresseeUnnamed')
  )
})
const readStudents = (limit: number, offset: number, signal: AbortSignal) =>
  getMasterStudentsForAdmin(props.record.master_id, limit, offset, signal)

// A personal practice and an occurrence of a series draw no picker, so theirs never differs.
function audienceChanged(): boolean {
  if (form.audience_kind !== (props.record.audience_kind ?? 'public')) return true
  if (form.audience_kind !== 'groups') return false
  // The saved groups again from the record, not from the form: it may be typed over.
  const saved = new Set(savedGroupIds(props.record))
  return (
    form.audience_group_ids.length !== saved.size ||
    form.audience_group_ids.some((id) => !saved.has(id))
  )
}

// -- Save --
/** How many bookers the new audience leaves out, while that is being asked about. */
const stranded = ref<number | null>(null)
const strandedText = computed(() => {
  const n = stranded.value ?? 0
  const noun = t('masterScreens.editPractice.plural.bookedNoun', n)
  return n === 1
    ? t('masterScreens.editPractice.confirm.strandedHeadOne', { n, noun }) +
        t('masterScreens.editPractice.confirm.single')
    : t('masterScreens.editPractice.confirm.strandedHeadMany', { n, noun }) +
        t('masterScreens.editPractice.confirm.plural')
})

interface Edit {
  fields: AdminUpdatePracticeRequest | null
  price: SetPracticePriceRequest | null
}

const edit = useAdminMutation(
  'editMasterPractice',
  async ({ fields, price }: Edit) => {
    let record = props.record
    if (fields) record = await editPracticeForMaster(record.id, fields)
    if (!price) return { record, priceError: null }
    try {
      const priced = await setPracticePriceForMaster(record.id, price)
      return {
        record: { ...record, is_free: priced.is_free, price_cents: priced.price_cents },
        priceError: null,
      }
    } catch (e) {
      // The fields are written already: the price alone is what failed.
      if (!fields) throw e
      return { record, priceError: e }
    }
  },
  { write: ({ record }) => writePracticeRecord(queryCache, record), waitForRefetch: false },
)
const saving = ref(false)

function saveFailedText(): string {
  return t('masterScreens.editPractice.toast.saveFailed')
}

async function save(): Promise<void> {
  if (saving.value) return
  if (!validate()) {
    await revealFirstFieldError()
    return
  }
  // A narrowing that leaves bookers out is asked about first (owner Q15).
  if (audienceChanged()) {
    saving.value = true
    try {
      const preview = await previewAudienceForMaster(props.record.id, {
        audience_kind: form.audience_kind,
        group_ids: form.audience_kind === 'groups' ? form.audience_group_ids : [],
      })
      if (preview.stranded_count > 0) {
        stranded.value = preview.stranded_count
        return
      }
    } catch (e) {
      toast.error(adminPracticeRefusalText(e, t('masterScreens.editPractice.error.checkAudience')))
      return
    } finally {
      saving.value = false
    }
  }
  await commitSave()
}

async function commitSave(): Promise<void> {
  if (saving.value) return
  const patch = toPracticePatch(form, baseline, audienceChanged())
  if (patch === undefined) {
    toast.error(invalidScheduleText())
    return
  }
  if (patch === null) {
    // Nothing differs from the record: no request, no lost-update risk.
    stranded.value = null
    toast.success(t('ui.saved'))
    emit('close')
    return
  }
  const price =
    typeof patch.is_free === 'boolean' && typeof patch.price_cents === 'number'
      ? { is_free: patch.is_free, price_cents: patch.price_cents }
      : null
  // The price has its own route.
  delete patch.is_free
  delete patch.price_cents
  saving.value = true
  clearRefusals()
  try {
    const { priceError } = await edit.mutateAsync({
      fields: Object.keys(patch).length > 0 ? patch : null,
      price,
    })
    stranded.value = null
    if (priceError !== null) {
      // The written record is in: the next save diffs against it.
      toast.error(
        t('console.practices.detail.edit.priceNotSaved', {
          reason: adminPracticeRefusalText(priceError, saveFailedText()),
        }),
      )
      return
    }
    toast.success(t('ui.saved'))
    emit('close')
  } catch (e) {
    stranded.value = null
    // A catalog refusal reads next to its field, not as a toast.
    if (takeRefusal(e)) await revealFirstFieldError()
    else toast.error(adminPracticeRefusalText(e, saveFailedText()))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.practice-admin-edit {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: min(560px, 100%);
}

/* The DS fields carry a margin of their own; this form spaces them by the gap. */
.practice-admin-edit :deep(.v-input),
.practice-admin-edit :deep(.v-select),
.practice-admin-edit :deep(.v-textarea) {
  margin-bottom: 0;
}

.practice-admin-edit__field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.practice-admin-edit__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
}

.practice-admin-edit__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
}

/* Inside a card the note lines up with the radio and reads on white. */
.practice-admin-edit__note--inset {
  padding: 0 var(--space-3) var(--space-3);
  color: var(--velo-text-secondary);
}

.practice-admin-edit__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
</style>
