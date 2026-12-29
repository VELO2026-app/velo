<!--
  VELO Frontend -- EducationDocumentForm (BE-137; FE-406)

  One education document to send: its caption (title, institution, year) and
  the zone that picks its file. The caption goes first -- the file is sent the
  moment it is picked, by the caller's `send`: a master's draft with the
  application, an admin's document on the master's card. A document that was
  taken leaves the form empty for the next one, a refused one keeps the caption.

  v-model:busy -- something of the caller's or this form's own is on its way;
  v-model:problem -- the words of what went wrong, shown by the caller.
-->

<template>
  <div class="edu-form">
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
    <!-- Digits only, so "2e3" is not read as 2000; the cleaner caps. -->
    <VInput
      :model-value="year"
      :label="t('masterScreens.masterApply.document.year')"
      inputmode="numeric"
      floating-label
      @update:model-value="year = digitsOnly($event, 4)"
    />

    <VCard class="edu-form__card" padding="sm">
      <button type="button" class="edu-form__upload" :disabled="busy" @click="onPick">
        <VLoader v-if="busy" size="sm" />
        <IconFile v-else :size="26" />
        <span class="edu-form__upload-text">{{ uploadLabel }}</span>
      </button>
      <input
        ref="inputEl"
        class="edu-form__input"
        type="file"
        :accept="ACCEPTED"
        tabindex="-1"
        aria-hidden="true"
        @change="onFile"
      />
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { IconFile } from '@/components/icons'
import { VCard, VInput, VLoader } from '@/components/ui'
import type { DocumentCaption } from '@/api/masters'
import { t } from '@/locales'
import { documentRefusal } from '@/utils/educationDocuments'
import { digitsOnly } from '@/utils/inputRules'

/** What the picker offers; the server judges by the content. */
const ACCEPTED = 'application/pdf,image/jpeg,image/png'
/** The server's limit (documents_service.py MAX_FILE_BYTES), said before 10 MB travel. */
const MAX_FILE_BYTES = 10 * 1024 * 1024
const YEAR_FROM = 1900

const props = defineProps<{
  /** Send the file with its caption; a rejection is worded here. */
  send: (file: File, caption: DocumentCaption) => Promise<void>
  /** The caption to begin with (a document being replaced). */
  initial?: DocumentCaption | undefined
  /** The words on the zone that picks the file. */
  uploadLabel: string
}>()

const emit = defineEmits<{
  /** The document was taken; the form is empty again. */
  sent: []
}>()

const busy = defineModel<boolean>('busy', { required: true })
const problem = defineModel<string>('problem', { required: true })

const title = ref(props.initial?.title ?? '')
const institution = ref(props.initial?.institution ?? '')
const year = ref(props.initial ? String(props.initial.year) : '')
const inputEl = ref<HTMLInputElement | null>(null)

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

// The caption first: the file is sent the moment it is picked.
function onPick(): void {
  if (busy.value) return
  const caption = readCaption()
  problem.value = 'problem' in caption ? caption.problem : ''
  if (!('problem' in caption)) inputEl.value?.click()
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
    await props.send(file, caption)
    title.value = ''
    institution.value = ''
    year.value = ''
  } catch (e) {
    problem.value = documentRefusal(e)
    return
  } finally {
    busy.value = false
  }
  // Last: a caller that closes the form on it unmounts it, and an unmounted
  // form can no longer say it is not busy.
  emit('sent')
}
</script>

<style scoped>
.edu-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* -- The upload zone, in a white VCard plate like the photo's -- */
.edu-form__card {
  padding: var(--space-2);
}

.edu-form__upload {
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

.edu-form__upload:hover {
  opacity: 0.85;
}

.edu-form__upload-text {
  font-size: var(--velo-fs-18);
  letter-spacing: 0.02em;
}

/* The native input is invisible: the zone opens it. */
.edu-form__input {
  display: none;
}
</style>
