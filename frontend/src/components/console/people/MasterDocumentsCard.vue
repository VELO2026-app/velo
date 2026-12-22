<!--
  VELO Frontend -- MasterDocumentsCard (FE-406, BE-137)

  The master's education documents on their card in the console: each opens in
  the viewer; an admin who manages Masters marks one checked or takes the mark
  back, puts a new file in the place of a document, adds one, deletes one (a
  passport sent by mistake must not stay). A new file is always "on review":
  the check was of the old one.

  Only checked documents reach clients, and only where the instance shows them
  (setting `education_documents_public`); the server decides both.

  An instance with both settings off and a master with no documents have
  nothing to show here: the card is absent, as before the documents. A master
  who has some keeps the card whatever the settings say, and so does an open
  form. Settings that could not be read say so in the card: an absent one would
  read as "off".
-->

<template>
  <ConsoleCard v-if="present" :title="t('education.title')" data-testid="master-documents">
    <template v-if="!readonly" #header-right>
      <VButton
        size="sm"
        variant="outline"
        :disabled="busy"
        data-testid="document-add"
        @click="edit(NEW)"
        >{{ t('education.admin.add') }}</VButton
      >
    </template>

    <LoadErrorState
      v-if="!documents.length && settings.error.value"
      :title="settings.error.value"
      @retry="settings.retry"
    />
    <p v-else-if="!documents.length" class="master-documents__none">
      {{ t('education.admin.none') }}
    </p>

    <EducationDocumentRow
      v-for="doc in documents"
      :key="doc.id"
      :document="doc"
      :status="doc.status"
      @open="viewing = doc.id"
    >
      <div v-if="!readonly" class="master-documents__actions">
        <VButton
          size="sm"
          :variant="doc.status === 'verified' ? 'ghost' : 'primary'"
          :disabled="busy"
          data-testid="document-verify"
          @click="verify(doc)"
          >{{
            doc.status === 'verified' ? t('education.admin.unverify') : t('education.admin.verify')
          }}</VButton
        >
        <VButton
          size="sm"
          variant="ghost"
          :disabled="busy"
          data-testid="document-replace"
          @click="edit(doc.id)"
          >{{ t('education.admin.replace') }}</VButton
        >
        <VButton
          size="sm"
          variant="ghost"
          :disabled="busy"
          data-testid="document-remove"
          @click="removing = doc"
          >{{ t('ui.delete') }}</VButton
        >
      </div>
    </EducationDocumentRow>

    <div v-if="editing !== null" class="master-documents__form">
      <h3 class="master-documents__form-title">
        {{
          replaced
            ? t('education.admin.replacing', { name: replaced.title })
            : t('education.admin.add')
        }}
      </h3>
      <EducationDocumentForm
        :key="editing"
        v-model:busy="busy"
        v-model:problem="problem"
        :initial="replaced"
        :upload-label="t('education.admin.pickFile')"
        :send="send"
        @sent="edit(null)"
      />
      <VFieldError :message="problem" size="lg" />
      <VButton size="sm" variant="ghost" :disabled="busy" @click="edit(null)">{{
        t('ui.cancel')
      }}</VButton>
    </div>

    <VConfirmDialog
      :open="removing !== null"
      :message="t('education.admin.removeConfirm', { name: removing?.title ?? '' })"
      :confirm-label="t('ui.delete')"
      danger
      :loading="busy"
      @confirm="remove"
      @cancel="removing = null"
    />
    <DocumentViewer v-model="viewing" :documents="documents" :load="load" />
  </ConsoleCard>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import {
  deleteMasterDocument,
  getMasterDocumentFile,
  setMasterDocumentVerified,
  uploadMasterDocument,
  type AdminMasterDetail,
} from '@/api/admin'
import { isGoneError } from '@/api/client'
import type { DocumentCaption } from '@/api/masters'
import type { AdminMasterDocumentResponse } from '@/api/types'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import DocumentViewer from '@/components/shared/DocumentViewer.vue'
import EducationDocumentForm from '@/components/shared/EducationDocumentForm.vue'
import EducationDocumentRow from '@/components/shared/EducationDocumentRow.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { VButton, VConfirmDialog, VFieldError } from '@/components/ui'
import {
  adminFigures,
  adminSettingsQuery,
  patchMasterDocuments,
  refetchAdminMaster,
  useAdminMutation,
} from '@/composables/queries/admin'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { documentRefusal } from '@/utils/educationDocuments'

