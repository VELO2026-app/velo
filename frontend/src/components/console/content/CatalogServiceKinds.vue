<!--
  VELO Frontend -- CatalogServiceKinds (FE-396, BE-318)

  The service-kind catalog of the instance as a table in a card: name, order,
  billing, a switch that retires or brings back a kind and an edit button; "Add"
  over it opens a one-line form. A service kind is how a session is sold (a
  consultation, a webinar, a group therapy, a training); a practice carries
  one, and the report of revenue by kind reads it. A kind is never deleted,
  only switched off: practices and the outcomes of their sessions keep the
  value. While at least one kind is on, a master must pick one for a new
  practice; with none on, the practice form has no such field.

  Billing (BE-323, `billed_per_event`): a company event of a flagged kind is
  billed as a whole instead of per participant. The flag is set when a kind is
  added, and edited only while no practice holds the kind. The catalog does not
  say which kinds are held, so the screen learns it from the PATCH refusal (409
  `service_kind_in_use`) and locks the checkbox of that kind.

  Data: `GET /admin/service-kinds` (retired kinds included), one Colada entry.
  Every write goes through useServiceKindsMutation, which refetches it and
  refreshes the active kinds the practice forms read. A role that only views
  the catalog (FE-370) reads it without the controls that write.
-->

<template>
  <ConsoleCard
    class="catalog-service-kinds"
    :title="t('console.catalog.serviceKinds.title')"
    flush
    data-testid="catalog-service-kinds"
  >
    <template v-if="canManage && !loading && !failed" #header-right>
      <VButton v-if="!adding" variant="outline" size="sm" @click="startAdd">{{
        t('console.catalog.serviceKinds.add')
      }}</VButton>
    </template>

    <ConsoleLoading v-if="loading" data-testid="service-kinds-loading" />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.catalog.serviceKinds.loadFailed')"
      :description="t('common.checkConnection')"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <template v-else>
      <ConsoleAddRow
        v-if="canManage && adding"
        v-model="newLabel"
        class="catalog-service-kinds__add"
        :placeholder="t('console.catalog.serviceKinds.newPlaceholder')"
        :loading="creating"
        testid="service-kind-add"
        @submit="addKind"
        @cancel="cancelAdd"
      >
        <VCheckbox
          v-model="newPerEvent"
          size="sm"
          :label="t('console.catalog.serviceKinds.addPerEvent')"
        />
      </ConsoleAddRow>

      <ConsoleTable
        :columns="columns"
        :rows="rows"
        :label="t('console.catalog.serviceKinds.label')"
      >
        <template v-if="phone" #head-actions>
          <span class="velo-sr-only">{{ t('console.catalog.serviceKinds.actions') }}</span>
        </template>
        <template #cell-label="{ row }">
          <div class="catalog-service-kinds__name">
            <VInput
              v-if="canManage && editingId === row.id"
              v-model="draftLabel"
              :label="t('console.catalog.serviceKinds.name')"
              hide-label
              maxlength="100"
              @keydown.enter.prevent="saveEdit(row)"
              @keydown.esc="cancelEdit"
            />
            <span v-else :class="{ 'catalog-service-kinds__off': !row.is_active }">{{
              row.label
            }}</span>
            <ServiceKindBilling
              v-if="phone"
              class="catalog-service-kinds__under"
              :editing="canManage && editingId === row.id"
              :per-event="editingId === row.id ? billingDraft(row) : row.billed_per_event"
              :held="heldIds.has(row.id)"
              @update="draftPerEvent = $event"
            />
          </div>
        </template>
        <template #cell-display_order="{ row }">
          <VInput
            v-if="canManage && editingId === row.id"
            v-model="draftOrder"
            :label="t('console.catalog.serviceKinds.order')"
            hide-label
            type="number"
            step="1"
            @keydown.enter.prevent="saveEdit(row)"
            @keydown.esc="cancelEdit"
          />
          <template v-else>{{ row.display_order }}</template>
        </template>
        <template #cell-billed_per_event="{ row }">
          <ServiceKindBilling
            :editing="canManage && editingId === row.id"
            :per-event="editingId === row.id ? billingDraft(row) : row.billed_per_event"
            :held="heldIds.has(row.id)"
            @update="draftPerEvent = $event"
          />
        </template>
        <template #cell-is_active="{ row }">
          <VSwitch
            :model-value="row.is_active"
            :disabled="!canManage || busyId === row.id"
            :aria-label="`${t('console.catalog.serviceKinds.visible')}: ${row.label}`"
            @update:model-value="setActive(row, $event)"
          />
        </template>
        <template #cell-actions="{ row }">
          <template v-if="editingId === row.id">
            <button
              type="button"
              class="catalog-service-kinds__icon"
              :aria-label="t('ui.save')"
              :disabled="!editValid || busyId === row.id"
              @click="saveEdit(row)"
            >
              <IconCheck :size="18" />
            </button>
            <button
              type="button"
              class="catalog-service-kinds__icon"
              :aria-label="t('ui.cancel')"
              @click="cancelEdit"
            >
              <IconClose :size="18" />
            </button>
          </template>
          <button
            v-else
            type="button"
            class="catalog-service-kinds__icon"
            :aria-label="t('console.catalog.serviceKinds.edit', { name: row.label })"
            @click="startEdit(row)"
          >
            <IconPen :size="18" />
          </button>
        </template>
        <template #empty>{{ t('console.catalog.serviceKinds.empty') }}</template>
      </ConsoleTable>
    </template>

    <p class="catalog-service-kinds__note">{{ t('console.catalog.serviceKinds.note') }}</p>
    <p class="catalog-service-kinds__note">{{ t('console.catalog.serviceKinds.billingNote') }}</p>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VCheckbox, VEmptyState, VInput, VSwitch } from '@/components/ui'
