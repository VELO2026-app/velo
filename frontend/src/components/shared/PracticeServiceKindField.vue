<!--
  VELO Frontend -- PracticeServiceKindField (FE-396, BE-318)

  The service-kind picker of the practice form, shared by create and edit.
  Presentation only: the options, the state and the messages come from
  composables/usePracticeServiceKind.

  Renders as siblings (no wrapper), like PracticeTaxonomyFields, so the field
  sits in the form's own column. An instance with no kinds shows nothing at all.

  The two screens name a field differently: edit shows a label above it
  (`labelled`), create uses the name as the in-field placeholder.
-->

<template>
  <!-- The kinds could not be read: an empty picker would read as "no kinds",
       and the form would send none (FE-256's lesson, as for the direction). -->
  <template v-if="state === 'failed'">
    <LoadErrorState @retry="emit('retry')" />
    <VFieldError id="err-service-kind" :message="error" />
  </template>
  <template v-else-if="state !== 'none'">
    <VSelect
      :model-value="modelValue"
      :label="labelled ? name : ''"
      :placeholder="labelled && modelValue ? '' : state === 'loading' ? t('common.loading') : name"
      :options="options"
      :disabled="state === 'loading'"
      :error="error"
      data-testid="service-kind-field"
      @update:model-value="pick"
    />
    <p v-if="hint" class="practice-service-kind__hint" role="status">{{ hint }}</p>
  </template>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VFieldError, VSelect } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import type { ServiceKindFieldState, ServiceKindOption } from '@/composables/usePracticeServiceKind'

const props = defineProps<{
  /** The picked kind's value ('' for none). */
  modelValue: string
  /** Show the name as a label above the field instead of an in-field placeholder. */
  labelled?: boolean
  /** The field's name. */
  name: string
  state: ServiceKindFieldState
  options: ServiceKindOption[]
  /** Validation message or the backend's refusal; '' for none. */
  error: string
  /** A note under the field; '' for none. */
  hint: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** The master picked a kind; follows its `update:modelValue`, with the kind held before. */
  picked: [previous: string]
  retry: []
}>()

function pick(value: string): void {
  const previous = props.modelValue
  emit('update:modelValue', value)
  emit('picked', previous)
}
</script>

<style scoped>
.practice-service-kind__hint {
  margin: 0 0 var(--space-3);
  padding: 0 var(--space-1);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}
</style>
