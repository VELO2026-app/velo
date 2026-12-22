<!--
  VELO Frontend -- MethodChangeEvidence (FE-271, FE-518)

  What a master said and attached to a method-change request (BE-258): the
  comment and the education document, which opens in the viewer. It is one of
  the documents of the master's card, where an admin marks it checked. Nothing
  is drawn for a request with neither, one whose document was deleted included.
-->

<template>
  <section v-if="item.comment || item.document" class="evidence" data-testid="method-evidence">
    <template v-if="item.comment">
      <h3 class="evidence__caption">{{ t('console.moderation.comment') }}</h3>
      <p class="evidence__comment">{{ item.comment }}</p>
    </template>
    <template v-if="item.document">
      <h3 class="evidence__caption">{{ t('console.moderation.attachment') }}</h3>
      <EducationDocumentRow
        :document="item.document"
        :status="item.document.status"
        data-testid="method-document"
        @open="viewing = item.document.id"
      />
      <DocumentViewer v-model="viewing" :documents="[item.document]" :load="load" />
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { getMasterDocumentFile } from '@/api/admin'
import type { AdminMethodChangeItem } from '@/api/types'
import DocumentViewer from '@/components/shared/DocumentViewer.vue'
import EducationDocumentRow from '@/components/shared/EducationDocumentRow.vue'
import { t } from '@/locales'

const props = defineProps<{
  /** The request. */
  item: AdminMethodChangeItem
}>()

/** The document open in the viewer. */
const viewing = ref<string | null>(null)
const load = (id: string): Promise<Blob> => getMasterDocumentFile(props.item.user_id, id)
</script>

<style scoped>
.evidence {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.evidence__caption {
  margin: 0;
  font-size: var(--velo-fs-12);
  font-weight: inherit;
  color: var(--velo-text-secondary);
}

.evidence__comment {
  margin: 0;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