import { IconCheck, IconClose, IconPen } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import ConsoleAddRow from '@/components/console/content/ConsoleAddRow.vue'
import ServiceKindBilling from '@/components/console/content/ServiceKindBilling.vue'
import { isWholeNumber, nextDisplayOrder } from '@/utils/console/displayOrder'
import { createCatalogAdd } from '@/utils/console/taxonomySlug'
import {
  adminServiceKindsQuery,
  onFailedRequest,
  useServiceKindsMutation,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { ApiResponseError } from '@/api/client'
import { useToast } from '@/composables/useToast'
import {
  createServiceKind,
  getAdminServiceKinds,
  updateServiceKind,
  type CreateServiceKindRequest,
  type UpdateServiceKindRequest,
} from '@/api/serviceKinds'

const props = defineProps<{
  /** The viewer may change the catalog. */
  canManage: boolean
  /** The admin on a phone (FE-450): no order column, the billing under the name. */
  phone?: boolean
}>()

const toast = useToast()

const catalog = useQuery(adminServiceKindsQuery)
const { loading, failed } = screenQueryState(catalog)

// A failed refetch over a catalog shown (after a write, a return to the app) is
// told: the list may lack what was just written.
onFailedRequest(catalog, () => {
  if (catalog.data.value !== undefined) toast.error(t('console.catalog.serviceKinds.loadFailed'))
})

function retry(): void {
  void catalog.refetch()
}

// One slug per typed name and billing: a retry after a lost answer is refused,
// not a second kind (FE-255).
const addOnce = createCatalogAdd()
const create = useServiceKindsMutation((body: Omit<CreateServiceKindRequest, 'value'>) =>
  addOnce({
    parts: [body.label, String(body.billed_per_event ?? false)],
    create: (value) => createServiceKind({ ...body, value }),
    list: async () => (await getAdminServiceKinds()).service_kinds,
  }),
)
const update = useServiceKindsMutation(
  ({ id, body }: { id: string; body: UpdateServiceKindRequest }) => updateServiceKind(id, body),
)

// Spread: ConsoleTable rows are plain records, the API items are interfaces.
const rows = computed(() => (catalog.data.value ?? []).map((kind) => ({ ...kind })))
type KindRow = (typeof rows.value)[number]

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'label', label: t('console.catalog.serviceKinds.name') },
  ...(props.phone
    ? []
    : [
        {
          key: 'display_order',
          label: t('console.catalog.serviceKinds.order'),
          width: 80,
          align: 'end' as const,
        },
        {
          key: 'billed_per_event',
          label: t('console.catalog.serviceKinds.billing'),
          width: 165,
        },
      ]),
  {
    key: 'is_active',
    label: t('console.catalog.serviceKinds.visible'),
    width: props.phone ? 64 : 80,
  },
  ...(props.canManage
    ? [
        {
          key: 'actions',
          label: t('console.catalog.serviceKinds.actions'),
          // On a phone: one button, two while a row is edited.
          width: props.phone ? (editingId.value === null ? 44 : 96) : 90,
          align: 'end' as const,
        },
      ]
    : []),
])

