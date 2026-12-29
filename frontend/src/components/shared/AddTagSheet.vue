<!--
  VELO Frontend -- AddTagSheet (Master GROUPS P2 PROMPT №591, palette wired P3 PROMPT №592)

  The add-tag sheet (i18n:tags.title) -- a free-text field + the master's
  existing tags as
  single-select VChips (owner Q1=A: one tag per student, so at most one
  chip is ever active; tapping a chip fills the text field with it).

  Palette (P3): GET /masters/me/tags, fetched by this sheet itself on open
  -- closes the P2 gap (the palette used to be derived client-side from
  whatever page of members the caller happened to have loaded).

  PUT /masters/me/students/{id}/tag on save; null (empty field) clears it.
-->

<template>
  <VBottomSheet
    :open="open"
    :title="t('tags.title')"
    :save-label="t('ui.save')"
    @save="onSave"
    @close="$emit('close')"
  >
    <p class="add-tag__name">{{ studentName }}</p>

    <VInput
      v-model="tag"
      maxlength="100"
      :label="t('tags.newLabel')"
      :placeholder="t('tags.newPlaceholder')"
    />

    <template v-if="palette.length">
      <p class="add-tag__label">{{ t('tags.existing') }}</p>
      <div class="add-tag__chips">
        <TruncatedPill
          v-for="existing in palette"
          :key="existing"
          selectable
          :label="existing"
          :active="tag.trim() === existing"
          @select="tag = existing"
        />
      </div>
    </template>
  </VBottomSheet>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, watch } from 'vue'
import { VBottomSheet, VInput } from '@/components/ui'
import TruncatedPill from './TruncatedPill.vue'
import { setStudentTag, getMyTags } from '@/api/groups'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'

// tz-i18n 2.2b: sheet copy via tags.* (ui.save); the palette loop var is
// `existing` so it never shadows the i18n `t`.

const props = defineProps<{
  open: boolean
  studentId: string
  studentName: string
  currentTag: string | null
}>()

const emit = defineEmits<{ close: []; saved: [] }>()

const toast = useToast()
const tag = ref('')
const palette = ref<string[]>([])

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return
    tag.value = props.currentTag ?? ''
    try {
      const res = await getMyTags()
      palette.value = res.tags
    } catch {
      // Non-fatal: the free-text field alone still works without a palette.
      palette.value = []
    }
  },
)

async function onSave(): Promise<void> {
  try {
    await setStudentTag(props.studentId, tag.value.trim() || null)
    toast.success(t('tags.saved'))
    emit('saved')
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('tags.saveFailed')))
  }
}
</script>

<style scoped>
.add-tag__name {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  margin: 0 0 var(--space-4);
  /* A name with no break wraps inside the sheet instead of panning it (FE-352). */
  overflow-wrap: anywhere;
}

.add-tag__label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: var(--space-4) 0 var(--space-2);
}

.add-tag__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
