<!--
  VELO Frontend -- PracticeTaxonomyFields (FE-374)

  The direction and style pickers of the practice form, shared by create and
  edit. Presentation only: the options, notes and errors come from
  composables/usePracticeTaxonomyOptions.

  Renders its fields as siblings (no wrapper), so they sit in the form's own
  column like every other field.

  The two screens name a field differently: edit shows a label above it
  (`labelled`), create uses the name as the in-field placeholder. A labelled
  direction field with nothing picked (a practice stored without one) shows the
  placeholder too, instead of an empty plate.
-->

<template>
  <!-- The confirmed methods or the catalog could not be read: an empty picker
       would read as "no direction allowed" (FE-256). -->
  <template v-if="failed">
    <LoadErrorState @retry="emit('retry')" />
    <!-- Submit stays refused without a direction; say so where the picker was. -->
    <VFieldError id="err-direction" :message="directionError" />
  </template>
  <VSelect
    v-else
    :model-value="direction"
    :label="labelled ? directionName : ''"
    :placeholder="labelled && direction ? '' : loading ? t('common.loading') : directionName"
    :options="directionOptions"
    :disabled="loading"
    :error="directionError"
    @update:model-value="pickDirection"
  />
  <p v-if="!failed && directionHint" class="practice-taxonomy__hint" role="status">
    {{ directionHint }}
  </p>

  <!-- The style picker shows only when there is a style to pick
       (Q4=A: no explicit "no style" option, unselected = null, optional). -->
  <div v-if="!failed && styleOptions.length > 0">
    <VSelect
      :model-value="style"
      :label="labelled ? styleName : ''"
      :placeholder="labelled ? '' : styleName"
      :options="styleOptions"
      :error="styleError"
      @update:model-value="pickStyle"
    />
  </div>
  <!-- A refused style whose row is gone leaves no picker to carry the message. -->
  <VFieldError v-else-if="styleError" id="err-style" :message="styleError" />
  <p v-if="!failed && styleHint" class="practice-taxonomy__hint" role="status">
    {{ styleHint }}
  </p>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VFieldError, VSelect } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import type { DirectionOption, StyleOption } from '@/utils/practiceOptions'

defineProps<{
  /** The picked direction value. */
  direction: string
  /** The picked style value ('' for none). */
  style: string
  /** Show the names as labels above the fields instead of in-field placeholders. */
  labelled?: boolean
  directionName: string
  styleName: string
  directionOptions: DirectionOption[]
  styleOptions: StyleOption[]
  /** Validation message or the backend's refusal; '' for none. */
  directionError: string
  styleError: string
  /** A note under the field; '' for none. */
  directionHint: string
  styleHint: string
  /** The catalog has not answered yet. */
  loading: boolean
  /** The pickers' data could not be read. */
  failed: boolean
}>()

const emit = defineEmits<{
  'update:direction': [value: string]
  'update:style': [value: string]
  /** The master picked a direction; follows its `update:direction`. */
  directionPicked: []
  /** The master picked a style; follows its `update:style`. */
  stylePicked: []
  retry: []
}>()

function pickDirection(value: string): void {
  emit('update:direction', value)
  emit('directionPicked')
}

function pickStyle(value: string): void {
  emit('update:style', value)
  emit('stylePicked')
}
</script>

<style scoped>
.practice-taxonomy__hint {
  margin: 0 0 var(--space-3);
  padding: 0 var(--space-1);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}
</style>
