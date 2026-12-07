<!--
  VELO Frontend -- AnnouncementTextFields (FE-268, FE-367)

  The title and the text of an announcement with the counter of the text:
  the part both announcement forms have. Presentational: the form owns the
  values and their errors.
-->

<template>
  <VInput
    :model-value="title"
    :label="t('console.mail.titleLabel')"
    :error="titleError"
    :maxlength="TITLE_MAX"
    :disabled="disabled"
    @update:model-value="emit('update:title', $event)"
  />

  <div class="announcement-text">
    <VTextarea
      :model-value="body"
      :label="t('console.mail.bodyLabel')"
      :error="bodyError"
      :rows="rows"
      :maxlength="BODY_MAX"
      :disabled="disabled"
      @update:model-value="emit('update:body', $event)"
    />
    <span class="announcement-text__counter" data-testid="announcement-counter">{{
      t('console.mail.counter', { count: body.length, max: BODY_MAX })
    }}</span>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VInput, VTextarea } from '@/components/ui'
import { BODY_MAX, TITLE_MAX } from '@/components/console/mail/announcementFields'

withDefaults(
  defineProps<{
    title: string
    body: string
    /** Why the title is not accepted; empty when it is. */
    titleError: string
    /** Why the text is not accepted; empty when it is. */
    bodyError: string
    disabled?: boolean
    /** Height of the text field in lines. */
    rows?: number
  }>(),
  { disabled: false, rows: 8 },
)

const emit = defineEmits<{
  'update:title': [value: string]
  'update:body': [value: string]
}>()
</script>

<style scoped>
.announcement-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* The kit's textarea is a borderless plate with a large label (made for the
   photo background); on the white card it takes the field look ConsoleCard
   gives an input: a small label and a light border. An error keeps its own. */
.announcement-text :deep(.v-textarea__label) {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.announcement-text :deep(.v-textarea:not(.v-textarea--error) .v-textarea__field:not(:focus)) {
  border-color: var(--velo-border-light);
  font-size: var(--velo-fs-16);
}

.announcement-text__counter {
  align-self: flex-end;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
