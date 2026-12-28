<!--
  VELO Frontend -- CatalogDirectionPanel (FE-262, slice 3)

  The open direction of the catalog: its name, order and description in a form
  with a Save button, a visibility switch (a hidden direction is not offered to masters;
  nothing is deleted) and its styles (CatalogStyles). The screen keys this
  component by the direction id, so a new selection starts with fresh drafts.
  Without `canManage` the fields and the switch are off and there is no Save.
  The API's `description` is the admins' internal note: the form names it so,
  and no participant screen shows it (FE-541, PM-63).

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

    <VTextarea
      v-model="description"
      :label="t('console.catalog.extras.description')"
      :disabled="!canManage"
      :rows="3"
      maxlength="500"
    />

    <CatalogStyles :can-manage="canManage" :direction="direction" :phone="phone" />

    <p class="catalog-direction__note">{{ t('console.catalog.note') }}</p>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VButton, VInput, VSwitch, VTextarea } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import CatalogStyles from '@/components/console/content/CatalogStyles.vue'
import { isWholeNumber } from '@/utils/console/displayOrder'
import { useTaxonomyMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { directionDisplayLabel } from '@/utils/practiceOptions'
import {
  updateTaxonomyDirection,
  type AdminTaxonomyDirectionItem,
  type UpdateDirectionRequest,
} from '@/api/taxonomy'

const props = withDefaults(
  defineProps<{
    /** The viewer may change the catalog. */
    canManage: boolean
    /** The direction to show and edit. */
    direction: AdminTaxonomyDirectionItem
    /** The admin on a phone (FE-450): the order is a computer's to change. */
    phone?: boolean
  }>(),
  { phone: false },
)

const toast = useToast()

const updateDirection = useTaxonomyMutation(
  ({ id, body }: { id: string; body: UpdateDirectionRequest }) => updateTaxonomyDirection(id, body),
)

// The card's title is the name the app shows (the live locale); the NAME field
// below edits the stored label, the catalog's canon.
const title = computed(() => directionDisplayLabel(props.direction.value, props.direction.label))

const draftLabel = ref(props.direction.label)
const draftOrder = ref(String(props.direction.display_order))
// The description follows the answer until it is edited (a null draft): a
// refetch may bring another admin's text, and Save must not undo it.
const draftDescription = ref<string | null>(null)
const description = computed({
  get: () => draftDescription.value ?? props.direction.description,
  set: (value: string) => (draftDescription.value = value),
})
// Typed back to what the answer says: no edit any more, the field follows again.
watch(
  () => draftDescription.value === props.direction.description,
  (same) => {
    if (same) draftDescription.value = null
  },
)
const descriptionChanged = computed(
  () =>
    draftDescription.value !== null &&
    draftDescription.value.trim() !== props.direction.description,
)

const label = computed(() => draftLabel.value.trim())
const order = computed(() => Number(draftOrder.value))
const orderValid = computed(() => isWholeNumber(draftOrder.value))

const dirty = computed(
  () =>
    label.value !== props.direction.label ||
    order.value !== props.direction.display_order ||
    descriptionChanged.value,
)

const saving = ref(false)
const canSave = computed(
  () => label.value !== '' && orderValid.value && dirty.value && !saving.value,
)

async function save(): Promise<void> {
  if (!canSave.value) return
  // Only what changed goes to the PATCH.
  const body: UpdateDirectionRequest = {}
  if (label.value !== props.direction.label) body.label = label.value
  if (order.value !== props.direction.display_order) body.display_order = order.value
  if (descriptionChanged.value) body.description = description.value.trim()
  saving.value = true
  try {
    await updateDirection.mutateAsync({ id: props.direction.id, body })
    // Saved and read again: the field follows the answer once more, unless it
    // was typed in while the request ran.
    if (draftDescription.value?.trim() === body.description) draftDescription.value = null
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

/* The textarea takes the look ConsoleCard gives an input: a small label and a
   light border. */
.catalog-direction :deep(.v-textarea__label) {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.catalog-direction :deep(.v-textarea__field:not(:focus)) {
  border-color: var(--velo-border-light);
  font-size: var(--velo-fs-16);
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
