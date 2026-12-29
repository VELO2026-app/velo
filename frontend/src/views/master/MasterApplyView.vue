<!--
  VELO Frontend -- MasterApplyView (Phase B redesign, slice-2)

  3-step master application form, restyled to the operator Figma. Standalone
  route (no MasterShell, no tab bar) — accessible to role='user'.

  Steps:
    1. Profile   -- display_name (required), gender (BE-393, required, only
                    where the instance asks for it), email, phone + the master's
                    legal documents with their consent (FE-196)
    2. Experience -- methods (VChip pills + the custom option
                    (i18n:methodPicker.custom)), topics (BE-314, at least one,
                    only where the instance asks for them -- sent as
                    experience.topic_ids), experience_years (VSelect), bio
                    (kept), practice languages (utils/languages.ts -- sent as
                    experience.languages, E16)
    3. Documents -- diplomas and certificates (EducationDocuments, BE-137:
                    uploaded one by one, at least one where the instance
                    requires it), the profile-photo zone
                    (honest stub → Zod E13: tap shows the unavailable toast
                    (i18n:masterScreens.masterApply.upload.unavailable),
                    no file POST)
                    + privacy paragraph + processing consent (both texts are
                    the brand package's, the core has none)

  FORKS (operator-locked): NO password fields (Telegram initData auth, F1) ·
  bio retained (F2) · language sent (F3, E16) · full method list incl.
  kundalini yoga (i18n:practice.styles.kundalini, F6). Step indicator = the
  canonical VPaginationDots (top-left).

  THE LEGAL DOCUMENTS (FE-196; Figma 5120:11022, DSGN-30): the master's own set,
  LegalConsentBlock. The consent is recorded on step 1's button, after the
  fields are valid, and step 2 opens on the server's answer. No documents or no
  answer -- no way on (platform/legal.ts). The submit reads the documents again:
  a version that came later in the form brings the applicant back to step 1, and
  a failed read sends nothing. The server does not hold an application without
  the consent, this screen does.

  All other data is sent as one POST /api/v1/masters/apply on step-3 submit
  (the uploaded documents go with it on the server, the request names none). On
  success -> /master/pending.

  Back on step 1 -> backOrHome (typically /user/profile); steps 2-3 -> prev step.
  FE-411: at a computer an admin's back on step 1 is a switch to the console.
-->

<template>
  <div class="apply-view">
    <!-- Non-scrolling top block: the application header
         (i18n:masterScreens.masterApply.title) + step dots float ABOVE the
         fogged feed, so scrolling body text can never ride up over them (J2g). -->
    <div class="apply-view__top">
      <VHeader :title="t('masterScreens.masterApply.title')" show-back @back="onBack" />
      <!-- Canonical step dots, top-left (operator 2026-06-27). -->
      <VPaginationDots :total="3" :active="step - 1" class="apply-view__dots" />
    </div>

    <!-- Scrolling feed: top fog-mask dissolves content at the header edge (reuses
         the dashboard/diary island gradient). Tap-to-dismiss keyboard is
         app-global now (useKeyboardDismiss, B1). -->
    <div ref="contentEl" class="apply-view__content velo-kbd-scroll">
      <!-- ================================================================
           STEP 1: PROFILE
           ================================================================ -->
      <template v-if="step === 1">
        <h2 class="apply-view__step-title">
          {{ t('masterScreens.masterApply.step1.title') }}<span class="apply-view__req">*</span>
        </h2>

        <VInput
          v-model="form.display_name"
          floating-label
          autocomplete="name"
          :maxlength="NAME_MAX_CHARS"
          :label="t('masterCard.masterName.label')"
          :error="errors.display_name"
        />
        <!-- Gender (BE-393), only where the instance asks for it. -->
        <div v-if="genderAsked" class="apply-view__field">
          <span id="apply-gender-label" class="apply-view__label">{{
            t('masterScreens.masterApply.fields.gender')
          }}</span>
          <VCard class="apply-view__gender" padding="none">
            <VRadioGroup
              :model-value="gender"
              :options="genderOptions"
              aria-labelledby="apply-gender-label"
              @update:model-value="onGender"
            />
          </VCard>
          <VFieldError id="err-gender" :message="errors.gender" size="lg" />
        </div>
        <VInput
          ref="emailField"
          v-model="form.email"
          floating-label
          label="E-mail"
          type="email"
          kind="email"
          :maxlength="EMAIL_MAX_CHARS"
          :error="emailError"
          @blur="onEmailBlur"
        />
        <!-- No native maxlength: it would cut a pasted number before the cleaner. -->
        <VInput
          :model-value="form.phone"
          floating-label
          :label="t('masterScreens.masterApply.fields.phone')"
          type="tel"
          kind="tel"
          @update:model-value="onPhone"
        />

        <section class="apply-view__legal" aria-labelledby="apply-legal-label">
          <h3 id="apply-legal-label" class="apply-view__label">
            {{ t('masterScreens.masterApply.legal.title') }}
          </h3>
          <LegalConsentBlock
            ref="legalBlock"
            v-model="acceptedDocuments"
            set="master"
            :disabled="savingConsent"
          />
          <VFieldError id="err-legal" :message="errors.legal" />
        </section>

        <VButton
          variant="primary"
          block
          size="lg"
          class="apply-view__next"
          :loading="savingConsent"
          :disabled="!legalBlock?.askable"
          @click="goToStep2"
        >
          {{ consentFailed ? t('common.retry') : t('masterScreens.masterApply.next') }}
        </VButton>
      </template>

      <!-- ================================================================
           STEP 2: EXPERIENCE
           ================================================================ -->
      <template v-else-if="step === 2">
        <h2 class="apply-view__step-title">
          {{ t('masterScreens.masterApply.step2.title') }}<span class="apply-view__req">*</span>
        </h2>

        <!-- Practice directions
             (i18n:masterScreens.masterApply.fields.directions) — TWO-LEVEL
             taxonomy, extracted into the shared
             MethodTaxonomyPicker (batch L, single source of truth). The outer
             label + validation error stay here; the picker owns the direction
             chips, the per-direction style cards and the custom option
             (i18n:methodPicker.custom). v-model is
             the flat `methods: string[]` payload (unchanged schema). -->
        <div class="apply-view__field">
          <label class="apply-view__label">{{
            t('masterScreens.masterApply.fields.directions')
          }}</label>
          <MethodTaxonomyPicker v-model="methods" />
          <VFieldError id="err-methods" :message="errors.methods" size="lg" />
        </div>

        <!-- Topics (BE-314), only where the instance asks for them; also after a
             refusal for lack of them, with what there is to say. -->
        <div v-if="topicsShown || topicsRefused" class="apply-view__field">
          <span id="apply-topics-label" class="apply-view__label">{{
            t('masterScreens.masterApply.fields.topics')
          }}</span>
          <VLoader v-if="topicsLoading" size="sm" />
          <LoadErrorState v-else-if="topicsFailed" @retry="reloadTopics" />
          <p v-else-if="topicList.length === 0" class="apply-view__hint">
            {{ t('masterScreens.masterApply.fields.noTopics') }}
          </p>
          <VCard
            v-else
            class="apply-view__topics"
            padding="none"
            role="group"
            aria-labelledby="apply-topics-label"
          >
            <VCheckbox
              v-for="topic in topicList"
              :key="topic.id"
              :model-value="checkedTopics.has(topic.id)"
              :label="topic.label"
              @update:model-value="toggleTopic(topic.id)"
            />
          </VCard>
          <VFieldError id="err-topics" :message="errors.topics" size="lg" />
        </div>

        <VSelect
          v-model="experienceLabel"
          :label="t('masterScreens.masterApply.fields.experience')"
          :options="EXPERIENCE_OPTIONS"
          :error="errors.experience_years"
        />

        <VTextarea
          v-model="form.bio"
          :label="t('masterScreens.masterApply.fields.about')"
          :placeholder="t('masterScreens.masterApply.fields.aboutPlaceholder')"
          :rows="4"
          :maxlength="BIO_MAX_CHARS"
          :error="errors.bio"
        />

        <!-- Practice language
             (i18n:masterScreens.masterApply.fields.language) (E16): sent with
             the application as
             experience.languages (selectedLanguages), at least one. -->
        <div class="apply-view__field">
          <label class="apply-view__label">{{
            t('masterScreens.masterApply.fields.language')
          }}</label>
          <VCard class="apply-view__langs" padding="none">
            <VCheckbox
              v-for="l in LANGUAGES"
              :key="l"
              :model-value="checkedLanguages.has(l)"
              :label="practiceLanguageName(l)"
              @update:model-value="toggleLanguage(l)"
            />
          </VCard>
          <VFieldError id="err-languages" :message="errors.languages" size="lg" />
        </div>

        <VButton variant="primary" block size="lg" class="apply-view__next" @click="goToStep3">
          {{ t('masterScreens.masterApply.next') }}
        </VButton>
      </template>

      <!-- ================================================================
           STEP 3: DOCUMENTS (education: BE-137; the photo = honest stub, Zod E13)
           ================================================================ -->
      <template v-else>
        <h2 class="apply-view__step-title">
          {{ t('masterScreens.masterApply.step3.title') }}<span class="apply-view__req">*</span>
        </h2>
        <p class="apply-view__intro">
          {{ t('masterScreens.masterApply.step3.privacyNote') }}
        </p>

        <!-- Diplomas and certificates (BE-137): uploaded one by one, sent with
             the application. No identity document is asked for (owner's ruling). -->
        <div class="apply-view__field">
          <label class="apply-view__label">{{
            t('masterScreens.masterApply.fields.certificates')
          }}</label>
          <p class="apply-view__hint">
            {{ t('masterScreens.masterApply.upload.multiHint') }}
          </p>
          <EducationDocuments v-model="documents" :error="errors.documents" />
        </div>

        <!-- Profile photo -->
        <div class="apply-view__field">
          <label class="apply-view__label">{{ t('masterScreens.masterApply.fields.photo') }}</label>
          <p class="apply-view__hint">
            {{ t('masterScreens.masterApply.step3.photoNote') }}
          </p>
          <VCard class="apply-view__upload-card" padding="sm">
            <button type="button" class="apply-view__upload" @click="onUpload">
              <IconFile :size="26" class="apply-view__upload-icon" />
              <span class="apply-view__upload-text">{{
                t('masterScreens.masterApply.upload.photo')
              }}</span>
            </button>
          </VCard>
        </div>

        <VCard class="apply-view__consent" padding="none">
          <VCheckbox v-model="form.docsConsent">
            {{ t('masterScreens.masterApply.step3.docsConsent') }}
          </VCheckbox>
        </VCard>
        <VFieldError id="err-docs" :message="errors.docs" size="lg" />

        <VButton
          variant="primary"
          block
          size="lg"
          class="apply-view__next"
          :loading="submitting"
          @click="submit()"
        >
          {{ t('common.submitSend') }}
        </VButton>

        <!-- Without documents, and so without the consent to process them:
             gone where the instance requires one, and once one is uploaded. -->
        <VButton
          v-if="canSkipDocuments"
          variant="ghost"
          block
          size="lg"
          class="apply-view__skip"
          :disabled="submitting"
          @click="submit(true)"
        >
          {{ t('common.skip') }}
        </VButton>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { backOrHome } from '@/router/backOrHome'
import { getLocale, t } from '@/locales'
import { ref, reactive, computed, toRef, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import {
  VButton,
  VFieldError,
  VInput,
  VTextarea,
  VSelect,
  VCard,
  VCheckbox,
  VPaginationDots,
  VRadioGroup,
  VLoader,
} from '@/components/ui'
import { IconFile } from '@/components/icons'
import { useToast } from '@/composables/useToast'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { EMAIL_MAX_CHARS, PHONE_MAX_CHARS, phoneText } from '@/utils/inputRules'
import { applyMaster } from '@/api/masters'
import type { AcceptedDocument } from '@/api/legal'
import type { MasterApplyRequest, MasterDocumentResponse } from '@/api/types'
import { extractApiError } from '@/composables/useApiError'
import { ApiResponseError } from '@/api/client'
import { useAppSettings } from '@/composables/queries/appSettings'
import { masterAppliedKey, masterRejectionSeenKey } from '@/utils/constants'
import { LANGUAGES, practiceLanguageName } from '@/utils/languages'
import EducationDocuments from '@/components/shared/EducationDocuments.vue'
import LegalConsentBlock from '@/components/shared/LegalConsentBlock.vue'
import MethodTaxonomyPicker from '@/components/shared/MethodTaxonomyPicker.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import {
  readLegalDocumentsNow,
  useAcceptLegalDocuments,
  useLegalSetAccepted,
} from '@/composables/queries/legal'
import { useTopics } from '@/composables/queries/topics'
import { loadMasterProfile } from '@/composables/queries/master'
import { useQueryCache } from '@pinia/colada'
import { useAuthStore } from '@/stores/auth'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { userZoneClosed } from '@/utils/masterWeb'

const router = useRouter()
const toast = useToast()
const queryCache = useQueryCache()
const authStore = useAuthStore()
const { switchTo } = useRoleSwitch()
const settings = useAppSettings()

// -- Step state --
const step = ref(1)
const submitting = ref(false)

// PROMPT №565 (T23-2): .apply-view__content is ONE persistent scrolling
// container across all 3 steps (the v-if/v-else-if chain swaps only its
// children, never the container itself, .vue:460-479) -- so whatever
// scrollTop a step was left at carries straight into the next one. All FOUR
// transitions share this same code path (goToStep2 1->2, goToStep3 2->3,
// onBack's step.value-- covers both 3->2 and 2->1), so a single watch here
// -- not a per-button scrollTo -- covers every direction at once.
const contentEl = ref<HTMLElement | null>(null)
watch(step, () => {
  if (contentEl.value) contentEl.value.scrollTop = 0
})

// -- Experience years options: label -> integer value mapping --
const EXPERIENCE_OPTIONS = [
  { label: t('masterScreens.masterApply.experience.less1'), value: '0' },
  { label: t('masterScreens.masterApply.experience.1_3'), value: '2' },
  { label: t('masterScreens.masterApply.experience.3_5'), value: '4' },
  { label: t('masterScreens.masterApply.experience.5_10'), value: '7' },
  { label: t('masterScreens.masterApply.experience.over10'), value: '11' },
]

// -- Form state --
const form = reactive({
  // Step 1
  display_name: '',
  email: '',
  phone: '',
  // Step 2
  bio: '',
  // Step 3
  docsConsent: false,
})

// -- What the fields of the profile take (FE-550) ----------------------------
/** A master's name (core/text.py PersonName). */
const NAME_MAX_CHARS = 100
/** The bio (masters/schemas.py BioText). */
const BIO_MAX_CHARS = 2000

const emailField = ref<{ focus: () => void } | null>(null)
const {
  formatError: emailError,
  checkFormat: checkEmail,
  onAddressBlur: onEmailBlur,
} = useEmailCheck(toRef(form, 'email'), emailField)

function onPhone(typed: string): void {
  form.phone = phoneText(typed, PHONE_MAX_CHARS)
}

// -- Method selection (batch L) ----------------------------------------------
// The two-level direction→style taxonomy now lives in MethodTaxonomyPicker; this
// view only holds the flat `methods: string[]` payload it emits (v-model). The
// picker owns seeding/flattening, the custom option (i18n:methodPicker.custom)
// and its own focus-scroll.
const methods = ref<string[]>([])

// Experience years stored as string value label, mapped to int on submit
const experienceLabel = ref('')

// Languages the master runs practices in (E16). Sent with the application as
// experience.languages (flat list, in the order of LANGUAGES, whatever the
// order of the taps); freely editable later on the profile. Nothing starts
// checked: a preset would end up in the profile of a master who never chose it
// (FE-414). Step 2 requires at least one.
const checkedLanguages = ref(new Set<string>())
const selectedLanguages = computed((): string[] =>
  LANGUAGES.filter((l) => checkedLanguages.value.has(l)),
)
function toggleLanguage(language: string): void {
  if (!checkedLanguages.value.delete(language)) checkedLanguages.value.add(language)
}

// -- Gender (BE-393) ---------------------------------------------------------
// Asked where the instance's settings say so, and required there. Those
// settings keep their starting value (off) while they cannot be read, so a
// refusal of the server (gender_required) shows the field as well.
const gender = ref<'' | 'female' | 'male'>('')
const genderRefused = ref(false)
const genderAsked = computed(() => settings.value.master_gender_enabled || genderRefused.value)
const genderOptions = computed(() => [
  { value: 'female', label: t('masterScreens.masterApply.gender.female') },
  { value: 'male', label: t('masterScreens.masterApply.gender.male') },
])
function onGender(value: string): void {
  if (value === 'female' || value === 'male') gender.value = value
}

// -- The legal documents (FE-196) ---------------------------------------------
// What the applicant ticked, in the versions on screen; the block drops it when
// a new version comes.
const acceptedDocuments = ref<AcceptedDocument[] | null>(null)
const legalBlock = useTemplateRef<InstanceType<typeof LegalConsentBlock>>('legalBlock')
/** Recorded by the server, in the versions in force now. */
const consentRecorded = useLegalSetAccepted('master')
const { mutateAsync: recordConsent } = useAcceptLegalDocuments()
const savingConsent = ref(false)
const consentFailed = ref(false)
watch(acceptedDocuments, () => {
  errors.legal = ''
  consentFailed.value = false
})

// -- Topics (BE-314) ----------------------------------------------------------
// Asked where the instance's settings say so, at least one there; a refusal of
// the server (topics_required) shows the field as well, as for gender.
const topicsRefused = ref(false)
const {
  shown: topicsShown,
  list: topicList,
  loading: topicsLoading,
  failed: topicsFailed,
  reload: reloadTopics,
} = useTopics({ refused: () => topicsRefused.value })
const checkedTopics = ref(new Set<string>())
/** Sent in the admin's order; a topic the list no longer offers is not sent. */
const selectedTopics = computed((): string[] =>
  topicList.value.filter((topic) => checkedTopics.value.has(topic.id)).map((topic) => topic.id),
)
function toggleTopic(id: string): void {
  if (!checkedTopics.value.delete(id)) checkedTopics.value.add(id)
  // Cleared by the person's own tap only: a list read again keeps the message.
  if (selectedTopics.value.length > 0) errors.topics = ''
}

// -- Education documents (BE-137, BE-338) --------------------------------------
// What the server holds of the applicant's; null while it is not known. One is
// required where the instance's settings say so, and a refusal of the server
// (education_document_required) says it as well, as for gender.
const documents = ref<MasterDocumentResponse[] | null>(null)
const documentRefused = ref(false)
const documentRequired = computed(
  () => settings.value.education_document_required || documentRefused.value,
)
const canSkipDocuments = computed(() => !documentRequired.value && !documents.value?.length)

// -- Validation errors --
const errors = reactive({
  display_name: '',
  gender: '',
  legal: '',
  methods: '',
  topics: '',
  experience_years: '',
  bio: '',
  languages: '',
  documents: '',
  docs: '',
})

// Owner TZ 2026-11-01 §6: after a failed step attempt a field that became
// valid loses its error immediately; typing never ADDS errors.
watch(
  () => form.display_name,
  (v) => {
    if (errors.display_name && v.trim()) errors.display_name = ''
  },
)
watch(gender, (v) => {
  if (errors.gender && v) errors.gender = ''
})
watch(methods, (list) => {
  if (errors.methods && list.length > 0) errors.methods = ''
})
watch(experienceLabel, (v) => {
  if (errors.experience_years && v) errors.experience_years = ''
})
watch(
  () => form.bio,
  (v) => {
    if (errors.bio && v.trim()) errors.bio = ''
  },
)
watch(selectedLanguages, (list) => {
  if (errors.languages && list.length > 0) errors.languages = ''
})
watch(documents, (list) => {
  if (errors.documents && list?.length) errors.documents = ''
})
watch(
  () => form.docsConsent,
  (v) => {
    if (errors.docs && v) errors.docs = ''
  },
)

// -- Experience years numeric value --
const experienceYears = computed((): number => {
  const opt = EXPERIENCE_OPTIONS.find((o) => o.value === experienceLabel.value)
  return opt ? parseInt(opt.value, 10) : 0
})

// -- Upload stub of the profile photo (Zod E13) --
function onUpload(): void {
  toast.info(t('masterScreens.masterApply.upload.unavailable'))
}

// -- Navigation --
function onBack(): void {
  if (step.value > 1) {
    step.value -= 1
  } else if (userZoneClosed() && authStore.allowedRoles.includes('admin')) {
    // FE-411: an admin who switched to the master role without a master profile
    // lands here, and the screen before (the console) refuses that role.
    void switchTo('admin')
  } else {
    backOrHome(router, 'user-dashboard')
  }
}

// -- Step 1 validation and advance --
/** The fields of step 1; the first invalid one says so. */
function profileValid(): boolean {
  errors.display_name = ''
  errors.gender = ''
  if (!form.display_name.trim()) {
    errors.display_name = t('masterCard.masterName.required')
    return false
  }
  if (genderAsked.value && !gender.value) {
    errors.gender = t('masterScreens.masterApply.validation.chooseGender')
    return false
  }
  // The address is optional; a typed one has to read as one (the server's
  // EmailStr), else the refusal comes back as a toast two steps later.
  return !form.email.trim() || checkEmail()
}

async function goToStep2(): Promise<void> {
  if (savingConsent.value) return
  errors.legal = ''
  consentFailed.value = false
  if (!profileValid()) return
  if (!acceptedDocuments.value) {
    errors.legal = t('masterScreens.masterApply.legal.required')
    return
  }
  // Recorded already when the applicant came back to this step.
  if (!consentRecorded.value) {
    savingConsent.value = true
    try {
      await recordConsent({ language: getLocale(), documents: acceptedDocuments.value })
    } catch {
      consentFailed.value = true
      errors.legal = t('legal.consent.saveFailed')
    } finally {
      savingConsent.value = false
    }
    // Not recorded; or a new version came meanwhile, and the block asks again.
    if (!consentRecorded.value) return
    // The fields stayed open while the consent was on its way.
    if (!profileValid()) return
  }
  step.value = 2
}

// -- Step 2 validation and advance --
function goToStep3(): void {
  errors.methods = ''
  errors.topics = ''
  errors.experience_years = ''
  errors.bio = ''
  errors.languages = ''
  if (methods.value.length === 0) {
    errors.methods = t('masterScreens.masterApply.validation.chooseDirection')
    return
  }
  // Drawn with its list on the way or failed too: nothing is picked then, and
  // the field says why.
  if (topicsShown.value && selectedTopics.value.length === 0) {
    errors.topics = t('masterScreens.masterApply.validation.chooseTopic')
    return
  }
  if (!experienceLabel.value) {
    errors.experience_years = t('masterScreens.masterApply.validation.chooseExperience')
    return
  }
  if (!form.bio.trim()) {
    errors.bio = t('masterScreens.masterApply.validation.tellAboutYourself')
    return
  }
  if (selectedLanguages.value.length === 0) {
    errors.languages = t('masterScreens.masterApply.validation.chooseLanguage')
    return
  }
  step.value = 3
}

// -- Final submit --
// FP-04: double-submit guard must come before validation — parallel clicks both
// pass the consent check before the guard fires.
//
// `skipDocuments` (the skip button, i18n:common.skip): the applicant proceeds
// WITHOUT
// documents, so there is nothing to consent to: it bypasses the docs-consent
// gate. The button is there only while no document is uploaded and none is
// required (canSkipDocuments). Steps 1-2
// (name / methods / experience) were already enforced by goToStep2 /
// goToStep3 and are untouched.
async function submit(skipDocuments = false): Promise<void> {
  if (submitting.value) return

  errors.docs = ''
  errors.documents = ''
  // A list that did not load is no reason to stop: the server counts.
  if (documentRequired.value && documents.value?.length === 0) {
    errors.documents = t('masterScreens.masterApply.document.required')
    return
  }
  if (!skipDocuments && !form.docsConsent) {
    errors.docs = t('masterScreens.masterApply.validation.consentRequired')
    return
  }
  // What was checked is what is sent: the form stays open during the requests.
  const application: MasterApplyRequest = {
    profile: {
      display_name: form.display_name.trim(),
      email: form.email.trim() || null,
      phone: form.phone.trim() || null,
      ...(genderAsked.value && gender.value ? { gender: gender.value } : {}),
    },
    experience: {
      methods: [...methods.value],
      languages: selectedLanguages.value,
      experience_years: experienceYears.value,
      bio: form.bio.trim() || null,
      ...(selectedTopics.value.length > 0 ? { topic_ids: selectedTopics.value } : {}),
    },
  }

  submitting.value = true
  try {
    await readLegalDocumentsNow(queryCache)
    // A version of the legal documents came after step 1: the block there says so.
    if (!consentRecorded.value) {
      step.value = 1
      return
    }
    const res = await applyMaster(application)

    if (res.status === 'verified') {
      // Self-provision (PROMPT №307): a no-profile role='master' account (an
      // admin who switched into master mode) is verified immediately -- go
      // straight to the master zone, no pending screen, no applicant marker.
      // Refetch the profile so masterNoProfileGuard sees it instead of the
      // stale "no application" from the earlier 403.
      await loadMasterProfile(queryCache, { force: true })
      toast.success(t('masterScreens.masterApply.toast.profileCreated'))
      void router.push({ name: 'master-dashboard' })
    } else {
      // Normal application (role='user') -> pending verdict flow. Mark the
      // account as an actual applicant so the master-pending guard lets a
      // still-role='user' applicant through (backend promotes role later).
      // Bug 1 follow-up (PROMPT №406): re-arm the rejection screen for this new
      // application. Without this, a second rejection would be invisible
      // forever -- the per-user seen-key set by the FIRST rejection would
      // still be there. Safe: the backend always resets status to "pending"
      // on submit/resubmit (masters/service.py:76 _build_data, reused by
      // _build_reapply_data), so roleRedirect's `status === 'rejected'` check
      // cannot fire in the interim -- this only re-arms visibility for a
      // genuine future rejection, it does not resurrect the old screen.
      if (authStore.user?.id) {
        sessionStorage.setItem(masterAppliedKey(authStore.user.id), '1')
        localStorage.removeItem(masterRejectionSeenKey(authStore.user.id))
      }
      toast.success(t('masterScreens.masterApply.toast.applicationSent'))
      void router.push({ name: 'master-pending' })
    }
  } catch (e) {
    if (e instanceof ApiResponseError && e.code === 'gender_required') {
      genderRefused.value = true
      errors.gender = t('masterScreens.masterApply.validation.chooseGender')
      step.value = 1
      return
    }
    if (e instanceof ApiResponseError && e.code === 'education_document_required') {
      documentRefused.value = true
      errors.documents = t('masterScreens.masterApply.document.required')
      return
    }
    if (
      e instanceof ApiResponseError &&
      (e.code === 'topics_required' || e.code === 'topic_unavailable')
    ) {
      topicsRefused.value = true
      errors.topics =
        e.code === 'topics_required'
          ? t('masterScreens.masterApply.validation.chooseTopic')
          : t('masterScreens.masterApply.validation.topicsChanged')
      step.value = 2
      void reloadTopics()
      return
    }
    toast.error(extractApiError(e, t('masterScreens.masterApply.toast.applicationFailed')))
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.apply-view {
  /* Bounded to AppFrame's height (its `> *` rule gives flex:1; min-height:0), so
     the inner feed scrolls instead of the whole page — the precondition for the
     header fog (J2g). */
  height: 100%;
  min-height: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* Non-scrolling top block — header + dots sit above the fogged feed (J2g). */
.apply-view__top {
  flex-shrink: 0;
  position: relative;
  z-index: var(--z-sticky);
}

/* Step dots — top-left at the screen rail (standalone route, WS-1 24px rail). */
.apply-view__dots {
  padding: var(--space-2) var(--velo-rail-pad-x) 0;
}

/* -- Content area (the scrolling feed) -- */
.apply-view__content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* Scrollbar hidden (app-wide convention) so content rides the single 24px rail. */
  scrollbar-width: none;
  -ms-overflow-style: none;
  /* Top fog-mask: content dissolves at the header edge on scroll (reuses the
     dashboard/diary island gradient — not a new mechanism). The fade sits inside
     the top padding, so at rest the first block is fully crisp (layout
     unchanged). Bottom stays crisp — the next/submit actions
     (i18n:masterScreens.masterApply.next / i18n:common.submitSend) must not fade. */
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0,
    var(--velo-fog-color) var(--space-4),
    var(--velo-fog-color) 100%
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0,
    var(--velo-fog-color) var(--space-4),
    var(--velo-fog-color) 100%
  );
  /* Standalone route (outside MobileLayout) — apply the screen rail directly
     and clear the home indicator (--velo-safe-bottom, global.css; FE-240). */
  padding: var(--space-4) var(--velo-rail-pad-x) calc(var(--space-8) + var(--velo-safe-bottom));
  display: flex;
  flex-direction: column;
  /* Tightened inter-block spacing per the right mockup (J1d / J2a). */
  gap: var(--space-3);
}

.apply-view__content::-webkit-scrollbar {
  display: none;
}

/* Tightened spacing (J1d / J2a): the DS field wrappers carry their own
   margin-bottom, which would stack on top of the flex gap. Zero it here so the
   single gap governs the rhythm. */
.apply-view__content :deep(.v-input),
.apply-view__content :deep(.v-select),
.apply-view__content :deep(.v-textarea) {
  margin-bottom: 0;
}

.apply-view__step-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  -webkit-text-stroke: var(--velo-text-stroke-strong) var(--velo-text-primary);
  margin-bottom: var(--space-1);
}

.apply-view__intro {
  font-size: var(--velo-fs-14);
  /* Brightened from --velo-text-muted → secondary so the privacy copy is legible
     over the photo background (J3a). */
  color: var(--velo-text-secondary);
  line-height: 1.4;
  margin: 0;
}

/* -- Fields -- */
.apply-view__field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.apply-view__label {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  -webkit-text-stroke: var(--velo-text-stroke-strong) var(--velo-text-primary);
}

.apply-view__hint {
  font-size: var(--velo-fs-14);
  /* MA2 (operator 2026-07-12): brightened to match .apply-view__intro so the
     Step-3 upload captions (certificates / profile photo:
     i18n:masterScreens.masterApply.fields.certificates,
     i18n:masterScreens.masterApply.fields.photo) read at the same
     legibility as the top privacy paragraph, not the fainter muted tone. */
  color: var(--velo-text-secondary);
  line-height: 1.4;
  margin: 0;
}

/* Step-title required marker (owner 2026-10-01 canon). Error lines are
   VFieldError rows (owner TZ 2026-11-01): 0px while closed, expanding
   smoothly; the fs-16 text is the `size="lg"` variant. */
.apply-view__req {
  color: var(--velo-error);
}

/* -- The legal documents: the heading, the block and its error -- */
.apply-view__legal {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
}

.apply-view__legal h3 {
  margin: 0;
  font-weight: var(--velo-fw-body);
}

/* A row of this form is lower and lighter than the sign-up's (DSGN-30). */
.apply-view__legal :deep(.legal-consent__row) {
  min-height: 70px;
}

.apply-view__legal :deep(.legal-consent__title) {
  font-weight: var(--velo-fw-body);
}

/* -- Gender card: the radio rows are 44px tall by themselves -- */
.apply-view__gender {
  padding: var(--space-1) var(--space-3);
}

/* -- Checkbox cards: topics and languages -- */
.apply-view__topics,
.apply-view__langs {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
}

/* -- The photo's upload zone (stub), in a white VCard backing plate (J3b) -- */
.apply-view__upload-card {
  /* The white plate; the bespoke dropzone button sits inside it. */
  padding: var(--space-2);
}

.apply-view__upload {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--velo-gap-6);
  width: 100%;
  height: 80px;
  border: 1px solid var(--velo-text-primary);
  border-radius: var(--velo-radius-9);
  background: transparent;
  cursor: pointer;
  color: var(--velo-text-primary);
  transition: opacity var(--transition-fast);
}

.apply-view__upload:hover {
  opacity: 0.85;
}

.apply-view__upload-icon {
  color: var(--velo-text-primary);
}

.apply-view__upload-text {
  font-size: var(--velo-fs-18);
  letter-spacing: 0.02em;
}

/* -- Consent card -- */
.apply-view__consent {
  padding: var(--space-3);
}

.apply-view__next {
  margin-top: auto;
}

/* Skip (i18n:common.skip) — secondary path directly under submit
   (i18n:common.submitSend). */
.apply-view__skip {
  margin-top: var(--space-2);
}
</style>