// -- Add -------------------------------------------------------------------
const adding = ref(false)
const newLabel = ref('')
const newPerEvent = ref(false)
const creating = ref(false)

function startAdd(): void {
  newLabel.value = ''
  newPerEvent.value = false
  adding.value = true
}
function cancelAdd(): void {
  adding.value = false
}

async function addKind(): Promise<void> {
  const label = newLabel.value.trim()
  if (label === '' || creating.value) return
  creating.value = true
  try {
    await create.mutateAsync({
      label,
      // A new kind goes last (the API's default order, 0, would put it first).
      display_order: nextDisplayOrder(rows.value.map((r) => r.display_order)),
      billed_per_event: newPerEvent.value,
    })
    adding.value = false
    toast.success(t('console.catalog.serviceKinds.added'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.catalog.serviceKinds.addFailed')))
  } finally {
    creating.value = false
  }
}

// -- Edit (name, order and billing) ----------------------------------------
const editingId = ref<string | null>(null)
const draftLabel = ref('')
const draftOrder = ref('')
// Null until the checkbox is clicked: an untouched flag follows the catalog
// (a background refetch may change it) and is never sent.
const draftPerEvent = ref<boolean | null>(null)
// The kinds the server refused to re-bill: a practice holds them.
const heldIds = ref(new Set<string>())
// One write at a time per kind: a switch and an edit of a row never overlap.
const busyId = ref<string | null>(null)

const editValid = computed(() => draftLabel.value.trim() !== '' && isWholeNumber(draftOrder.value))

function startEdit(row: KindRow): void {
  editingId.value = row.id
  draftLabel.value = row.label
  draftOrder.value = String(row.display_order)
  draftPerEvent.value = null
}
function cancelEdit(): void {
  editingId.value = null
}

/** The flag the edit row shows and saves: a held kind keeps the stored one. */
function billingDraft(row: KindRow): boolean {
  if (heldIds.value.has(row.id)) return row.billed_per_event
  return draftPerEvent.value ?? row.billed_per_event
}

async function saveEdit(row: KindRow): Promise<void> {
  if (!editValid.value || busyId.value !== null) return
  const label = draftLabel.value.trim()
  const order = Number(draftOrder.value)
  // Only what changed goes to the PATCH; nothing changed -- nothing is sent.
  const body: UpdateServiceKindRequest = {}
  if (label !== row.label) body.label = label
  if (order !== row.display_order) body.display_order = order
  const perEvent = billingDraft(row)
  if (perEvent !== row.billed_per_event) body.billed_per_event = perEvent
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
    // The refusal drops the whole PATCH: the row stays open with the typed name
    // and order, the checkbox goes back to the stored flag and locks.
    if (e instanceof ApiResponseError && e.code === 'service_kind_in_use') {
      heldIds.value.add(row.id)
    }
    toast.error(extractApiError(e, t('console.catalog.saveFailed')))
  } finally {
    busyId.value = null
  }
}

// -- On / off --------------------------------------------------------------
async function setActive(row: KindRow, active: boolean): Promise<void> {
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
.catalog-service-kinds__add {
  padding: var(--space-2) var(--space-3);
}

.catalog-service-kinds :deep(.console-table__cell > .v-input) {
  flex: 1;
  min-width: 0;
  margin-bottom: 0;
}

.catalog-service-kinds__off {
  color: var(--velo-text-secondary);
}

.catalog-service-kinds__name {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
}

.catalog-service-kinds__name > .v-input {
  width: 100%;
  margin-bottom: 0;
}

.catalog-service-kinds__under {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.catalog-service-kinds__note {
  margin: 0;
  padding: 0 var(--space-3) var(--space-2);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}

.catalog-service-kinds__icon {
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

.catalog-service-kinds__icon:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.catalog-service-kinds__icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.catalog-service-kinds__icon:hover:not(:disabled) {
  background: var(--velo-bg-subtle);
}
</style>
