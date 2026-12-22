<!--
  VELO Frontend -- EducationDocuments (BE-137)

  The diplomas and certificates of a master's application: the caption of the
  next document (title, institution, year), the zone that picks its file and
  sends it, and the list of what is uploaded. A file goes to the server as
  soon as it is picked and waits there as a draft; the application takes every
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

    <VInput
      v-model="title"
      :label="t('masterScreens.masterApply.document.title')"
      maxlength="200"
      floating-label
    />
    <VInput
      v-model="institution"
      :label="t('masterScreens.masterApply.document.institution')"
      maxlength="200"
      floating-label
    />
    <VInput
      v-model="year"
      :label="t('masterScreens.masterApply.document.year')"
      inputmode="numeric"
      maxlength="4"
      floating-label
    />

    <VCard class="edu-docs__card" padding="sm">
      <button type="button" class="edu-docs__upload" :disabled="busy" @click="onPick">
        <VLoader v-if="busy" size="sm" />
        <IconFile v-else :size="26" />
        <span class="edu-docs__upload-text">{{
          t('masterScreens.masterApply.upload.addCertificate')
        }}</span>
      </button>
      <input
        ref="inputEl"
        class="edu-docs__input"
        type="file"
        :accept="ACCEPTED"
        tabindex="-1"
        aria-hidden="true"
        @change="onFile"
      />
    </VCard>
    <VFieldError :message="problem || error" size="lg" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { IconCheck, IconClose, IconFile } from '@/components/icons'
import { VCard, VFieldError, VInput, VLoader } from '@/components/ui'
import { deleteMyDocument, getMyDocuments, uploadMyDocument } from '@/api/masters'
import type { DocumentCaption } from '@/api/masters'
import type { MasterDocumentResponse } from '@/api/types'
import { ApiResponseError } from '@/api/client'
import { t } from '@/locales'

/** What the picker offers; the server judges by the content. */
const ACCEPTED = 'application/pdf,image/jpeg,image/png'
/** The server's limit (documents_service.py MAX_FILE_BYTES), said before 10 MB travel. */
const MAX_FILE_BYTES = 10 * 1024 * 1024
const YEAR_FROM = 1900

const documents = defineModel<MasterDocumentResponse[] | null>({ required: true })

defineProps<{
  /** The caller's own message about the documents (one is required). */
  error?: string
}>()

const title = ref('')
const institution = ref('')
const year = ref('')
const problem = ref('')
const busy = ref(false)
const inputEl = ref<HTMLInputElement | null>(null)

onMounted(async () => {
  if (documents.value !== null) return
  try {
    documents.value = (await getMyDocuments()).documents
  } catch {
    // Not known: the server counts them when the application is sent.
  }
})

/** The caption as it can be sent, or the reason it cannot. */
function readCaption(): DocumentCaption | { problem: string } {
  const caption = {
    title: title.value.trim(),
    institution: institution.value.trim(),
    year: Number(year.value),
  }
  if (!caption.title || !caption.institution || !year.value.trim()) {
    return { problem: t('masterScreens.masterApply.document.fillCaption') }
  }
  const thisYear = new Date().getFullYear()
  if (!Number.isInteger(caption.year) || caption.year < YEAR_FROM || caption.year > thisYear) {
    return { problem: t('masterScreens.masterApply.document.wrongYear') }
  }
  return caption
}

/** The words for a refusal of the server; any other failure is the common one. */
function refusal(e: unknown): string {
  switch (e instanceof ApiResponseError ? e.code : '') {
    case 'document_empty':
    case 'document_type_unsupported':
      return t('masterScreens.masterApply.document.wrongFile')
    case 'document_too_large':
      return t('masterScreens.masterApply.document.tooLarge')
    case 'documents_limit':
      return t('masterScreens.masterApply.document.tooMany')
    default:
      return t('masterScreens.masterApply.document.failed')
  }
}

// The caption first: the file is sent the moment it is picked.
function onPick(): void {
  if (busy.value) return
  const caption = readCaption()
  problem.value = 'problem' in caption ? caption.problem : ''
  if (!problem.value) inputEl.value?.click()
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // Reset FIRST so picking the same file again still fires a change.
  input.value = ''
  const caption = readCaption()
  if (!file || busy.value || 'problem' in caption) return
  if (file.size > MAX_FILE_BYTES) {
    problem.value = t('masterScreens.masterApply.document.tooLarge')
    return
  }
  busy.value = true
  problem.value = ''
  try {
    const added = await uploadMyDocument(file, caption)
    documents.value = [...(documents.value ?? []), added]
    title.value = ''
    institution.value = ''
    year.value = ''
  } catch (e) {
    problem.value = refusal(e)
  } finally {
    busy.value = false
  }
}

async function onRemove(id: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  problem.value = ''
  try {
    await deleteMyDocument(id)
    documents.value = (documents.value ?? []).filter((doc) => doc.id !== id)
  } catch (e) {
    problem.value = refusal(e)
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

/* -- The upload zone, in a white VCard plate like the photo's -- */
.edu-docs__card {
  padding: var(--space-2);
}

.edu-docs__upload {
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

.edu-docs__upload:hover {
  opacity: 0.85;
}

.edu-docs__upload-text {
  font-size: var(--velo-fs-18);
  letter-spacing: 0.02em;
}

/* The native input is invisible: the zone opens it. */
.edu-docs__input {
  display: none;
}
</style>
