<!--
  VELO Frontend -- EditProfileView (Profile redesign Screens C + D)

  Edit-profile form (Figma node 4715:3685, 72_Edit Profile) plus the
  delete-account confirmation modal (Figma node 73, 73_Delete-confirm).

  FIELDS:
    - Name      -> by the mode (BE-127, PM-13). A master's is ONE field, the
                  name of the master profile (PATCH /masters/me/display-name),
                  shown once the profile is read. A client's are the account's
                  first_name and last_name; an emptied surname is sent as null.
    - Birth date -> credentials JSONB "birth_date", ISO YYYY-MM-DD
                  (BirthDateField). Set or changed here, never cleared (PM-44).
    - E-mail    -> NOT edited here (FE-281): the account address is data the
                  backend confirms (BE-265); the profile PATCH no longer takes it.
    - Phone    -> credentials JSONB "phone". Soft, international validation
                  (digits/space/+()-, >=5 digits). Empty string clears it.
    - About     -> max 2000 chars. A client's is credentials JSONB "bio",
                  empty clears. A master's is the master profile's (BE-391),
                  the text of the application that clients read: a stored one
                  cannot be erased (the application requires it too).
    - Change photo -> stub toast (no upload infra; avatar comes from Telegram).
    - Request (FE-483, BE-390; not a master's) -> request_topic_ids +
                  request_text, the answer of the onboarding's last step, edited
                  the way that step asks it (DSGN-74): a checkbox per shown topic
                  (GET /topics, the admin's order) and, last, the own-variant
                  pick that opens the own words. Sent with the form, only what
                  changed; a topic the list no longer shows is the server's to
                  keep (it is not drawn and not sent). The own words go only
                  while their pick is on: unpicked, "" clears them.

    - Methods (a master's) -> a change-request an admin decides, sent by its
                  own button: the set, the comment (FE-515) and one education
                  document with the consent to process it (FE-518).

  SAVE: collects only changed fields and sends them via updateProfile (PATCH
  /users/me). phone/bio cleared by sending "" (not null) -- matches the
  backend variant (b) semantics. A master's name and About go by requests of
  their own (PATCH /masters/me/display-name, /bio) after the person's one, and
  the person's own names and "bio" are left as they are. They are not one
  transaction: a refused name says so under its field, a failed About in a toast.

  DELETE (Screen D): the red delete CTA
  (i18n:user.screens.editProfile.deleteCta) opens a confirm modal. The
  confirm action is a STUB — onConfirmDelete toasts unavailability
  (i18n:user.screens.editProfile.toast.deleteUnavailable) and does NOT
  call any delete endpoint (real account-deletion + balance-forfeit pending
  backend; see the inline note in onConfirmDelete). deleteMe() only resets
  onboarding (not a real erase), so it is intentionally NOT wired here.

  VInput note: VInput has no `error` prop (unlike VTextarea), so the phone
  validation message is rendered as a sibling <p> under the field.

  Route: /user/profile/edit (name: 'user-edit-profile')
-->

<template>
  <div class="edit-profile">
    <VHeader :title="t('user.screens.editProfile.title')" show-back @back="router.back()" />

    <div class="edit-profile__content">
      <!-- Avatar + change photo (stub) -->
      <div class="edit-profile__avatar-block">
        <VAvatar :name="displayName" :url="user?.avatar_url ?? undefined" size="xl" />
        <button
          type="button"
          class="edit-profile__change-photo velo-tap-target"
          @click="onChangePhoto"
        >
          {{ t('user.screens.editProfile.changePhoto') }}
        </button>
      </div>

      <!-- A master: the name of the master profile, worded as in the application. -->
      <VInput
        v-if="isMaster && masterLoaded"
        v-model="form.masterName"
        :label="t('masterCard.masterName.label')"
        :placeholder="t('masterCard.masterName.label')"
        autocomplete="name"
        :maxlength="NAME_MAX_CHARS"
        :error="nameError"
      />
      <!-- A client: name + surname (two explicit fields — operator Q C2=B) -->
      <template v-else-if="!isMaster">
        <VInput
          v-model="form.firstName"
          :label="t('user.screens.editProfile.fields.firstName')"
          :placeholder="t('user.screens.editProfile.fields.firstName')"
          autocomplete="given-name"
          :maxlength="NAME_MAX_CHARS"
          :error="firstNameError"
        />
        <VInput
          v-model="form.lastName"
          :label="t('user.screens.editProfile.fields.lastName')"
          :placeholder="t('user.screens.editProfile.fields.lastName')"
          autocomplete="family-name"
          :maxlength="NAME_MAX_CHARS"
          @focus="onFieldFocus"
        />
      </template>

      <!-- Birth date (FE-449): set or change; saved with the form. -->
      <BirthDateField v-model="form.birthDate" />

      <!-- The client's request (FE-483): the onboarding's last step, saved with the form. -->
      <section
        v-if="!isMaster"
        class="edit-profile__methods edit-profile__request"
        aria-labelledby="edit-profile-request-label"
        data-testid="edit-profile-request"
      >
        <h2 id="edit-profile-request-label" class="edit-profile__methods-label">
          {{ t('user.screens.editProfile.request.title') }}
        </h2>
        <p v-if="settings.master_sees_client_request" class="edit-profile__request-hint">
          {{ t('user.screens.editProfile.request.hint') }}
        </p>
        <VLoader v-if="requestTopicsLoading" size="sm" />
        <LoadErrorState v-else-if="requestTopicsFailed" @retry="reloadRequestTopics" />
        <div class="edit-profile__request-list">
          <VCheckbox
            v-for="topic in requestTopicList"
            :key="topic.id"
            :model-value="request.topics.includes(topic.id)"
            :label="topic.label"
            @update:model-value="toggleRequestTopic(topic.id)"
          />
          <VCheckbox
            v-model="request.customOn"
            :label="t('auth.onboarding.goals.options.custom')"
          />
          <!-- The wrapper carries the class: VTextarea forwards attrs to its inner field. -->
          <div v-if="request.customOn" class="edit-profile__request-text">
            <VTextarea
              v-model="request.text"
              :label="t('auth.onboarding.goals.options.custom')"
              hide-label
              :rows="3"
              :maxlength="REQUEST_TEXT_MAX"
              :placeholder="t('auth.onboarding.goals.customPlaceholder')"
              @focus="onFieldFocus"
            />
          </div>
        </div>
      </section>

      <!-- Practice methods (master): flat set + admin-approved change-request (M3).
           Order (L2): below name/surname, above languages/about. -->
      <!-- The master profile could not be read: empty methods and languages would
           look real and be editable, and "Save languages" would overwrite the
           real ones (FE-242) -- an error with Retry instead. -->
      <VEmptyState
        v-if="isMaster && masterProfileUnread"
        icon="warning"
        :title="t('common.loadError')"
      >
        <VButton size="sm" @click="reloadMasterProfile">{{ t('common.retry') }}</VButton>
      </VEmptyState>
      <div v-else-if="isMaster" class="edit-profile__methods">
        <label class="edit-profile__methods-label">{{
          t('user.screens.editProfile.methods.title')
        }}</label>

        <!-- Pending: the proposed set is locked while an admin reviews it —
             shown in the SAME direction→kind white cards (batch L, readonly
             picker), not a flat chip row. Unmatched (custom) strings now
             surface as their own chip (Q3=A, PROMPT №391 — was drop, Q3=C). -->
        <template v-if="methodRequestPending">
          <MethodTaxonomyPicker :model-value="pendingProposedMethods" readonly />
          <div class="edit-profile__methods-status">
            <VBadge variant="warning">{{ t('user.screens.editProfile.methods.pending') }}</VBadge>
          </div>
          <p class="edit-profile__methods-note">{{ methodChangeNote }}</p>
        </template>

        <!-- Editable: two-level direction→kind picker (batch L, shared
             MethodTaxonomyPicker), seeded from the master's current methods
             (surface-unmatched as custom, Q3=A). On submit the flat
             new-vocabulary methods[]
             goes to submitMethodChangeRequest. PC3
             (2026-07-12): the custom option (i18n:methodPicker.custom)
             re-enabled (default allowCustom=true,
             same as the apply wizard) -- the custom string flows through the
             SAME flattenMethods()/submitMethodChangeRequest() path already
             used here, and the backend's proposed_methods field has no
             taxonomy validation (ShortStr list, length-only) -- it already
             accepts off-taxonomy strings pending admin approval. -->
        <template v-else>
          <MethodTaxonomyPicker v-model="selectedMethods" />
          <p v-if="methodRejectReason" class="edit-profile__methods-reject">
            {{ t('user.screens.editProfile.methodRejectReason', { reason: methodRejectReason }) }}
          </p>
          <!-- What the master tells the admin about the change (FE-515): optional.
               The wrapper carries the class: VTextarea forwards attrs to its field. -->
          <div class="edit-profile__methods-comment">
            <VTextarea
              v-model="methodComment"
              :label="t('user.screens.editProfile.methods.comment.label')"
              :placeholder="t('user.screens.editProfile.methods.comment.placeholder')"
              :rows="3"
              :maxlength="METHOD_COMMENT_MAX"
              data-testid="method-comment"
              @focus="onFieldFocus"
            />
          </div>
          <!-- The certificate behind the change (FE-518): optional. -->
          <MethodChangeDocument
            v-model="methodDocument"
            v-model:consent="documentConsent"
            v-model:busy="documentBusy"
            :error="documentConsentError"
            :disabled="submittingMethods"
          />
          <p class="edit-profile__methods-note">{{ methodChangeNote }}</p>
          <VButton
            variant="secondary"
            block
            :disabled="!methodsChanged || documentBusy"
            :loading="submittingMethods"
            @click="onSubmitMethods"
          >
            {{ t('user.screens.editProfile.submitForReview') }}
          </VButton>
        </template>
      </div>

      <!-- Gender (master, BE-393): only where the instance asks for it; freely
           editable, no moderation, and there is no clearing it. -->
      <div v-if="isMaster && masterLoaded && genderAsked" class="edit-profile__methods">
        <span id="edit-profile-gender-label" class="edit-profile__methods-label">{{
          t('user.screens.editProfile.gender.title')
        }}</span>
        <VRadioGroup
          :model-value="selectedGender"
          :options="genderOptions"
          aria-labelledby="edit-profile-gender-label"
          @update:model-value="onGender"
        />
        <VButton
          variant="secondary"
          block
          :disabled="!genderChanged"
          :loading="savingGender"
          @click="onSaveGender"
        >
          {{ t('user.screens.editProfile.saveGender') }}
        </VButton>
      </div>

      <!-- Practice languages (master, i18n:user.screens.editProfile.languages.title):
           freely editable, no moderation (E16, Q2=A). -->
      <div v-if="isMaster && masterLoaded" class="edit-profile__methods">
        <label class="edit-profile__methods-label">{{
          t('user.screens.editProfile.languages.title')
        }}</label>
        <div class="edit-profile__methods-chips">
          <VChip
            v-for="l in LANGUAGES"
            :key="l"
            size="md"
            clickable
            :active="selectedLanguages.includes(l)"
            @click="toggleLanguage(l)"
          >
            {{ practiceLanguageName(l) }}
          </VChip>
        </div>
        <VButton
          variant="secondary"
          block
          :disabled="!languagesChanged"
          :loading="savingLanguages"
          @click="onSaveLanguages"
        >
          {{ t('user.screens.editProfile.saveLanguages') }}
        </VButton>
      </div>

      <!-- Topics (master, BE-314): only where the instance asks for them; freely
           editable, no moderation, the last one cannot be taken off. -->
      <div v-if="isMaster && masterLoaded && topicsShown" class="edit-profile__methods">
        <span id="edit-profile-topics-label" class="edit-profile__methods-label">{{
          t('user.screens.editProfile.topics.title')
        }}</span>
        <VLoader v-if="topicsLoading" size="sm" />
        <LoadErrorState v-else-if="topicsFailed" @retry="reloadTopics" />
        <template v-else>
          <div
            class="edit-profile__methods-chips edit-profile__topics"
            role="group"
            aria-labelledby="edit-profile-topics-label"
          >
            <VChip
              v-for="topic in topicList"
              :key="topic.id"
              size="md"
              clickable
              :active="selectedTopics.includes(topic.id)"
              :aria-pressed="selectedTopics.includes(topic.id)"
              @click="toggleTopic(topic.id)"
            >
              {{ topic.label }}
            </VChip>
          </div>
          <p v-if="pickedTopics.length === 0" class="edit-profile__methods-note">
            {{ t('user.screens.editProfile.topics.atLeastOne') }}
          </p>
          <VButton
            variant="secondary"
            block
            :disabled="!topicsChanged"
            :loading="savingTopics"
            @click="onSaveTopics"
          >
            {{ t('user.screens.editProfile.saveTopics') }}
          </VButton>
        </template>
      </div>

      <!-- About. A master's comes with the master profile: none while it is unread. -->
      <VTextarea
        v-if="!isMaster || masterLoaded"
        v-model="form.bio"
        :label="t('user.screens.editProfile.about.label')"
        :rows="4"
        :placeholder="t('user.screens.editProfile.about.placeholder')"
        :maxlength="BIO_MAX_CHARS"
        :error="bioError"
        @focus="onFieldFocus"
      />

      <!-- Save -->
      <VButton variant="primary" block :loading="saving" @click="onSave">{{
        t('ui.save')
      }}</VButton>

      <!-- Delete account (opens modal D) -->
      <button type="button" class="edit-profile__delete" @click="showDeleteModal = true">
        {{ t('user.screens.editProfile.deleteCta') }}
      </button>
    </div>

    <!-- ===== Screen D: delete account modal (design «Delete account») ===== -->
    <VModal :open="showDeleteModal" @close="closeDeleteModal">
      <div class="edit-profile__del">
        <h2 class="edit-profile__del-title">
          {{ t('user.screens.editProfile.delete.confirmTitle') }}
        </h2>

        <div class="edit-profile__del-warning">
          <IconWarning :size="20" />
          <span>{{ t('user.screens.editProfile.delete.irreversible') }}</span>
        </div>

        <p class="edit-profile__del-intro">
          {{ t('user.screens.editProfile.delete.consequencesLead') }}
        </p>
        <ul class="edit-profile__del-list">
          <li>{{ t('user.screens.editProfile.delete.consequencePractices') }}</li>
          <li>{{ t('user.screens.editProfile.delete.consequenceHistory') }}</li>
          <li>{{ t('user.screens.editProfile.delete.consequenceStats') }}</li>
        </ul>

        <template v-if="hasBalance">
          <div class="edit-profile__del-balance">
            {{ t('user.screens.editProfile.balanceLine', { amount: formattedBalance }) }}
          </div>
          <!-- FE-112 (tz-whitelabel §4): the withdraw step leads to the
               payments option's finance screen; with the option off there is
               nothing to withdraw through -- the balance line and the
               forfeit consent below still tell the truth. -->
          <VButton v-if="paymentsEnabled" variant="primary" block @click="onWithdrawFirst">
            {{ t('user.screens.editProfile.withdrawFirst') }}
          </VButton>
          <VCheckbox
            v-model="delConsent"
            :label="t('user.screens.editProfile.spendRemainderConsent')"
            class="edit-profile__del-consent"
          />
        </template>

        <template v-if="showConfirmField">
          <div ref="confirmFieldEl">
            <p class="edit-profile__del-confirm-hint">
              {{ t('user.screens.editProfile.delete.typeConfirm') }}
            </p>
            <VInput
              v-model="delConfirmText"
              :placeholder="t('user.screens.editProfile.delete.confirmWord')"
            />
          </div>
        </template>

        <div class="edit-profile__del-actions">
          <VButton variant="secondary" @click="closeDeleteModal">{{ t('ui.cancel') }}</VButton>
          <VButton variant="danger" :disabled="!canDelete" @click="onConfirmDelete">{{
            t('user.screens.editProfile.delete.confirmButton')
          }}</VButton>
        </div>
      </div>
    </VModal>
  </div>
</template>

<script setup lang="ts">
import { t, getLocale } from '@/locales'
import { computed, reactive, ref, nextTick, watch } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import {
  VInput,
  VTextarea,
  VButton,
  VAvatar,
  VModal,
  VCheckbox,
  VChip,
  VBadge,
  VEmptyState,
  VRadioGroup,
  VLoader,
} from '@/components/ui'
import { IconWarning } from '@/components/icons'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import { setMasterProfile, useMasterProfile } from '@/composables/queries/master'
import { extractApiError } from '@/composables/useApiError'
import {
  submitMethodChangeRequest,
  updateMasterBio,
  updateMasterDisplayName,
  updateMasterGender,
  updateMasterLanguages,
  updateMasterTopics,
} from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { refetchMyDocuments } from '@/composables/queries/educationDocuments'
import { shownTopicsQuery, useTopics } from '@/composables/queries/topics'
import { screenQueryState } from '@/composables/queries/screenState'
import { useQuery, useQueryCache } from '@pinia/colada'
import { useAppSettings } from '@/composables/queries/appSettings'
import { formatMoney } from '@/utils/format'
import { INSTANCE, isOptionEnabled } from '@/platform/instance'
import { LANGUAGES, practiceLanguageName } from '@/utils/languages'
import MethodChangeDocument from '@/components/shared/MethodChangeDocument.vue'
import MethodTaxonomyPicker from '@/components/shared/MethodTaxonomyPicker.vue'
import BirthDateField from '@/components/shared/BirthDateField.vue'
import { flattenMethods, parseMethods } from '@/utils/methodTaxonomy'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import type { UserUpdate } from '@/api/types'

// FE-112 (tz-whitelabel §4): hides the withdraw-first step
// (i18n:user.screens.editProfile.withdrawFirst) on instances
// with the payments option off (FE-151) (see the template comment at the button).
const paymentsEnabled = isOptionEnabled('payments')

const router = useRouter()

// Scroll the surname / about fields above the soft keyboard once it settles (M6).
const { onFieldFocus } = useKeyboardFieldScroll()
const toast = useToast()
const authStore = useAuthStore()
const queryCache = useQueryCache()
const settings = useAppSettings()

const user = computed(() => authStore.user)
const isMaster = computed(() => authStore.role === 'master')
// The master profile: the delete modal's balance to forfeit, the methods and
// languages blocks with any pending request. Only a master has one
// (GET /masters/me answers 403 to anyone else).
const {
  profile: masterProfile,
  reload: reloadMasterProfile,
  loaded: masterLoaded,
  error: masterProfileError,
} = useMasterProfile(isMaster)
/** No profile held and the last request failed (stays true while a retry runs). */
const masterProfileUnread = computed(() => !masterLoaded.value && masterProfileError.value != null)

// -- Master methods: two-level direction→kind picker gated by admin approval
// (batch L). Selection is held as the flat "Direction — Kind" methods[] the
// shared MethodTaxonomyPicker emits; the change-request payload/schema is
// unchanged (still a flat string[] to submitMethodChangeRequest).
// The catalog strings carry no edge spaces, so the join adds them (FE-407).
// computed: the profile's language can load after the screen is created.
const methodChangeNote = computed(() =>
  [
    t('user.screens.editProfile.methods.adminNote'),
    t('user.screens.editProfile.methods.autoNote1'),
    t('user.screens.editProfile.methods.autoNote2'),
  ].join(' '),
)

// The master's current live methods (from the profile).
const currentMethods = computed((): string[] => masterProfile.value?.methods ?? [])

// Normalised current = the live methods run through the two-level picker's
// parse and back. This is the baseline the picker seeds to and that
// `methodsChanged` compares against — so opening the screen shows «no change»
// even when the stored set contains strings outside the catalog.
const normalizedCurrent = computed((): string[] =>
  flattenMethods(parseMethods(currentMethods.value)),
)

// The outstanding / recently-decided change-request (null when none).
const methodRequest = computed(() => masterProfile.value?.method_change_request ?? null)
const methodRequestPending = computed((): boolean => methodRequest.value?.status === 'pending')
const pendingProposedMethods = computed((): string[] => methodRequest.value?.proposed_methods ?? [])
const methodRejectReason = computed((): string =>
  methodRequest.value?.status === 'rejected' ? (methodRequest.value.reject_reason ?? '') : '',
)

// Local editable selection, seeded from the current methods and re-synced
// whenever the profile (re)loads.
const selectedMethods = ref<string[]>([])
// Keyed on the contents: the catalog arriving re-runs the parse, and an equal
// result must not throw away what the master has picked since.
watch(
  () => JSON.stringify(normalizedCurrent.value),
  () => {
    selectedMethods.value = [...normalizedCurrent.value]
  },
  { immediate: true },
)

// Order-insensitive: the proposed set must be non-empty and differ from the
// normalised baseline (both in the two-level vocabulary).
const methodsChanged = computed((): boolean => {
  const sel = selectedMethods.value
  if (sel.length === 0) return false
  const cur = normalizedCurrent.value
  if (sel.length !== cur.length) return true
  const curSet = new Set(cur)
  return sel.some((m) => !curSet.has(m))
})

/** The API's limit of the comment (BE-258). */
const METHOD_COMMENT_MAX = 1000
const methodComment = ref('')
// The document that goes with the request (FE-518), and the consent to process it.
const methodDocument = ref<string | null>(null)
const documentConsent = ref(false)
const documentBusy = ref(false)
/** A send was stopped for want of the consent. */
const consentMissed = ref(false)
const documentConsentError = computed((): string =>
  consentMissed.value && !documentConsent.value
    ? t('user.screens.editProfile.methods.document.consentRequired')
    : '',
)
const submittingMethods = ref(false)
async function onSubmitMethods(): Promise<void> {
  if (submittingMethods.value || documentBusy.value || !methodsChanged.value) return
  const documentId = methodDocument.value
  consentMissed.value = documentId !== null && !documentConsent.value
  if (consentMissed.value) return
  submittingMethods.value = true
  try {
    await submitMethodChangeRequest([...selectedMethods.value], methodComment.value, documentId)
    // The comment and the document went with this request: the next one starts empty.
    methodComment.value = ''
    methodDocument.value = null
    documentConsent.value = false
    if (documentId !== null) refetchMyDocuments(queryCache)
    // Refetch so the pending badge appears (method_change_request now set).
    await reloadMasterProfile()
    toast.info(t('user.screens.editProfile.toast.methodsSent'))
  } catch (error) {
    if (error instanceof ApiResponseError && error.code === 'document_not_found') {
      // An admin deleted it meanwhile: the list read again has none.
      methodDocument.value = null
      refetchMyDocuments(queryCache)
      toast.error(t('education.viewer.gone'))
    } else {
      toast.error(extractApiError(error, t('user.screens.editProfile.toast.methodsFailed')))
    }
  } finally {
    submittingMethods.value = false
  }
}

// -- Master gender (BE-393): freely editable, no moderation -----------------
const genderAsked = computed(() => settings.value.master_gender_enabled)
const genderOptions = computed(() => [
  { value: 'female', label: t('user.screens.editProfile.gender.female') },
  { value: 'male', label: t('user.screens.editProfile.gender.male') },
])
// '' while the profile holds none (a master from before the setting).
const selectedGender = ref<'' | 'female' | 'male'>('')
watch(
  () => masterProfile.value?.gender ?? '',
  (next) => {
    selectedGender.value = next
  },
  { immediate: true },
)
function onGender(value: string): void {
  if (value === 'female' || value === 'male') selectedGender.value = value
}
const genderChanged = computed(
  (): boolean =>
    selectedGender.value !== '' && selectedGender.value !== (masterProfile.value?.gender ?? ''),
)

const savingGender = ref(false)
async function onSaveGender(): Promise<void> {
  const next = selectedGender.value
  if (savingGender.value || !next || !genderChanged.value) return
  savingGender.value = true
  try {
    await updateMasterGender(next)
    await reloadMasterProfile()
    toast.info(t('user.screens.editProfile.toast.genderSaved'))
  } catch (error) {
    toast.error(extractApiError(error, t('user.screens.editProfile.toast.genderFailed')))
  } finally {
    savingGender.value = false
  }
}

// -- Master languages (E16): freely editable, no moderation -----------------
const currentLanguages = computed((): string[] => masterProfile.value?.languages ?? [])
const selectedLanguages = ref<string[]>([])
watch(
  currentLanguages,
  (next) => {
    selectedLanguages.value = [...next]
  },
  { immediate: true },
)

function toggleLanguage(l: string): void {
  const idx = selectedLanguages.value.indexOf(l)
  if (idx === -1) selectedLanguages.value.push(l)
  else selectedLanguages.value.splice(idx, 1)
}

// Differs from live (clearing to empty is allowed, unlike methods).
const languagesChanged = computed((): boolean => {
  const sel = selectedLanguages.value
  const cur = currentLanguages.value
  if (sel.length !== cur.length) return true
  const curSet = new Set(cur)
  return sel.some((l) => !curSet.has(l))
})

const savingLanguages = ref(false)
async function onSaveLanguages(): Promise<void> {
  if (savingLanguages.value || !languagesChanged.value) return
  savingLanguages.value = true
  try {
    await updateMasterLanguages([...selectedLanguages.value])
    await reloadMasterProfile()
    toast.info(t('user.screens.editProfile.toast.languagesSaved'))
  } catch (error) {
    toast.error(extractApiError(error, t('user.screens.editProfile.toast.languagesFailed')))
  } finally {
    savingLanguages.value = false
  }
}

// -- Master topics (BE-314): freely editable, no moderation ------------------
const {
  asked: topicsAsked,
  shown: topicsShown,
  list: topicList,
  loading: topicsLoading,
  failed: topicsFailed,
  reload: reloadTopics,
} = useTopics({ when: () => isMaster.value })

// An admin writes a master's topics too (FE-382), and the profile is one read a
// session (queries/master.ts): a copy held from before is read again, or a save
// would take off a topic the master never saw chosen.
let topicsRereadDue = masterLoaded.value
watch(
  topicsAsked,
  (asked) => {
    if (!asked || !topicsRereadDue) return
    topicsRereadDue = false
    void reloadMasterProfile()
  },
  { immediate: true },
)

const currentTopics = computed((): string[] => masterProfile.value?.topic_ids ?? [])
const selectedTopics = ref<string[]>([])
// Keyed on the contents: a profile read again with the same topics keeps what
// the master has picked since.
watch(
  () => JSON.stringify(currentTopics.value),
  () => {
    selectedTopics.value = [...currentTopics.value]
  },
  { immediate: true },
)

function toggleTopic(id: string): void {
  const idx = selectedTopics.value.indexOf(id)
  if (idx === -1) selectedTopics.value.push(id)
  else selectedTopics.value.splice(idx, 1)
}

/** What a save sends: the picked topics the list offers, in the admin's order. */
const pickedTopics = computed((): string[] =>
  topicList.value
    .filter((topic) => selectedTopics.value.includes(topic.id))
    .map((topic) => topic.id),
)
const topicsChanged = computed((): boolean => {
  const picked = pickedTopics.value
  if (picked.length === 0) return false
  const current = new Set(currentTopics.value)
  return picked.length !== current.size || picked.some((id) => !current.has(id))
})

const savingTopics = ref(false)
async function onSaveTopics(): Promise<void> {
  if (savingTopics.value || !topicsChanged.value) return
  savingTopics.value = true
  try {
    await updateMasterTopics(pickedTopics.value)
    await reloadMasterProfile()
    toast.info(t('user.screens.editProfile.toast.topicsSaved'))
  } catch (error) {
    if (error instanceof ApiResponseError && error.code === 'topic_unavailable') {
      // A topic was hidden meanwhile: the list read again drops its chip.
      await reloadTopics()
      toast.error(t('user.screens.editProfile.toast.topicsOutdated'))
    } else {
      toast.error(extractApiError(error, t('user.screens.editProfile.toast.topicsFailed')))
    }
  } finally {
    savingTopics.value = false
  }
}

// -- The client's request (FE-483, BE-390): saved with the form ---------------
/** The own words' bound -- the backend's, counted after the trim (BE-390). */
const REQUEST_TEXT_MAX = 1000

// The shown topics: the query itself, not useTopics() -- that one follows the
// masters' setting (master_topics_enabled), and the request does not depend on it.
const requestTopicsQuery = useQuery(() => ({ ...shownTopicsQuery, enabled: !isMaster.value }))
const { loading: requestTopicsLoading, failed: requestTopicsFailed } =
  screenQueryState(requestTopicsQuery)
const requestTopicList = computed(() => requestTopicsQuery.data.value ?? [])
const reloadRequestTopics = (): Promise<unknown> => requestTopicsQuery.refetch()

const storedRequestTopics = computed((): string[] => user.value?.request_topic_ids ?? [])
const storedRequestText = computed((): string => user.value?.request_text ?? '')

// What the form holds, seeded from the profile and seeded again when the stored
// request changes (keyed on the contents: a profile read again with the same
// request keeps what the client has picked and typed since).
const request = reactive({ topics: [] as string[], customOn: false, text: '' })
watch(
  () => JSON.stringify([storedRequestTopics.value, storedRequestText.value]),
  () => {
    request.topics = [...storedRequestTopics.value]
    request.customOn = storedRequestText.value !== ''
    request.text = storedRequestText.value
  },
  { immediate: true },
)

function toggleRequestTopic(id: string): void {
  request.topics = request.topics.includes(id)
    ? request.topics.filter((picked) => picked !== id)
    : [...request.topics, id]
}

/**
 * The request's part of the PATCH: only what changed. The topics are compared on
 * the shown list alone: a hidden one is not drawn and stays the server's to keep,
 * and with no list read yet both sides are empty, so nothing is sent for them.
 */
function requestChanges(): Pick<UserUpdate, 'request_topic_ids' | 'request_text'> {
  const changes: Pick<UserUpdate, 'request_topic_ids' | 'request_text'> = {}
  const shown = requestTopicList.value
  const picked = shown.filter((topic) => request.topics.includes(topic.id)).map((t) => t.id)
  const stored = new Set(storedRequestTopics.value)
  const storedShown = shown.filter((topic) => stored.has(topic.id))
  if (picked.length !== storedShown.length || picked.some((id) => !stored.has(id))) {
    changes.request_topic_ids = picked
  }
  const nextText = request.customOn ? request.text.trim() : ''
  if (nextText !== storedRequestText.value) changes.request_text = nextText
  return changes
}

const displayName = computed(() => {
  if (isMaster.value) return storedMasterName.value
  const u = user.value
  if (!u) return ''
  const parts = [u.first_name, u.last_name].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : t('user.screens.editProfile.fallback.user')
})

/** The master's name as stored; '' while the master profile is not read. */
const storedMasterName = computed(() => masterProfile.value?.display_name ?? '')

/** The About text as stored: a master's in the master profile (BE-391), a client's on the person. */
const storedBio = computed(
  () => (isMaster.value ? masterProfile.value?.bio : user.value?.bio) ?? '',
)

// Editable form, initialised from the current profile. Phone + bio restored to
// match the «2 Edit Profile» design (the 2026-06-04 trim was unintended).
const form = reactive({
  masterName: storedMasterName.value,
  firstName: user.value?.first_name ?? '',
  lastName: user.value?.last_name ?? '',
  birthDate: user.value?.birth_date ?? '',
  bio: storedBio.value,
})

// The master profile may answer, or answer anew, after the screen is built:
// an untouched field follows it, typed text stays.
watch(storedBio, (next, prev) => {
  if (form.bio === prev) form.bio = next
})
watch(storedMasterName, (next, prev) => {
  if (form.masterName === prev) form.masterName = next
})

// -- Validation (mirrors backend soft rules) --------------------------------
/** A person's name, client's or master's (core/text.py PersonName). */
const NAME_MAX_CHARS = 100
/** The bio field: UserUpdate.bio and the master's BioText. */
const BIO_MAX_CHARS = 2000

// A stored text longer than the field takes (written before the limit) opens
// whole -- maxlength does not cut a preset value -- and says so below.
const bioError = computed((): string => {
  if (form.bio.length > BIO_MAX_CHARS) return t('user.screens.editProfile.bioMax')
  // The front's own rule, as on the application: the server would take an
  // empty one. A master with no text stored is not held up by it.
  if (isMaster.value && !form.bio.trim() && storedBio.value.trim()) {
    return t('user.screens.editProfile.bioRequired')
  }
  return ''
})

/** The server's refusal of the master's name; gone with the next keystroke. */
const nameRefusal = ref('')
watch(
  () => form.masterName,
  () => {
    nameRefusal.value = ''
  },
)
const nameMissing = computed(() => storedMasterName.value !== '' && !form.masterName.trim())
const nameError = computed((): string =>
  nameMissing.value ? t('masterCard.masterName.required') : nameRefusal.value,
)

// An account keeps a first name (BE-127): an emptied or blank one is said at
// the field, not left out of the save unnoticed. An account that has none yet
// is not held up by it.
const firstNameError = computed((): string =>
  !isMaster.value && user.value?.first_name && !form.firstName.trim()
    ? t('user.screens.editProfile.firstNameRequired')
    : '',
)

const hasErrors = computed(
  () => !!bioError.value || !!firstNameError.value || (isMaster.value && nameMissing.value),
)

// -- Actions ----------------------------------------------------------------
function onChangePhoto(): void {
  toast.info(t('user.screens.editProfile.optionUnavailable'))
}

const saving = ref(false)

async function onSave(): Promise<void> {
  if (saving.value) return
  if (hasErrors.value) {
    toast.error(t('user.screens.editProfile.validationSummary'))
    return
  }

  // Build a partial update with only the changed fields. phone/bio/birth_date:
  // send "" to clear (backend variant b). first_name: only a non-empty value
  // (the backend refuses an empty name); last_name: null clears it. Neither is
  // a master's: his name goes to the master profile below.
  const body: UserUpdate = {}
  if (!isMaster.value) {
    const nextName = form.firstName.trim()
    if (nextName && nextName !== (user.value?.first_name ?? '')) {
      body.first_name = nextName
    }
    const nextLast = form.lastName.trim()
    if (nextLast !== (user.value?.last_name ?? '')) {
      body.last_name = nextLast || null
    }
  }
  const nextMasterName = form.masterName.trim()
  const masterName =
    isMaster.value && nextMasterName !== storedMasterName.value ? nextMasterName : null
  if (form.birthDate !== (user.value?.birth_date ?? '')) {
    body.birth_date = form.birthDate
  }
  // The master profile's text is cut at both edges by the server, so the
  // comparison cuts both sides: an untouched field is never sent.
  const nextBio = isMaster.value ? form.bio.trim() : form.bio.trimEnd()
  const bioChanged = nextBio !== (isMaster.value ? storedBio.value.trim() : storedBio.value)
  if (bioChanged && !isMaster.value) {
    body.bio = nextBio
  }
  const masterBio = bioChanged && isMaster.value ? nextBio : null
  if (!isMaster.value) Object.assign(body, requestChanges())

  const personChanged = Object.keys(body).length > 0
  if (!personChanged && masterName === null && masterBio === null) {
    toast.info(t('user.screens.editProfile.toast.noChanges'))
    return
  }

  saving.value = true
  let savingName = false
  let savingAbout = false
  try {
    if (personChanged) await authStore.updateProfile(body)
    if (masterName !== null) {
      savingName = true
      const saved = await updateMasterDisplayName(masterName)
      setMasterProfile(queryCache, () => saved)
      savingName = false
    }
    if (masterBio !== null) {
      savingAbout = true
      const saved = await updateMasterBio(masterBio)
      setMasterProfile(queryCache, () => saved)
    }
    toast.info(t('user.screens.editProfile.toast.saved'))
    router.back()
  } catch (error) {
    // A topic hidden since the list was read: nothing was saved (the server
    // refuses the whole PATCH). The list read again drops its checkbox.
    if (error instanceof ApiResponseError && error.code === 'topic_unavailable') {
      void reloadRequestTopics()
      toast.error(t('user.screens.editProfile.toast.topicsOutdated'))
      return
    }
    // What was typed is refused (a name past 100): said under the field.
    if (savingName && error instanceof ApiResponseError && error.status === 422) {
      nameRefusal.value = extractApiError(error, t('user.screens.editProfile.validationSummary'))
      return
    }
    // The person's fields may already be saved, so the About text is named.
    // Not through the fallback: a mapped server phrase would replace it.
    toast.error(
      savingAbout
        ? t('user.screens.editProfile.toast.bioFailed', {
            // Never an empty reason: the trace code is appended to it.
            reason: extractApiError(error, t('common.tryAgain')),
          })
        : extractApiError(error, t('user.screens.editProfile.toast.saveFailed')),
    )
  } finally {
    saving.value = false
  }
}

// -- Delete account (design «Delete account») -------------------------------
// Full design built now; the real "delete forever + forfeit balance" backend
// isn't wired (the MVP deleteMe only resets onboarding), so the delete-forever
// button (i18n:user.screens.editProfile.delete.confirmButton)
// is a stub-toast per the operator rule. -> Zod: real account-deletion + balance
// forfeiture endpoint; a user-side balance source for this modal.
const showDeleteModal = ref(false)
const delConsent = ref(false)
const delConfirmText = ref('')

// Balance to forfeit -- master earnings (0 / section hidden for plain users).
const balanceCents = computed(() => masterProfile.value?.available_cents ?? 0)
const hasBalance = computed(() => balanceCents.value > 0)
const formattedBalance = computed(() =>
  formatMoney(balanceCents.value, INSTANCE.currency, getLocale(), true),
)

// The delete-forever button (i18n:user.screens.editProfile.delete.confirmButton)
// unlocks once any balance is consented to and the user
// typed the confirmation word.
// Confirmation word accepted in any case — typed lower-case or upper-case both unlock (C7).
// tz-i18n §3.1 item 2: the word is the delete.confirmWord key (locale-owned);
// which word a non-ru locale asks the user to type stays an owner ruling --
// switching the key's text switches both the prompt and the comparison.
const canDelete = computed(
  () =>
    (!hasBalance.value || delConsent.value) &&
    delConfirmText.value.trim().toUpperCase() === t('user.screens.editProfile.delete.confirmWord'),
)

// The confirmation-word field sits below the balance / withdraw / consent block, so
// with a balance it only appears after consent and lands below the fold — the user
// had to hunt for it (operator PE-4). Scroll it into the modal's `.v-modal__scroll`
// region as soon as it renders: on modal open (the no-balance path shows it at once)
// and when consent reveals it (the balance path).
const confirmFieldEl = ref<HTMLElement | null>(null)
const showConfirmField = computed(() => !hasBalance.value || delConsent.value)
function revealConfirmField(): void {
  void nextTick(() => confirmFieldEl.value?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
}
watch(showDeleteModal, (open) => {
  if (open && showConfirmField.value) revealConfirmField()
})
watch(showConfirmField, (show) => {
  if (show && showDeleteModal.value) revealConfirmField()
})

function closeDeleteModal(): void {
  showDeleteModal.value = false
  delConsent.value = false
  delConfirmText.value = ''
}

function onWithdrawFirst(): void {
  closeDeleteModal()
  void router.push({ name: 'master-finance' })
}

function onConfirmDelete(): void {
  // Stub per the operator rule -- real deletion isn't implemented (see note).
  toast.info(t('user.screens.editProfile.toast.deleteUnavailable'))
}
</script>

<style scoped>
.edit-profile {
  display: flex;
  flex-direction: column;
  margin: calc(-1 * var(--space-4));
}

.edit-profile__content {
  padding: 0 var(--space-4) var(--space-8);
}

/* White plate around the photo (operator SVG mockup 2026-06-18). */
.edit-profile__avatar-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-2) 0 var(--space-5);
  padding: var(--space-5) 0;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
}

.edit-profile__change-photo {
  background: transparent;
  border: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-primary);
  cursor: pointer;
}

/* Locked onboarding methods (read-only chips + support note). */
.edit-profile__methods {
  margin-bottom: var(--space-4);
}

.edit-profile__methods-label {
  display: block;
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  margin-bottom: var(--space-2);
}

.edit-profile__methods-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* A topic's name is the admin's own, up to 100 characters: it wraps. */
.edit-profile__topics :deep(.v-chip) {
  white-space: normal;
}

/* The request: the onboarding step's list (DSGN-74), one pick per line. */
.edit-profile__request-hint {
  margin: 0 0 var(--space-3);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.4;
}

.edit-profile__request-list {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-4);
}