const props = defineProps<{
  /** The master as the detail endpoint answered. */
  master: AdminMasterDetail
  /** Show and open the documents only (a role that only views, a phone). */
  readonly?: boolean
}>()

const toast = useToast()
const queryCache = useQueryCache()

const documents = computed(() => props.master.documents)

// The settings decide only about a card with nothing on it yet.
const settings = adminFigures(
  useQuery(() => ({
    ...adminSettingsQuery(),
    enabled: !props.readonly && !documents.value.length,
  })),
)
const present = computed(() => {
  // An open form stays: another admin may delete the last document while its
  // file is on the way, and a form that is gone never says it is done.
  if (documents.value.length || editing.value !== null) return true
  if (props.readonly) return false
  const values = settings.data.value
  return Boolean(
    settings.error.value ||
    values?.education_document_required ||
    values?.education_documents_public,
  )
})

/** The document open in the viewer. */
const viewing = ref<string | null>(null)
const load = (id: string): Promise<Blob> => getMasterDocumentFile(props.master.id, id)

/** One change at a time: the buttons of every row wait for it. */
const busy = ref(false)
const problem = ref('')

/** `editing` of a document that takes nobody's place. */
const NEW = 'new'
/** The open form: a new document, the id of the one being replaced, or closed. */
const editing = ref<string | null>(null)
const replaced = computed(() => documents.value.find((doc) => doc.id === editing.value))
const removing = ref<AdminMasterDocumentResponse | null>(null)

function edit(what: string | null): void {
  problem.value = ''
  editing.value = what
}

// The replaced document left the list (another admin): its form has no place to
// put a file. Not while a change runs: this form's own answer takes it off the
// list too, and the form has yet to say it is done.
watch([replaced, busy], ([doc, running]) => {
  if (!doc && !running && editing.value !== NEW) edit(null)
})

const change = useAdminMutation(
  'changeMasterDocuments',
  async ({
    run,
  }: {
    userId: string
    /** Id of the document that goes away or changes; none for a new one. */
    target: string | null
    run: () => Promise<AdminMasterDocumentResponse | void>
  }) => (await run()) ?? null,
  {
    write: (answer, { userId, target }) =>
      patchMasterDocuments(queryCache, userId, (held) => {
        // A changed mark keeps its place; a new file is the newest, the last.
        if (answer && held.some((doc) => doc.id === answer.id)) {
          return held.map((doc) => (doc.id === answer.id ? answer : doc))
        }
        const left = held.filter((doc) => doc.id !== target)
        return answer ? [...left, answer] : left
      }),
    waitForRefetch: false,
  },
)

/** The document or its master is gone: the card is out of date. */
function readAgainIfGone(e: unknown, userId: string): void {
  if (isGoneError(e)) refetchAdminMaster(queryCache, userId)
}

/** Run a change of one document; a refusal is a toast, and the card asks for what is there now. */
async function act(
  target: string,
  run: (userId: string) => Promise<AdminMasterDocumentResponse | void>,
): Promise<void> {
  if (busy.value) return
  busy.value = true
  const userId = props.master.id
  try {
    await change.mutateAsync({ userId, target, run: () => run(userId) })
    toast.success(t('ui.saved'))
  } catch (e) {
    toast.error(documentRefusal(e))
    readAgainIfGone(e, userId)
  } finally {
    busy.value = false
  }
}

function verify(doc: AdminMasterDocumentResponse): Promise<void> {
  return act(doc.id, (userId) =>
    setMasterDocumentVerified(userId, doc.id, doc.status !== 'verified'),
  )
}

async function remove(): Promise<void> {
  const doc = removing.value
  if (!doc) return
  await act(doc.id, (userId) => deleteMasterDocument(userId, doc.id))
  removing.value = null
}

async function send(file: File, caption: DocumentCaption): Promise<void> {
  const userId = props.master.id
  const target = replaced.value?.id
  try {
    await change.mutateAsync({
      userId,
      target: target ?? null,
      run: () => uploadMasterDocument(userId, file, caption, target),
    })
  } catch (e) {
    // The form words the refusal, but it closes with the document it replaces.
    if (isGoneError(e)) toast.error(documentRefusal(e))
    readAgainIfGone(e, userId)
    throw e
  }
  toast.success(t('ui.saved'))
}
</script>

<style scoped>
.master-documents__none {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.master-documents__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 0 var(--space-4) var(--space-2);
}

.master-documents__form {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-3);
}

.master-documents__form-title {
  margin: 0;
  font-size: var(--velo-fs-16);
  font-weight: inherit;
  color: var(--velo-text-primary);
}
</style>
