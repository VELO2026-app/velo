<!--
  VELO Frontend -- MethodChangeDocument (FE-518, BE-258)

  The education document a master sends with a request to change methods:
  optional, one. Closed until asked for, so the profile form reads no documents
  on its own. Open, it offers what the server holds of the master's (drafts and
  documents sent before; after a refusal the same certificate goes again) and
  the form of a new one, which is picked as soon as it is uploaded. A draft can
  be deleted here; a document sent before cannot, an admin changes it.

  The consent to process the documents is the application's, and so is its
  rule: asked for with a document, and the caller sends none without it.

  v-model -- the id of the picked document, null for none;
  v-model:consent -- the consent is given;
  v-model:busy -- an upload or a deletion is on its way: nothing is to be sent;
  disabled -- the request itself is on its way: nothing here is to be changed.

  The words are the brand package's (texts/ui); the core has none.
-->

<template>
  <VButton
    v-if="!opened"
    variant="outline"
    block
    :disabled="disabled"
    data-testid="method-document-add"
    @click="open"
  >
    {{ t('user.screens.editProfile.methods.document.add') }}
  </VButton>

  <section v-else class="method-doc" aria-labelledby="method-document-title">
    <h3 id="method-document-title" ref="titleEl" class="method-doc__title" tabindex="-1">
      {{ t('user.screens.editProfile.methods.document.title') }}
    </h3>
    <p class="method-doc__hint">{{ t('user.screens.editProfile.methods.document.hint') }}</p>

    <VLoader v-if="loading" size="sm" />
    <LoadErrorState v-if="failed || refreshFailed" @retry="retry" />

    <VRadioGroup
      v-if="documents?.length"
      class="method-doc__list"
      :model-value="picked ?? NONE"
      :options="options"
      :disabled="locked"
      aria-labelledby="method-document-title"
      @update:model-value="picked = $event === NONE ? null : $event"
    />
    <VButton
      v-if="pickedDraft"
      size="sm"
      variant="ghost"
      :disabled="locked"
      data-testid="method-document-remove"
      @click="onRemove(pickedDraft.id)"
    >
      {{ t('user.screens.editProfile.methods.document.remove') }}
    </VButton>

    <EducationDocumentForm
      v-model:problem="problem"
      :busy="locked"
      :send="send"
      :upload-label="t('user.screens.editProfile.methods.document.upload')"
      @update:busy="busy = $event"
    />
    <VFieldError :message="problem" size="lg" />

    <template v-if="picked">
      <VCard class="method-doc__consent" padding="none">
        <VCheckbox v-model="consent" :disabled="locked">
          {{ t('masterScreens.masterApply.step3.docsConsent') }}
        </VCheckbox>
      </VCard>
      <VFieldError :message="error" size="lg" />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { ApiResponseError } from '@/api/client'
import { deleteMyDocument, uploadMyDocument } from '@/api/masters'
import type { DocumentCaption } from '@/api/masters'
import EducationDocumentForm from '@/components/shared/EducationDocumentForm.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { VButton, VCard, VCheckbox, VFieldError, VLoader, VRadioGroup } from '@/components/ui'
import {
  patchMyDocuments,
  refetchMyDocuments,
  useMyDocuments,
} from '@/composables/queries/educationDocuments'
import { t } from '@/locales'
import { documentRefusal } from '@/utils/educationDocuments'

/** The radio value of "no document"; an id is never empty. */
const NONE = ''

const { disabled } = defineProps<{
  /** The caller's own message about the consent. */
  error: string
  /** The request is being sent. */
  disabled: boolean
}>()

const picked = defineModel<string | null>({ required: true })
const consent = defineModel<boolean>('consent', { required: true })
const busy = defineModel<boolean>('busy', { required: true })

const locked = computed(() => busy.value || disabled)

// The profile read again can close the block over an upload, and the closed
// form cannot say it is not busy any more: the caller's button would stay off.
onBeforeUnmount(() => {
  busy.value = false
})

const queryCache = useQueryCache()
const opened = ref(false)
const { documents, loading, failed, refreshFailed, retry } = useMyDocuments(opened)

const problem = ref('')
const titleEl = ref<HTMLElement | null>(null)

const options = computed(() => [
  { value: NONE, label: t('user.screens.editProfile.methods.document.none') },
  ...(documents.value ?? []).map((doc) => ({
    value: doc.id,
    label: `${doc.title}, ${doc.institution}, ${doc.year}`,
  })),
])

const pickedDraft = computed(() =>
  documents.value?.find((doc) => doc.id === picked.value && doc.status === 'draft'),
)

// The button that had the focus is gone: the focus goes to what it opened.
async function open(): Promise<void> {
  opened.value = true
  await nextTick()
  titleEl.value?.focus()
}

// An admin deleted the picked document meanwhile: the list read again has none.
watch(documents, (list) => {
  if (picked.value && list && !list.some((doc) => doc.id === picked.value)) picked.value = null
})

async function send(file: File, caption: DocumentCaption): Promise<void> {
  const added = await uploadMyDocument(file, caption)
  patchMyDocuments(queryCache, (held) => [...held, added])
  picked.value = added.id
}

// `busy` is the caller's and comes back with the next render: a second tap
// before it is stopped by the component's own flag.
let removing = false
async function onRemove(id: string): Promise<void> {
  if (removing || locked.value) return
  removing = true
  busy.value = true
  problem.value = ''
  try {
    await deleteMyDocument(id)
    patchMyDocuments(queryCache, (held) => held.filter((doc) => doc.id !== id))
    picked.value = null
  } catch (e) {
    // Deleted (404) or sent (409) from another device: the held list is out of
    // date, and the same tap would be refused again.
    const status = e instanceof ApiResponseError ? e.status : 0
    if (status === 404 || status === 409) refetchMyDocuments(queryCache)
    problem.value = status === 404 ? t('education.viewer.gone') : documentRefusal(e)
  } finally {
    removing = false
    busy.value = false
  }
}
</script>

<style scoped>
.method-doc {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-3);
}

.method-doc__title {
  margin: 0;
  font-size: var(--velo-fs-16);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.method-doc__title:focus {
  outline: none;
}

.method-doc__hint {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.4;
}

/* A diploma's name is long, and it is what the master looks for: it wraps, and
   the gap tells one wrapped name from the next. */
.method-doc__list {
  gap: var(--space-2);
}

.method-doc__list :deep(.v-radio__label) {
  min-width: 0;
  overflow-wrap: anywhere;
}

.method-doc__consent {
  padding: var(--space-3);
}
</style>