.edit-profile__request-text {
  align-self: stretch;
  padding-left: var(--space-8);
}

.edit-profile__methods-comment {
  margin-top: var(--space-3);
}

.edit-profile__methods-note {
  margin: var(--space-2) 0 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.4;
}

.edit-profile__methods-status {
  margin-top: var(--space-3);
}

.edit-profile__methods-reject {
  margin: var(--space-2) 0 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-error);
  line-height: 1.4;
}

/* Submit button sits under the note with a little breathing room. */
.edit-profile__methods :deep(.v-btn) {
  margin-top: var(--space-3);
}

.edit-profile__delete {
  display: block;
  width: 100%;
  margin-top: var(--space-5);
  padding: var(--space-3);
  background: transparent;
  border: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-error);
  cursor: pointer;
}

/* -- Delete account modal (design «Delete account») -- */
.edit-profile__del-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  text-align: center;
  margin: 0 0 var(--space-4);
}

.edit-profile__del-warning {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-error-bg);
  color: var(--velo-danger-text);
  font-size: var(--velo-fs-16);
  margin-bottom: var(--space-4);
}

.edit-profile__del-intro {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0 0 var(--space-2);
}

.edit-profile__del-list {
  margin: 0 0 var(--space-4);
  padding-left: var(--space-5);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.7;
}

.edit-profile__del-balance {
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--velo-warning-bg);
  color: var(--velo-warning-text-light);
  font-size: var(--velo-fs-18);
  text-align: center;
  margin-bottom: var(--space-3);
}

.edit-profile__del-consent {
  margin: var(--space-4) 0;
}

.edit-profile__del-confirm-hint {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: var(--space-4) 0 var(--space-2);
}

.edit-profile__del-actions {
  display: flex;
  gap: var(--space-3);
  margin-top: var(--space-5);
}

.edit-profile__del-actions > * {
  flex: 1;
}
</style>
