<!--
  VELO Frontend -- LegalConsentBlock (FE-195)

  The legal documents of one set with their consent: the rows that open a
  document (LegalDocumentViewer) and one checkbox for all of them. The sign-up
  (LegalSignUpStep) and the master's application (FE-196) put it in their forms.

  v-model: the documents accepted, in the versions on screen -- the `documents`
  of POST /users/me/legal-consents as they are -- or null while they are not
  accepted. Only a press of the checkbox gives it. The block sends nothing: a
  consent is for good, and the form sends it on its own button.

  - Reading is not accepting: the viewer never ticks the checkbox.
  - The set changes under a tick (a rollout brings a version while the form is
    open): the tick is dropped and the notice says why. The same notice stands
    for a person who accepted an older version before.
  - No documents, or an index that cannot be read: a notice with a retry, and
    the model is null. So it is while the list is not on screen: a tick from
    before counts again once the list is back in the same versions. An instance whose package is not mounted answers with
    an empty list too, so an empty list is never a leave to go on
    (platform/legal.ts).
  - Before a sign-in there is nobody to ask about (`signedOut`).

  Design: Figma 5120:11021, DSGN-30.

  Usage:
    <LegalConsentBlock v-model="accepted" set="user" :disabled="saving" />
-->

<template>
  <div class="legal-consent" data-testid="legal-consent">
    <div v-if="stage === 'loading'" class="legal-consent__card" aria-busy="true">
      <div v-for="width in SKELETON" :key="width" class="legal-consent__row">
        <VSkeleton class="legal-consent__bone" width="36px" height="36px" />
        <span class="legal-consent__bones">
          <VSkeleton class="legal-consent__bone" :width="width" height="16px" />
          <VSkeleton class="legal-consent__bone" width="88px" height="12px" />
        </span>
      </div>
    </div>

    <div
      v-else-if="stage !== 'shown'"
      class="legal-consent__card legal-consent__notice"
      role="alert"
      data-testid="screen-error"
    >
      <span class="legal-consent__sign">
        <component :is="stage === 'empty' ? IconList : IconRefresh" :size="24" />
      </span>
      <p class="legal-consent__notice-title">
        {{ stage === 'empty' ? t('legal.consent.empty') : t('legal.consent.failed') }}
      </p>
      <p class="legal-consent__notice-hint">
        {{ stage === 'empty' ? t('legal.viewer.unavailableHint') : t('legal.viewer.failedHint') }}
      </p>
      <VButton size="sm" class="legal-consent__retry" @click="retry">
        {{ t('common.retry') }}
      </VButton>
    </div>

    <template v-else>
      <p v-if="renewed" class="legal-consent__renewed" role="status">
        {{ t('legal.consent.updated') }}
      </p>

      <div class="legal-consent__card">
        <button
          v-for="doc in documents"
          :key="doc.id"
          type="button"
          class="legal-consent__row legal-consent__row--open"
          @click="reading = doc.id"
        >
          <span class="legal-consent__file"><IconList :size="24" /></span>
          <span class="legal-consent__text">
            <span class="legal-consent__title">{{ doc.title[getLocale()] }}</span>
            <span class="legal-consent__version">
              {{
                isRenewed(doc)
                  ? t('legal.consent.newVersion', { version: doc.version })
                  : t('legal.consent.version', { version: doc.version })
              }}
            </span>
          </span>
          <IconChevronRight class="legal-consent__open" :size="24" />
        </button>
      </div>

      <div class="legal-consent__card legal-consent__accept">
        <VCheckbox
          :model-value="accepted !== null"
          :label="t('legal.consent.accept')"
          :disabled="disabled"
          @update:model-value="onTick"
        />
      </div>
    </template>

    <LegalDocumentViewer v-model="reading" :updated="readingRenewed" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { AcceptedDocument } from '@/api/legal'
import { IconChevronRight, IconList, IconRefresh } from '@/components/icons'
import LegalDocumentViewer from '@/components/shared/LegalDocumentViewer.vue'
import { VButton, VCheckbox, VSkeleton } from '@/components/ui'
import { isAccepted, useLegalConsents, useLegalDocuments } from '@/composables/queries/legal'
import { getLocale, t } from '@/locales'
import type { LegalDocument, LegalSet } from '@/platform/legal'

const {
  set,
  disabled = false,
  signedOut = false,
} = defineProps<{
  /** Whose documents: `user` at the sign-up, `master` in the application. */
  set: LegalSet
  /** The form is saving: the consent stands as it was given. */
  disabled?: boolean
  /** There is no account yet: no earlier consents to compare with. */
  signedOut?: boolean
}>()

const accepted = defineModel<AcceptedDocument[] | null>({ required: true })

/** Two rows of a list: the widths of their titles. */
const SKELETON = ['176px', '208px']

