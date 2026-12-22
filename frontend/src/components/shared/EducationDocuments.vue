<!--
  VELO Frontend -- EducationDocuments (BE-137)

  The diplomas and certificates of a master's application: the list of what is
  uploaded and the form of the next one (EducationDocumentForm). A file goes to
  the server as soon as it is picked and waits there as a draft; the application takes every
  draft with it (POST /masters/apply names none). A draft can be deleted here,
  a document sent before cannot: it is changed through support.

  v-model: the documents as the server has them, null while they are not known
  (loading, or the list failed) -- the caller then leaves the judgement to the
  server.

  The words of the caption and of the refusals are the brand package's
  (texts/ui, masterScreens.masterApply.document); the core has none.
-->

<template>
  <div class="edu-docs">
    <div v-for="doc in documents ?? []" :key="doc.id" class="edu-docs__row">
      <IconCheck :size="18" class="edu-docs__done" />
      <span class="edu-docs__name">{{ doc.title }}, {{ doc.institution }}, {{ doc.year }}</span>
      <button
        v-if="doc.status === 'draft'"
        type="button"
        class="edu-docs__remove"
        :aria-label="t('masterScreens.masterApply.document.remove', { name: doc.title })"
        :disabled="busy"
        @click="onRemove(doc.id)"
      >
        <IconClose :size="16" />
      </button>
    </div>

    <EducationDocumentForm
      v-model:busy="busy"
      v-model:problem="problem"
      :send="send"
      :upload-label="t('masterScreens.masterApply.upload.addCertificate')"
    />
    <VFieldError :message="problem || error" size="lg" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import EducationDocumentForm from '@/components/shared/EducationDocumentForm.vue'
import { IconCheck, IconClose } from '@/components/icons'
import { VFieldError } from '@/components/ui'
import { deleteMyDocument, getMyDocuments, uploadMyDocument } from '@/api/masters'
import type { DocumentCaption } from '@/api/masters'
import type { MasterDocumentResponse } from '@/api/types'
import { t } from '@/locales'
import { documentRefusal } from '@/utils/educationDocuments'

const documents = defineModel<MasterDocumentResponse[] | null>({ required: true })

defineProps<{
  /** The caller's own message about the documents (one is required). */
  error?: string
}>()

const problem = ref('')
const busy = ref(false)

onMounted(async () => {
  if (documents.value !== null) return
  try {
    documents.value = (await getMyDocuments()).documents
  } catch {
    // Not known: the server counts them when the application is sent.
  }
})

async function send(file: File, caption: DocumentCaption): Promise<void> {
  const added = await uploadMyDocument(file, caption)
  documents.value = [...(documents.value ?? []), added]
}

async function onRemove(id: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  problem.value = ''
  try {
    await deleteMyDocument(id)
    documents.value = (documents.value ?? []).filter((doc) => doc.id !== id)
  } catch (e) {
    problem.value = documentRefusal(e)
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.edu-docs {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* -- An uploaded document (teal) -- */
.edu-docs__row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--velo-size-44);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--velo-radius-9);
  background: var(--velo-glass-teal-30);
  border: 1px solid var(--velo-teal-400);
  color: var(--velo-teal-700);
}

.edu-docs__done {
  flex-shrink: 0;
}

.edu-docs__name {
  flex: 1;
  min-width: 0;
  font-size: var(--velo-fs-16);
  overflow-wrap: anywhere;
}

.edu-docs__remove {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  margin-right: calc(-1 * var(--space-3));
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
</style>
