<!--
  VELO Frontend -- CatalogTopics (FE-382, BE-314)

  The topics of the instance -- what a client comes to a consultation with --
  as a table in a card: name, order, a switch that hides or shows a topic and
  an edit button; "Add" over it opens a one-line form. A name is one text,
  shown as it is written. A topic is never deleted, only hidden: whoever held
  it keeps it, and it comes back once shown again.

  Data: `GET /admin/topics` (hidden topics included), one Colada entry, in the
  server's order. Every write goes through useTopicsMutation, which refetches
  it. A role that only views the catalog reads it without the controls that
  write.
-->

<template>
  <ConsoleCard
    class="catalog-topics"
    :title="t('console.catalog.topics.title')"
    flush
    data-testid="catalog-topics"
  >
    <template v-if="canManage && !loading && !failed" #header-right>
      <VButton v-if="!adding" variant="outline" size="sm" @click="startAdd">{{
        t('console.catalog.topics.add')
      }}</VButton>
    </template>

    <ConsoleLoading v-if="loading" data-testid="topics-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.catalog.topics.loadFailed')"
      :description="t('common.checkConnection')"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else>
      <ConsoleAddRow
        v-if="canManage && adding"
        v-model="newLabel"
        class="catalog-topics__add"
        :placeholder="t('console.catalog.topics.newPlaceholder')"
        :loading="creating"
        testid="topic-add"
        @submit="addTopic"
        @cancel="cancelAdd"
      />

      <ConsoleTable :columns="columns" :rows="rows" :label="t('console.catalog.topics.label')">
        <template v-if="phone" #head-actions>
          <span class="velo-sr-only">{{ t('console.catalog.topics.actions') }}</span>
        </template>
        <template #cell-label="{ row }">
          <VInput
            v-if="canManage && editingId === row.id"
            v-model="draftLabel"
            :label="t('console.catalog.topics.name')"
            hide-label
            maxlength="100"
            @keydown.enter.prevent="saveEdit(row)"
            @keydown.esc="cancelEdit"
          />
          <span v-else :class="{ 'catalog-topics__off': !row.is_active }">{{ row.label }}</span>
        </template>
        <template #cell-display_order="{ row }">
          <VInput
            v-if="canManage && editingId === row.id"
            v-model="draftOrder"
            :label="t('console.catalog.topics.order')"
            hide-label
            type="number"
            min="0"
            :max="MAX_ORDER"
            step="1"
            :error="orderError"
            @keydown.enter.prevent="saveEdit(row)"
            @keydown.esc="cancelEdit"
          />
          <template v-else>{{ row.display_order }}</template>
        </template>
        <template #cell-is_active="{ row }">
          <VSwitch
            :model-value="row.is_active"
            :disabled="!canManage || busyId === row.id"
            :aria-label="`${t('console.catalog.topics.visible')}: ${row.label}`"
            @update:model-value="setVisible(row, $event)"
          />
        </template>
        <template #cell-actions="{ row }">
          <template v-if="editingId === row.id">
            <button
              type="button"
              class="catalog-topics__icon"
              :aria-label="t('ui.save')"
              :disabled="!editValid || busyId === row.id"
              @click="saveEdit(row)"
            >
              <IconCheck :size="18" />
            </button>
            <button
              type="button"
              class="catalog-topics__icon"
              :aria-label="t('ui.cancel')"
              @click="cancelEdit"
            >
              <IconClose :size="18" />
            </button>
          </template>
          <button
            v-else
            type="button"
            class="catalog-topics__icon"
            :aria-label="t('console.catalog.topics.edit', { name: row.label })"
            @click="startEdit(row)"
          >
            <IconPen :size="18" />
          </button>
        </template>
        <template #empty>{{ t('console.catalog.topics.empty') }}</template>
      </ConsoleTable>
    </template>

    <p class="catalog-topics__note">{{ t('console.catalog.topics.note') }}</p>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState, VInput, VSwitch } from '@/components/ui'
import { IconCheck, IconClose, IconPen } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import ConsoleAddRow from '@/components/console/content/ConsoleAddRow.vue'
import { isWholeNumber, nextDisplayOrder } from '@/utils/console/displayOrder'
import { adminTopicsQuery, onFailedRequest, useTopicsMutation } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { ApiResponseError } from '@/api/client'
import { useToast } from '@/composables/useToast'
import {
  createTopic,
  updateTopic,
  type CreateTopicRequest,
  type UpdateTopicRequest,
} from '@/api/topics'

/** The largest order number the API takes. */
const MAX_ORDER = 10_000

const props = defineProps<{
  /** The viewer may change the catalog. */
  canManage: boolean
  /** The admin on a phone (FE-450): no order column, narrow controls. */
  phone?: boolean
}>()

const toast = useToast()

const catalog = useQuery(adminTopicsQuery)
const { loading, failed } = screenQueryState(catalog)

// A failed refetch over a list shown (after a write, a return to the app) is
// told: the list may lack what was just written.
onFailedRequest(catalog, () => {
  if (catalog.data.value !== undefined) toast.error(t('console.catalog.topics.loadFailed'))
})

function retry(): void {
  void catalog.refetch()
}

const create = useTopicsMutation((body: CreateTopicRequest) => createTopic(body))
const update = useTopicsMutation(({ id, body }: { id: string; body: UpdateTopicRequest }) =>
  updateTopic(id, body),
)