const index = useLegalDocuments()
const { consents, waiting } = useLegalConsents(() => !signedOut)
const documents = computed(() => index.documents.value?.filter((doc) => doc.set === set))

const retrying = ref(false)
const stage = computed<'loading' | 'shown' | 'empty' | 'failed'>(() => {
  if (documents.value?.length) return waiting.value ? 'loading' : 'shown'
  if (retrying.value) return 'loading'
  if (documents.value) return 'empty'
  return index.failed.value ? 'failed' : 'loading'
})

async function retry(): Promise<void> {
  retrying.value = true
  try {
    await index.reload()
  } finally {
    retrying.value = false
  }
}

const reading = ref<string | null>(null)

/** What the person ticked, kept while the model cannot stand by it. */
const ticked = shallowRef(accepted.value)

function onTick(on: boolean): void {
  ticked.value =
    on && documents.value
      ? documents.value.map(({ id, version }) => ({ document: id, version }))
      : null
  accepted.value = ticked.value
}

/** The set on screen is no longer the one the tick was given for. */
const outdated = computed(() => {
  const given = ticked.value
  if (!given || !documents.value) return false
  return (
    given.length !== documents.value.length ||
    !documents.value.every((doc) => isAccepted(given, doc))
  )
})
watch(
  () => stage.value === 'shown' && !outdated.value,
  (stands) => {
    accepted.value = stands ? ticked.value : null
  },
  // sync: the form's button must not see the old tick beside the new versions.
  { immediate: true, flush: 'sync' },
)

/** The person agreed to another version of this document, not to this one. */
function isRenewed(doc: LegalDocument): boolean {
  if (accepted.value) return false
  const before = [...(consents.value ?? []), ...(ticked.value ?? [])]
  return before.some((seen) => seen.document === doc.id) && !isAccepted(before, doc)
}
const renewed = computed(() => outdated.value || (documents.value?.some(isRenewed) ?? false))
const readingRenewed = computed(
  () => documents.value?.some((doc) => doc.id === reading.value && isRenewed(doc)) ?? false,
)

defineExpose({
  /** The documents are on screen and no notice stands over them: a form whose
   *  button words the missing consent itself (FE-196) opens the button then. */
  askable: computed(() => stage.value === 'shown' && !renewed.value),
})
</script>

<style scoped>
.legal-consent {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-10);
  width: 100%;
  color: var(--velo-text-primary);
  text-align: left;
}

.legal-consent__card {
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-card-solid);
}

/* The warning tint is translucent: on the card's colour, so the text keeps its
   contrast over the app's photo. */
.legal-consent__renewed {
  margin: 0;
  padding: var(--velo-inset-12) var(--space-3);
  border: 1px solid var(--velo-warning-border);
  border-radius: var(--radius-md);
  background: linear-gradient(var(--velo-warning-bg), var(--velo-warning-bg))
    var(--velo-bg-card-solid);
  color: var(--velo-warning-text);
  font-size: var(--velo-fs-14);
  line-height: 1.2;
  white-space: pre-line;
}

.legal-consent__row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--velo-gap-10);
  box-sizing: border-box;
  width: 100%;
  min-height: 84px;
  padding: var(--velo-inset-12) var(--space-3);
}

.legal-consent__row + .legal-consent__row::before {
  content: '';
  position: absolute;
  top: 0;
  right: var(--space-3);
  left: var(--space-3);
  height: 1px;
  background: var(--velo-divider);
}

.legal-consent__row--open {
  border: 0;
  border-radius: var(--velo-radius-12);
  background: none;
  color: inherit;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
}

.legal-consent__row--open:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: -2px;
}

.legal-consent__file {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  border-radius: var(--velo-radius-10);
  background: var(--velo-blue-100);
}

.legal-consent__text,
.legal-consent__bones {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--velo-gap-2);
  min-width: 0;
}

.legal-consent__bones {
  gap: var(--space-2);
}

.legal-consent__bone.legal-consent__bone {
  border-radius: var(--velo-radius-4);
}

.legal-consent__title {
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-heading);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.legal-consent__version {
  font-size: var(--velo-fs-14);
  line-height: 1.2;
}

.legal-consent__open {
  flex-shrink: 0;
}

.legal-consent__accept {
  display: flex;
  align-items: center;
  min-height: var(--space-10);
  padding: 0 var(--space-3);
}

.legal-consent__notice {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  box-sizing: border-box;
  min-height: 208px;
  padding: var(--space-3);
  text-align: center;
}

.legal-consent__sign {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  border-radius: var(--radius-full);
  background: var(--velo-blue-100);
}

.legal-consent__notice-title {
  margin: 0;
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-heading);
  line-height: 1.2;
}

.legal-consent__notice-hint {
  margin: 0;
  font-size: var(--velo-fs-14);
  line-height: 1.5;
}

.legal-consent__retry {
  min-width: 168px;
}
</style>
