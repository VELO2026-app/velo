<!--
  VELO Frontend -- ServiceKindBilling (FE-396, FE-450)

  How one service kind is billed, in its row of the catalog: the words, or in
  edit the "for the whole event" tick. A kind that holds prices keeps its
  billing, and the row says so.
-->

<template>
  <div v-if="editing" class="kind-billing">
    <VCheckbox
      :model-value="perEvent"
      size="sm"
      :disabled="held"
      :label="t('console.catalog.serviceKinds.perEvent')"
      @update:model-value="emit('update', $event)"
    />
    <span v-if="held" class="kind-billing__held">{{ t('console.catalog.serviceKinds.held') }}</span>
  </div>
  <span v-else>{{
    perEvent
      ? t('console.catalog.serviceKinds.perEvent')
      : t('console.catalog.serviceKinds.perParticipant')
  }}</span>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VCheckbox } from '@/components/ui'

defineProps<{
  /** The row is being edited. */
  editing: boolean
  /** Billed for the whole event, not per participant. */
  perEvent: boolean
  /** The billing cannot change: the kind holds prices. */
  held: boolean
}>()

const emit = defineEmits<{
  /** The tick was changed. */
  update: [perEvent: boolean]
}>()
</script>

<style scoped>
.kind-billing {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}

.kind-billing__held {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
