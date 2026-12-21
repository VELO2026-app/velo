<!--
  VELO Frontend -- MasterTopicsCard (FE-382, BE-314)

  The topics a master works with, on their card in the console: one row, edited
  in place. A card of its own, beside the profile's.

  The detail carries the ids of every topic held, the hidden ones too; the
  names come from the list (`GET /admin/topics`). The editor offers the shown
  topics only, and the PATCH sends that part: the server keeps the hidden ones
  held. Whether an empty choice is allowed is the server's to say
  (`topics_required`, the instance setting).

  An instance with no topics has nothing to show here: the card is absent.
-->

<template>
  <ConsoleCard v-if="present" data-testid="master-topics">
    <VEmptyState
      v-if="failed"
      icon="warning"
      :title="t('console.masters.topics.loadFailed')"
      :description="t('common.checkConnection')"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <ConsoleFieldRow
      v-else
      :label="t('console.masters.topics.title')"
      :edit-label="t('console.masters.topics.edit')"
      :editing="editing"
      :saving="saving"
      :error="error"
      :readonly="readonly"
      @start="start"
      @cancel="cancel"
      @save="save"
    >
      <template #edit>
        <div v-if="shown.length" class="master-topics__chips">
          <VChip
            v-for="topic in shown"
            :key="topic.id"
            size="md"
            clickable
            :active="draft.includes(topic.id)"
            @click="toggle(topic.id)"
          >
            {{ topic.label }}
          </VChip>
        </div>
        <p v-else class="master-topics__muted">{{ t('console.masters.topics.noneShown') }}</p>
        <p v-if="hiddenHeld.length" class="master-topics__muted">
          {{
            t('console.masters.topics.kept', {
              names: hiddenHeld.map((topic) => topic.label).join(', '),
            })
          }}
        </p>
      </template>
      <div v-if="held.length" class="master-topics__chips">
        <ConsoleBadge
          v-for="topic in held"
          :key="topic.id"
          :tone="topic.is_active ? 'info' : 'muted'"
        >
          {{
            topic.is_active
              ? topic.label
              : t('console.masters.topics.hidden', { name: topic.label })
          }}
        </ConsoleBadge>
      </div>
      <span v-else class="master-topics__muted">{{ DASH }}</span>
    </ConsoleFieldRow>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VChip, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleFieldRow from '@/components/console/people/ConsoleFieldRow.vue'
import { DASH } from '@/components/console/people/peopleTable'
import { editMasterProfile } from '@/api/admin'
import type { AdminMasterDetail } from '@/api/admin'
import {
  adminTopicsQuery,
  onFailedRequest,
  patchAdminMaster,
  useAdminMutation,
} from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The master as the detail endpoint answered. */
  master: AdminMasterDetail
  /** Show the topics without the editor (a role that only views, a phone). */
  readonly?: boolean
}>()

const toast = useToast()
const queryCache = useQueryCache()

const list = useQuery(adminTopicsQuery)
const { failed } = screenQueryState(list)
onFailedRequest(list, () => {
  if (list.data.value !== undefined) toast.error(t('console.masters.topics.loadFailed'))
})

function retry(): void {
  void list.refetch()
}

const topics = computed(() => list.data.value ?? [])
const shown = computed(() => topics.value.filter((topic) => topic.is_active))
// In the list's order, whatever the order the profile stores.
const held = computed(() =>
  topics.value.filter((topic) => props.master.topic_ids.includes(topic.id)),
)
const hiddenHeld = computed(() => held.value.filter((topic) => !topic.is_active))
// Nothing until the list answered: an instance without topics shows no card.
const present = computed(() => failed.value || topics.value.length > 0)

// -- The editor --
const editing = ref(false)
const saving = ref(false)
const error = ref('')
// Every id held, hidden ones included: a topic shown again while the editor is
// open comes up chosen, and is not dropped by the save.
const draft = ref<string[]>([])

function start(): void {
  draft.value = [...props.master.topic_ids]
  error.value = ''
  editing.value = true
}

function cancel(): void {
  if (saving.value) return
  editing.value = false
}

function toggle(id: string): void {
  draft.value = draft.value.includes(id)
    ? draft.value.filter((other) => other !== id)
    : [...draft.value, id]
}

// The PATCH takes the shown part; the held detail gets the hidden ones back.
const saveMutation = useAdminMutation(
  'editMasterFields',
  ({ sent }: { sent: string[]; kept: string[] }) =>
    editMasterProfile(props.master.id, { topic_ids: sent }),
  {
    write: (_res, { sent, kept }) =>
      patchAdminMaster(queryCache, props.master.id, { topic_ids: [...sent, ...kept] }),
    waitForRefetch: false,
  },
)

/** The server's refusals of a choice; anything else is a failed save. */
function refusalText(e: unknown): string {
  const code = e instanceof ApiResponseError ? e.code : undefined
  if (code === 'topics_required') return t('console.masters.topics.required')
  if (code === 'topic_unavailable') return t('console.masters.topics.unavailable')
  return t('console.masters.topics.saveFailed')
}

async function save(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = ''
  const sent = shown.value.map((topic) => topic.id).filter((id) => draft.value.includes(id))
  const kept = hiddenHeld.value.map((topic) => topic.id)
  try {
    await saveMutation.mutateAsync({ sent, kept })
    editing.value = false
    toast.success(t('ui.saved'))
  } catch (e) {
    error.value = extractApiError(e, refusalText(e))
    // A topic was hidden under the editor: read the list, so its chip goes.
    if (e instanceof ApiResponseError && e.code === 'topic_unavailable') void list.refetch()
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.master-topics__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.master-topics__muted {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
