<!--
  VELO Frontend -- CatalogDirectionPanel (FE-262, slice 3)

  The open direction of the catalog: its name and order in a form with a Save
  button, a visibility switch (a hidden direction is not offered to masters;
  nothing is deleted) and its styles (CatalogStyles). The screen keys this
  component by the direction id, so a new selection starts with fresh drafts.
  Without `canManage` the fields and the switch are off and there is no Save.

  Where the screen has them (BE-261, today a demo build only) the form also
  holds the direction's icon (one of the app's direction artworks) and the
  description participants read, and the styles show their usage. The same
  Save sends them.

  The component writes through the catalog mutations (every write refetches
  the catalog and refreshes the app's method taxonomy: useTaxonomyMutation).
-->

<template>
  <ConsoleCard class="catalog-direction" :title="title">
    <template #header-right>
      <label class="catalog-direction__visible">
        <span>{{ t('console.catalog.detail.visible') }}</span>
        <VSwitch
          :model-value="direction.is_active"
          :disabled="!canManage || toggling"
          :aria-label="t('console.catalog.detail.visible')"
          @update:model-value="setVisible"
        />
      </label>
      <VButton
        v-if="canManage"
        size="sm"
        :loading="saving"
        :disabled="!canSave"
        data-testid="direction-save"
        @click="save"
        >{{ t('console.catalog.detail.save') }}</VButton
      >
    </template>

    <div class="catalog-direction__fields">
      <VInput
        v-model="draftLabel"
        class="catalog-direction__name"
        :disabled="!canManage"
        :label="t('console.catalog.detail.name')"
        maxlength="100"
        @keydown.enter.prevent="save"
      />
      <VInput
        v-if="!phone"
        v-model="draftOrder"
        class="catalog-direction__order"
        :disabled="!canManage"
        :label="t('console.catalog.detail.order')"
        type="number"
        step="1"
        @keydown.enter.prevent="save"
      />
    </div>

    <div v-if="extras" class="catalog-direction__icon" data-testid="direction-icon">
      <component :is="artwork" class="catalog-direction__artwork" :size="32" aria-hidden="true" />
      <VSelect
        v-model="icon"
        :label="t('console.catalog.extras.icon')"
        :options="iconOptions"
        :disabled="!canManage"
        flush
      />
    </div>

    <VTextarea
      v-if="extras"
      v-model="description"
      :label="t('console.catalog.extras.description')"
      :disabled="!canManage"
      :rows="3"
      maxlength="500"
    />
    <p v-else-if="extrasError" class="catalog-direction__failed" data-testid="extras-failed">
      <span>{{ t('console.catalog.extras.loadFailed') }}</span>
      <VButton size="sm" variant="outline" @click="emit('retryExtras')">{{
        t('common.retry')
      }}</VButton>
    </p>

    <CatalogStyles
      :can-manage="canManage"
      :direction="direction"
      :usage="styleUsage"
      :phone="phone"
    />

    <p class="catalog-direction__note">{{ t('console.catalog.note') }}</p>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { VButton, VInput, VSelect, VSwitch, VTextarea } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import CatalogStyles from '@/components/console/content/CatalogStyles.vue'
import { isWholeNumber } from '@/utils/console/displayOrder'
import { useTaxonomyMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { directionDisplayLabel } from '@/utils/practiceOptions'
import { directionLabel } from '@/utils/methodTaxonomy'
import { DIRECTION_ICON, DIRECTION_ICON_FALLBACK } from '@/utils/displayHelpers'
import type { DirectionExtras, DirectionExtrasPatch, StyleUsage } from '@/api/adminCatalogExtras'
import {
  updateTaxonomyDirection,
  type TaxonomyDirectionItem,
  type UpdateTaxonomyItemRequest,
} from '@/api/taxonomy'

const props = withDefaults(
  defineProps<{
    /** The viewer may change the catalog. */
    canManage: boolean
    /** The direction to show and edit. */
    direction: TaxonomyDirectionItem
    /** Its icon and description; null in a build without them, or not read yet. */
    extras?: DirectionExtras | null
    /** The extras could not be read. */
    extrasError?: boolean
    /** Usage per style id; null as for `extras`. */
    styleUsage?: ReadonlyMap<string, StyleUsage> | null
    /** Saves a change of the extras. */
    saveExtras?: ((patch: DirectionExtrasPatch) => Promise<unknown>) | null
    /** The admin on a phone (FE-450): the order is a computer's to change. */
    phone?: boolean
  }>(),
  { extras: null, extrasError: false, styleUsage: null, saveExtras: null, phone: false },
)

const emit = defineEmits<{ retryExtras: [] }>()

const toast = useToast()

const updateDirection = useTaxonomyMutation(
  ({ id, body }: { id: string; body: UpdateTaxonomyItemRequest }) =>
    updateTaxonomyDirection(id, body),
)

// The card's title is the name the app shows (the live locale); the NAME field
// below edits the stored label, the catalog's canon.
const title = computed(() => directionDisplayLabel(props.direction.value, props.direction.label))

const draftLabel = ref(props.direction.label)
const draftOrder = ref(String(props.direction.display_order))

const label = computed(() => draftLabel.value.trim())
const order = computed(() => Number(draftOrder.value))
const orderValid = computed(() => isWholeNumber(draftOrder.value))

// The extras may arrive after the card is open: a field follows the answer
// until it is edited (a null draft).
const OWN_ICON = 'own'
const draftIcon = ref<string | null>(null)
const draftDescription = ref<string | null>(null)
const icon = computed({
  get: () => draftIcon.value ?? props.extras?.icon ?? OWN_ICON,
  set: (value: string) => (draftIcon.value = value),
})
const description = computed({
  get: () => draftDescription.value ?? props.extras?.description ?? '',
  set: (value: string) => (draftDescription.value = value),
})
const iconOptions = computed(() => [
  { value: OWN_ICON, label: t('console.catalog.extras.iconOwn') },
  ...Object.keys(DIRECTION_ICON).map((value) => ({ value, label: directionLabel(value) })),
])
const artwork = computed(() => {
  const value = icon.value === OWN_ICON ? props.direction.value : icon.value
  return DIRECTION_ICON[value] ?? DIRECTION_ICON_FALLBACK
})
const extrasPatch = computed<DirectionExtrasPatch>(() => {
  const patch: DirectionExtrasPatch = {}
  if (!props.extras) return patch
  const chosen = icon.value === OWN_ICON ? null : icon.value
  if (chosen !== props.extras.icon) patch.icon = chosen
  if (description.value.trim() !== props.extras.description)
    patch.description = description.value.trim()
  return patch
})

const dirty = computed(
  () =>
    label.value !== props.direction.label ||
    order.value !== props.direction.display_order ||
    Object.keys(extrasPatch.value).length > 0,
)

const saving = ref(false)
const canSave = computed(
  () => label.value !== '' && orderValid.value && dirty.value && !saving.value,
)

async function save(): Promise<void> {
  if (!canSave.value) return
  // Only what changed goes to the PATCH.
  const body: UpdateTaxonomyItemRequest = {}
  if (label.value !== props.direction.label) body.label = label.value
  if (order.value !== props.direction.display_order) body.display_order = order.value
  const patch = extrasPatch.value
  saving.value = true
  try {
    if (Object.keys(body).length > 0)
      await updateDirection.mutateAsync({ id: props.direction.id, body })
    if (Object.keys(patch).length > 0) await props.saveExtras?.(patch)
    toast.success(t('ui.saved'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.catalog.saveFailed')))
  } finally {
    saving.value = false
  }
}

const toggling = ref(false)

async function setVisible(active: boolean): Promise<void> {
  if (toggling.value) return
  toggling.value = true
  try {
    await updateDirection.mutateAsync({ id: props.direction.id, body: { is_active: active } })
  } catch (e) {
    toast.error(extractApiError(e, t('console.catalog.statusChangeFailed')))
  } finally {
    toggling.value = false
  }
}
</script>

<style scoped>
/* In a scrolling column (ConsoleSplit) the card keeps its height, the column scrolls. */
.catalog-direction {
  flex: 0 0 auto;
}

.catalog-direction__visible {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.catalog-direction__fields {
  display: flex;
  gap: var(--space-4);
}

/* VInput keeps its attrs on the inner <input>: the flex rules go on its root. */
.catalog-direction__name {
  flex: 1;
  min-width: 0;
}

.catalog-direction__order {
  flex: 0 0 200px;
}

.catalog-direction__icon {
  display: flex;
  align-items: flex-end;
  gap: var(--space-3);
  max-width: 360px;
}

.catalog-direction__icon > :last-child {
  flex: 1;
  min-width: 0;
}

.catalog-direction__artwork {
  flex: 0 0 auto;
  margin-bottom: var(--space-1);
  color: var(--velo-primary);
}

/* The select and the textarea take the look ConsoleCard gives an input: a
   small label and a light border. */
.catalog-direction :deep(.v-select__label),
.catalog-direction :deep(.v-textarea__label) {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.catalog-direction :deep(.v-select__field:not(:focus)),
.catalog-direction :deep(.v-textarea__field:not(:focus)) {
  border-color: var(--velo-border-light);
  font-size: var(--velo-fs-16);
}

.catalog-direction__failed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-error-text);
}

.catalog-direction__note {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
}
</style>
