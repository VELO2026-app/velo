<!--
  VELO Frontend -- EducationDocumentRow (FE-405, FE-406)

  One education document in a list: its title, where and when it was issued,
  a chevron -- the whole row opens the scan. With `status`, the badge below
  says whether an admin has checked it; a client's list has none, every
  document there is checked. The default slot is for the actions of an admin.
-->

<template>
  <div class="edu-row" :class="{ 'edu-row--tinted': status }">
    <VListRow
      class="edu-row__main"
      :title="document.title"
      :subtitle="`${document.institution} · ${document.year}`"
      clickable
      @click="emit('open')"
    >
      <template #trailing><IconChevronRight :size="16" /></template>
    </VListRow>
    <div v-if="status" class="edu-row__status">
      <VBadge :variant="status === 'verified' ? 'success' : 'muted'">
        <IconCheck v-if="status === 'verified'" :size="12" />
        {{
          status === 'verified' ? t('education.status.verified') : t('education.status.onReview')
        }}
      </VBadge>
    </div>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { IconCheck, IconChevronRight } from '@/components/icons'
import { VBadge, VListRow } from '@/components/ui'
import type { MasterDocumentResponse, PublicMasterDocument } from '@/api/types'
import { t } from '@/locales'

defineProps<{
  /** The document, from the answer to the master, a client or an admin. */
  document: Pick<PublicMasterDocument, 'title' | 'institution' | 'year'>
  /** Its status, where the reader is to know it. */
  status?: MasterDocumentResponse['status'] | undefined
}>()

const emit = defineEmits<{
  /** The person wants to see the scan. */
  open: []
}>()
</script>

<style scoped>
/* The row is the kit's white card; under it the tint carries the status and the
   actions. The same radius on both, or the tint shows at the card's corners. */
.edu-row--tinted {
  border-radius: var(--radius-md);
  background: var(--velo-glass-blue-15);
}

/* A diploma's name is long, and it is what the person looks for: it wraps. */
.edu-row__main :deep(.v-list-row__title) {
  overflow: visible;
  white-space: normal;
  overflow-wrap: anywhere;
}

.edu-row__status {
  padding: var(--space-2) var(--space-4);
}
</style>