// Spread: ConsoleTable rows are plain records, the API items are interfaces.
const rows = computed(() => (catalog.data.value ?? []).map((topic) => ({ ...topic })))
type TopicRow = (typeof rows.value)[number]

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'label', label: t('console.catalog.topics.name') },
  ...(props.phone
    ? []
    : [
        {
          key: 'display_order',
          label: t('console.catalog.topics.order'),
          width: 110,
          align: 'end' as const,
        },
      ]),
  {
    key: 'is_active',
    label: t('console.catalog.topics.visible'),
    width: props.phone ? 64 : 90,
  },
  ...(props.canManage
    ? [
        {
          key: 'actions',
          label: t('console.catalog.topics.actions'),
          // On a phone: one button, two while a row is edited.
          width: props.phone ? (editingId.value === null ? 44 : 96) : 90,
          align: 'end' as const,
        },
      ]
    : []),
])

/**
 * A refused name is told as such; anything else is the action's own failure.
 * Worded here, not in api/errorMessages.ts: the registry's phrases (errors.json)
 * load at startup for everyone, and only the console reads this one
 * (admin.json). A phrase registered there would win over it in extractApiError.
 */
function failureText(e: unknown, fallback: string): string {
  const taken = e instanceof ApiResponseError && e.code === 'topic_label_taken'
  return extractApiError(e, taken ? t('console.catalog.topics.taken') : fallback)
}

// -- Add -------------------------------------------------------------------
const adding = ref(false)
const newLabel = ref('')
const creating = ref(false)

function startAdd(): void {
  newLabel.value = ''
  adding.value = true
}
function cancelAdd(): void {
  adding.value = false
}

async function addTopic(): Promise<void> {
  const label = newLabel.value.trim()
  if (label === '' || creating.value) return
  creating.value = true
  try {
    // A new topic goes last (the API's default order, 0, would put it first).
    const order = nextDisplayOrder(rows.value.map((r) => r.display_order))
    await create.mutateAsync({ label, display_order: Math.min(order, MAX_ORDER) })
    adding.value = false
    toast.success(t('console.catalog.topics.added'))
  } catch (e) {
    toast.error(failureText(e, t('console.catalog.topics.addFailed')))
  } finally {
    creating.value = false
  }
}

// -- Edit (name and order) -------------------------------------------------
const editingId = ref<string | null>(null)
const draftLabel = ref('')
const draftOrder = ref('')
// One write at a time: a switch and an edit of a row never overlap.
const busyId = ref<string | null>(null)

const editValid = computed(() => draftLabel.value.trim() !== '')

// -- The order's bounds (FE-550): said at the field on a save, not on a blur,
// which would move the save button from under the pointer --
const orderError = ref('')
/** The API's bounds; an order nobody changed is not sent, so it is not judged. */
function orderFits(row: TopicRow): boolean {
  const text = draftOrder.value
  if (text === String(row.display_order)) return true
  return isWholeNumber(text) && Number(text) >= 0 && Number(text) <= MAX_ORDER
}
watch(draftOrder, () => {
  const row = rows.value.find((r) => r.id === editingId.value)
  if (row && orderFits(row)) orderError.value = ''
})

function startEdit(row: TopicRow): void {
  editingId.value = row.id
  draftLabel.value = row.label
  draftOrder.value = String(row.display_order)
  orderError.value = ''
}
function cancelEdit(): void {
  editingId.value = null
}

async function saveEdit(row: TopicRow): Promise<void> {
  if (!editValid.value || busyId.value !== null) return
  if (!orderFits(row)) {
    orderError.value = t('console.companies.limit.badCount', { max: MAX_ORDER })
    return
  }
  const label = draftLabel.value.trim()
  const order = Number(draftOrder.value)
  // Only what changed goes to the PATCH; nothing changed -- nothing is sent.
  const body: UpdateTopicRequest = {}
  if (label !== row.label) body.label = label
  if (order !== row.display_order) body.display_order = order
  if (Object.keys(body).length === 0) {
    editingId.value = null
    return
  }
  busyId.value = row.id
  try {
    await update.mutateAsync({ id: row.id, body })
    editingId.value = null
    toast.success(t('ui.saved'))
  } catch (e) {
    toast.error(failureText(e, t('console.catalog.saveFailed')))
  } finally {
    busyId.value = null
  }
}

// -- Visibility ------------------------------------------------------------
async function setVisible(row: TopicRow, active: boolean): Promise<void> {
  if (busyId.value !== null) return
  busyId.value = row.id
  try {
    await update.mutateAsync({ id: row.id, body: { is_active: active } })
  } catch (e) {
    toast.error(extractApiError(e, t('console.catalog.statusChangeFailed')))
  } finally {
    busyId.value = null
  }
}
</script>

<style scoped>
.catalog-topics__add {
  padding: var(--space-2) var(--space-3);
}

.catalog-topics :deep(.console-table__cell > .v-input) {
  flex: 1;
  min-width: 0;
  margin-bottom: 0;
}

.catalog-topics__off {
  color: var(--velo-text-secondary);
}

.catalog-topics__note {
  margin: 0;
  padding: 0 var(--space-3) var(--space-2);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}

.catalog-topics__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--velo-primary);
  cursor: pointer;
}

.catalog-topics__icon:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.catalog-topics__icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.catalog-topics__icon:hover:not(:disabled) {
  background: var(--velo-bg-subtle);
}
</style>
