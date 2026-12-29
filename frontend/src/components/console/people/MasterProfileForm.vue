<!--
  VELO Frontend -- MasterProfileForm (FE-262)

  The "Profile" card of the web master card: every master-authored field as
  a row you can edit in place, one editor open at a time. Eight fields go
  through PATCH /admin/masters/{id}/profile (each save sends only its own
  keys); the practice directions have their own endpoint
  (PATCH /admin/masters/{id}/methods) and the two-level taxonomy picker.

  A save writes the answer into the held detail at once (patchAdminMaster)
  and the mutation row refetches the lists that name the master. The patch
  rules of one field are masterProfilePatch.ts. The gender row (BE-393) is
  there only where the instance's settings ask for it.
-->

<template>
  <ConsoleCard :title="t('console.masters.detail.profile')">
    <div class="profile-form" data-testid="master-profile-form">
      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.displayNameTitle')"
        :edit-label="t('adminScreens.adminMasterReview.edit.displayName')"
        :error="fieldError"
        v-bind="rowBind('display_name')"
        @start="startField('display_name')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <!-- No autofill: a browser would offer the admin's own name. -->
          <VInput
            v-model="draftText"
            :maxlength="NAME_MAX_CHARS"
            autocomplete="off"
            autocapitalize="words"
            :placeholder="t('adminScreens.adminMasterReview.fields.displayName')"
          />
        </template>
        {{ master.display_name }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.accountNameTitle')"
        :edit-label="t('adminScreens.adminMasterReview.edit.accountName')"
        :error="fieldError"
        v-bind="rowBind('account_name')"
        @start="startField('account_name')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <VInput
            v-model="draftFirst"
            :maxlength="NAME_MAX_CHARS"
            autocomplete="off"
            autocapitalize="words"
            :placeholder="t('adminScreens.adminMasterReview.fields.firstNamePlaceholder')"
          />
          <VInput
            v-model="draftLast"
            :maxlength="NAME_MAX_CHARS"
            autocomplete="off"
            autocapitalize="words"
            :placeholder="t('adminScreens.adminMasterReview.fields.lastNamePlaceholder')"
          />
        </template>
        {{ accountName(master) || DASH }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        v-if="settings.master_gender_enabled"
        :label="t('adminScreens.adminMasterReview.fields.gender')"
        :edit-label="t('adminScreens.adminMasterReview.edit.gender')"
        :error="fieldError"
        v-bind="rowBind('gender')"
        @start="startField('gender')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <VRadioGroup
            :model-value="draftGender"
            :options="genderOptions"
            :aria-label="t('adminScreens.adminMasterReview.fields.gender')"
            @update:model-value="onGender"
          />
        </template>
        {{ master.gender ? t(`adminScreens.adminMasterReview.gender.${master.gender}`) : DASH }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.fields.about')"
        :edit-label="t('adminScreens.adminMasterReview.edit.about')"
        :error="fieldError"
        v-bind="rowBind('bio')"
        @start="startField('bio')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <VTextarea
            v-model="draftText"
            :maxlength="BIO_MAX_CHARS"
            :placeholder="t('adminScreens.adminMasterReview.fields.aboutPlaceholder')"
            :rows="3"
          />
        </template>
        {{ master.bio || DASH }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('console.masters.detail.email')"
        :edit-label="t('adminScreens.adminMasterReview.edit.email')"
        :error="fieldError"
        v-bind="rowBind('email')"
        @start="startField('email')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <VInput
            ref="emailField"
            v-model="draftText"
            type="email"
            kind="email"
            autocomplete="off"
            placeholder="you@example.com"
            :maxlength="EMAIL_MAX_CHARS"
            :error="emailError"
            @blur="onDraftEmailBlur"
          />
        </template>
        {{ master.email || DASH }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.phone')"
        :edit-label="t('adminScreens.adminMasterReview.edit.phone')"
        :error="fieldError"
        v-bind="rowBind('phone')"
        @start="startField('phone')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <!-- No native maxlength: it would cut a pasted number before the cleaner. -->
          <VInput
            :model-value="draftText"
            type="tel"
            kind="tel"
            autocomplete="off"
            placeholder="+7…"
            @update:model-value="onPhone"
          />
        </template>
        {{ master.phone || DASH }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.experience')"
        :edit-label="t('adminScreens.adminMasterReview.edit.experience')"
        :error="fieldError"
        v-bind="rowBind('experience_years')"
        @start="startField('experience_years')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <!-- Not type=number: it reads "1e1" as 10 and turns a mistype into "". -->
          <VInput
            :model-value="draftText"
            kind="numeric"
            :placeholder="t('adminScreens.adminMasterReview.fields.experienceYears')"
            @update:model-value="onExperience"
          />
        </template>
        {{
          t('adminScreens.adminMasterReview.experienceYears', { n: master.experience_years ?? 0 })
        }}
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.fields.languages')"
        :edit-label="t('adminScreens.adminMasterReview.edit.languages')"
        :error="fieldError"
        v-bind="rowBind('languages')"
        @start="startField('languages')"
        @cancel="cancelField"
        @save="saveField"
      >
        <template #edit>
          <div class="profile-form__chips">
            <VChip
              v-for="l in languageOptions"
              :key="l"
              size="md"
              clickable
              :active="draftLangs.includes(l)"
              @click="toggleDraft(draftLangs, l)"
            >
              {{ practiceLanguageName(l) }}
            </VChip>
          </div>
        </template>
        <div v-if="languages.length" class="profile-form__chips">
          <ConsoleBadge v-for="l in orderedLanguages(languages)" :key="l">{{
            practiceLanguageName(l)
          }}</ConsoleBadge>
        </div>
        <span v-else class="profile-form__muted">{{ DASH }}</span>
      </ConsoleFieldRow>

      <ConsoleFieldRow
        :label="t('adminScreens.adminMasterReview.fields.directions')"
        :edit-label="t('adminScreens.adminMasterReview.edit.directions')"
        :editing="editingMethods"
        :saving="savingMethods"
        :error="methodsError"
        :readonly="readonly"
        @start="startMethods"
        @cancel="cancelMethods"
        @save="saveMethods"
      >
        <template #edit>
          <MethodTaxonomyPicker v-model="methodsDraft" />
        </template>
        <MethodTaxonomyPicker
          v-if="hasParsedMethods"
          class="profile-form__picker"
          :model-value="methods"
          readonly
        />
        <div v-else-if="methods.length" class="profile-form__chips">
          <ConsoleBadge v-for="m in methods" :key="m">{{ m }}</ConsoleBadge>
        </div>
        <span v-else class="profile-form__muted">{{ DASH }}</span>
      </ConsoleFieldRow>
    </div>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { VChip, VInput, VRadioGroup, VTextarea } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleFieldRow from '@/components/console/people/ConsoleFieldRow.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import { DASH } from '@/components/console/people/peopleTable'
import {
  buildProfilePatch,
  type PatchProblem,
  type ProfileField,
} from '@/components/console/people/masterProfilePatch'
import MethodTaxonomyPicker from '@/components/shared/MethodTaxonomyPicker.vue'
import { editMasterMethods, editMasterProfile } from '@/api/admin'
import type { AdminMasterDetail, AdminMasterProfileUpdate } from '@/api/admin'
import { patchAdminMaster, useAdminMutation } from '@/composables/queries/admin'
import { useAppSettings } from '@/composables/queries/appSettings'
import { extractApiError } from '@/composables/useApiError'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { useToast } from '@/composables/useToast'
import { accountName } from '@/utils/adminHelpers'
import { EMAIL_MAX_CHARS, PHONE_MAX_CHARS, countDraft, phoneText } from '@/utils/inputRules'
import { LANGUAGES, orderedLanguages, practiceLanguageName } from '@/utils/languages'
import { flattenMethods, parseMethods } from '@/utils/methodTaxonomy'

const props = defineProps<{
  /** The master as the detail endpoint answered. */
  master: AdminMasterDetail
  /** Show the fields without their editors (a role that only views). */
  readonly?: boolean
}>()

const toast = useToast()
const queryCache = useQueryCache()
const settings = useAppSettings()

/** A master's and an account's name (core/text.py PersonName). */
const NAME_MAX_CHARS = 100
/** The about text (masters/schemas.py BioText). */
const BIO_MAX_CHARS = 2000

const languages = computed<string[]>(() => props.master.languages ?? [])
const methods = computed<string[]>(() => props.master.methods ?? [])
// True when a method maps to the direction/style taxonomy: then the two-level
// readonly picker has something to show; otherwise verbatim chips.
const hasParsedMethods = computed<boolean>(
  () => flattenMethods(parseMethods(methods.value)).length > 0,
)
// Language chips: the fixed set plus any custom the master already has, so a
// non-standard entry can be kept or removed.
const languageOptions = computed<string[]>(() => [
  ...new Set<string>([...LANGUAGES, ...languages.value]),
])

const genderOptions = computed(() => [
  { value: 'female', label: t('adminScreens.adminMasterReview.gender.female') },
  { value: 'male', label: t('adminScreens.adminMasterReview.gender.male') },
])

// -- The writes: patch the held detail at once, then the lists refetch. --
const saveProfileMutation = useAdminMutation(
  'editMasterFields',
  (patch: AdminMasterProfileUpdate) => editMasterProfile(props.master.id, patch),
  {
    write: (_res, patch) => patchAdminMaster(queryCache, props.master.id, patch),
    waitForRefetch: false,
  },
)
const saveMethodsMutation = useAdminMutation(
  'editMasterFields',
  (next: string[]) => editMasterMethods(props.master.id, next),
  {
    write: (_res, next) => patchAdminMaster(queryCache, props.master.id, { methods: [...next] }),
    waitForRefetch: false,
  },
)

// -- The directions editor (its own endpoint) --
const editingMethods = ref(false)
const methodsDraft = ref<string[]>([])
const savingMethods = ref(false)
const methodsError = ref('')

function startMethods(): void {
  editing.value = null // one editor at a time
  methodsDraft.value = [...methods.value]
  methodsError.value = ''
  editingMethods.value = true
}

function cancelMethods(): void {
  if (savingMethods.value) return
  editingMethods.value = false
}

async function saveMethods(): Promise<void> {
  if (savingMethods.value) return
  methodsError.value = ''
  if (methodsDraft.value.length === 0) {
    methodsError.value = t('adminScreens.adminMasterReview.validation.chooseDirection')
    return
  }
  savingMethods.value = true
  try {
    await saveMethodsMutation.mutateAsync(methodsDraft.value)
    editingMethods.value = false
    toast.success(t('adminScreens.adminMasterReview.toast.directionsUpdated'))
  } catch (e) {
    toast.error(extractApiError(e, t('adminScreens.adminMasterReview.toast.directionsSaveFailed')))
  } finally {
    savingMethods.value = false
  }
}

// -- The generic field editor: one field open, one save for every row --
const editing = ref<ProfileField | null>(null)
const savingField = ref(false)
const fieldError = ref('')
const draftText = ref('') // display_name / bio / email / phone / experience_years
const draftFirst = ref('') // account name
const draftLast = ref('')
const draftGender = ref<'' | 'female' | 'male'>('')
const draftLangs = ref<string[]>([])

// -- What the typed fields take (FE-550) --
/** The address or number the editor opened with. */
let openedText = ''
/**
 * A stored address or number nobody touched is not judged and not sent: an old
 * one in another shape stays as it is.
 */
const untouched = (): boolean =>
  (editing.value === 'email' || editing.value === 'phone') && draftText.value === openedText

const emailField = ref<{ focus: () => void } | null>(null)
const {
  formatError: emailError,
  checkFormat: checkEmail,
  onAddressBlur: onEmailBlur,
  resetFormat: resetEmailCheck,
} = useEmailCheck(draftText, emailField)

function onDraftEmailBlur(): void {
  if (!untouched()) onEmailBlur()
}

function onPhone(typed: string): void {
  draftText.value = phoneText(typed, PHONE_MAX_CHARS)
}

function onExperience(typed: string): void {
  draftText.value = countDraft(typed, draftText.value)
}

function startField(field: ProfileField): void {
  editingMethods.value = false // one editor at a time
  fieldError.value = ''
  resetEmailCheck()
  editing.value = field
  const m = props.master
  switch (field) {
    case 'display_name':
      draftText.value = m.display_name
      break
    case 'bio':
      draftText.value = m.bio ?? ''
      break
    case 'email':
      draftText.value = m.email ?? ''
      break
    case 'phone':
      draftText.value = m.phone ?? ''
      break
    case 'experience_years':
      draftText.value = String(m.experience_years ?? 0)
      break
    case 'account_name':
      draftFirst.value = m.first_name ?? ''
      draftLast.value = m.last_name ?? ''
      break
    case 'gender':
      draftGender.value = m.gender ?? ''
      break
    case 'languages':
      draftLangs.value = [...languages.value]
      break
  }
  openedText = draftText.value
}

function cancelField(): void {
  if (savingField.value) return
  editing.value = null
  fieldError.value = ''
}

/** Whether a row's editor is open, and the save state every row shares. */
function rowBind(field: ProfileField): { editing: boolean; saving: boolean; readonly: boolean } {
  return { editing: editing.value === field, saving: savingField.value, readonly: props.readonly }
}

function toggleDraft(list: string[], value: string): void {
  const i = list.indexOf(value)
  if (i === -1) list.push(value)
  else list.splice(i, 1)
}

function onGender(value: string): void {
  if (value === 'female' || value === 'male') draftGender.value = value
}

function problemText(problem: PatchProblem): string {
  switch (problem) {
    case 'accountNameRequired':
      return t('masterCard.masterName.required')
    case 'displayNameRequired':
      return t('adminScreens.adminMasterReview.validation.enterDisplayName')
    case 'experienceRange':
      return t('adminScreens.adminMasterReview.validation.experienceRange')
    case 'genderRequired':
      return t('adminScreens.adminMasterReview.validation.chooseGender')
  }
}

/** Save the field whose editor is open: the one handler of every row's save. */
async function saveField(): Promise<void> {
  if (!editing.value || savingField.value) return
  if (untouched()) {
    editing.value = null
    toast.success(t('ui.saved'))
    return
  }
  // An empty address clears it; a typed one has to read as one.
  if (editing.value === 'email' && draftText.value.trim() && !checkEmail()) return
  const built = buildProfilePatch(editing.value, {
    text: draftText.value,
    first: draftFirst.value,
    last: draftLast.value,
    gender: draftGender.value,
    languages: draftLangs.value,
  })
  if ('problem' in built) {
    fieldError.value = problemText(built.problem)
    return
  }
  savingField.value = true
  fieldError.value = ''
  try {
    await saveProfileMutation.mutateAsync(built.patch)
    editing.value = null
    toast.success(t('ui.saved'))
  } catch (e) {
    fieldError.value = extractApiError(e, t('adminScreens.adminMasterReview.saveFailed'))
  } finally {
    savingField.value = false
  }
}
</script>

<style scoped>
.profile-form {
  display: flex;
  flex-direction: column;
}

.profile-form__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.profile-form__muted {
  color: var(--velo-text-secondary);
}

/* The read-only summary sits in the value column like the other rows: the
   picker's own card backdrop and padding would push it off the column. */
.profile-form__picker :deep(.mtp__chip-card) {
  padding: 0;
  background: none;
  box-shadow: none;
}
</style>
