<!--
  VELO Frontend -- RemoveFromGroupSheet (Master GROUPS P2, PROMPT №591)

  The remove-from-group sheet (i18n:shared.groups.removeTitle) -- CUSTOM
  groups only (removal from the derived students group is
  Block, P3; the Removed segment is Unblock, P3 -- neither is offered here). Three
  modes (VRadioGroup, single choice):

  Domain scope (owner 2026-09-30): groups are the MASTER zone's own CRM --
  a school has none. This sheet never appears in school screens; school
  membership removal is the school zone's own remove-from-school action there.
    current  -- this one group only
    selected -- expands custom-group VChips, multi-select
    all      -- every custom group; note the student falls back to
                the derived students group automatically (the derived group,
                nothing to do)

  "all" has no "list this student's groups" endpoint to call (P1 doesn't
  have one) -- it loops EVERY custom group and calls DELETE on each.
  removeGroupMember is idempotent-safe (a no-op 204 if the student isn't a
  member of a given group), so this reaches the exact same end state as a
  hypothetical dedicated endpoint would, without inventing one.

  T24-25/26/27 (PROMPT №634): smaller title (VBottomSheet's own compactTitle,
  PROMPT №609 -- already existed, just unused here) + hairline-stroke weight
  (the app-wide .velo-text-strong utility) + the student on the shared
  TargetUserCard plinth (was a plain name paragraph) + an explicit cancel
  button (i18n:ui.cancel)
  beside the delete button (i18n:ui.delete) (VBottomSheet's cancelLabel, PROMPT №610 -- its default
  paired-row colours are ALREADY blue-cancel/coral-save, which is exactly
  Rule 2's position-based colour rule; no colour override needed here).

  T24-10 (PROMPT №638): `currentGroupId` widened to optional -- the student
  PROFILE'S own "..." menu (MasterStudentProfileView) opens this same sheet
  with no single-group context to be "current" (the profile isn't scoped to
  any one group the way a member row is). The "current" radio option is
  simply omitted when there is none; "selected" / "all" cover the profile
  case fully. The row usage (MasterGroupDetailView) is untouched -- it still
  always passes a real id, so its default mode ('current') and behaviour are
  byte-identical to before.
-->

<template>
  <VBottomSheet
    :open="open"
    :title="t('shared.groups.removeTitle')"
    compact-title
    title-strong
    :save-label="t('ui.delete')"
    :cancel-label="t('ui.cancel')"
    @save="onSave"
    @close="$emit('close')"
  >
    <TargetUserCard :name="studentName" :avatar-url="avatarUrl" class="remove-from-group__card" />

    <VRadioGroup v-model="mode" :options="modeOptions" />

    <template v-if="mode === 'selected'">
      <!-- The list of groups could not be read: an empty palette would read as
           "no groups" (FE-257). -->
      <LoadErrorState v-if="groupsFailed" @retry="emit('retryGroups')" />
      <div v-else-if="groupsLoading" class="remove-from-group__loading">
        <VLoader size="sm" />
      </div>
      <div v-else class="remove-from-group__chips">
        <VChip
          v-for="g in customGroups"
          :key="g.id"
          class="remove-from-group__chip"
          size="md"
          clickable
          :active="selected.has(g.id)"
          @click="toggle(g.id)"
        >
          {{ g.name }}
        </VChip>
      </div>
    </template>

    <p v-if="mode === 'all'" class="remove-from-group__note">
      {{ t('shared.groups.autoMove') }}
    </p>
  </VBottomSheet>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VBottomSheet, VRadioGroup, VChip, VLoader } from '@/components/ui'
import TargetUserCard from './TargetUserCard.vue'
import LoadErrorState from './LoadErrorState.vue'
import { removeGroupMember } from '@/api/groups'
import { useToast } from '@/composables/useToast'
import { extractApiError } from '@/composables/useApiError'
import type { GroupListItem } from '@/api/groups'

const props = defineProps<{
  open: boolean
  studentId: string
  studentName: string
  avatarUrl?: string | null
  /** The group this sheet was opened from, when there is one -- a member
   *  row always has a real custom group id. T24-10: the student profile's
   *  own menu opens this sheet with no single-group context, so this is
   *  optional; the "current" radio option is omitted when absent. */
  currentGroupId?: string | null
  customGroups: GroupListItem[]
  /** The read of `customGroups` failed: the "selected" mode offers Retry
   *  (`retryGroups`) instead of an empty palette (FE-257). */
  groupsFailed?: boolean
  /** The read of `customGroups` is running: a loader stands in for the palette
   *  (FE-257). */
  groupsLoading?: boolean
}>()

const emit = defineEmits<{ close: []; saved: []; retryGroups: [] }>()

const toast = useToast()

// tz-i18n 2.2b: sheet copy + radio options via shared.groups.*.

const ALL_MODE_OPTIONS = [
  {
    value: 'current',
    get label(): string {
      return t('shared.groups.removeCurrent')
    },
  },
  {
    value: 'selected',
    get label(): string {
      return t('shared.groups.removeSelected')
    },
  },
  {
    value: 'all',
    get label(): string {
      return t('shared.groups.removeAll')
    },
  },
]

// No currentGroupId (profile menu, T24-10) -- drop the "current" option,
// there is no group to call it. Row usage always has an id, so this stays
// the full three-option list there, unchanged.
const modeOptions = computed(() =>
  props.currentGroupId ? ALL_MODE_OPTIONS : ALL_MODE_OPTIONS.filter((o) => o.value !== 'current'),
)

const mode = ref<'current' | 'selected' | 'all'>('current')
const selected = ref<Set<string>>(new Set())

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      mode.value = props.currentGroupId ? 'current' : 'selected'
      selected.value = new Set()
    }
  },
)

function toggle(groupId: string): void {
  const next = new Set(selected.value)
  if (next.has(groupId)) next.delete(groupId)
  else next.add(groupId)
  selected.value = next
}

async function onSave(): Promise<void> {
  try {
    if (mode.value === 'current') {
      // Reachable only when currentGroupId is set: modeOptions omits
      // "current" without it, and the open-watcher above never selects it.
      if (!props.currentGroupId) return
      await removeGroupMember(props.currentGroupId, props.studentId)
    } else if (mode.value === 'selected') {
      if (selected.value.size === 0) {
        toast.error(t('shared.components.pickGroup'))
        return
      }
      await Promise.all(
        Array.from(selected.value).map((groupId) => removeGroupMember(groupId, props.studentId)),
      )
    } else {
      await Promise.all(props.customGroups.map((g) => removeGroupMember(g.id, props.studentId)))
    }
    toast.success(t('shared.components.removed'))
    emit('saved')
    emit('close')
  } catch (e) {
    toast.error(extractApiError(e, t('shared.components.removeFailed')))
  }
}
</script>

<style scoped>
.remove-from-group__card {
  margin-bottom: var(--space-4);
}

.remove-from-group__loading {
  display: flex;
  justify-content: center;
  margin-top: var(--space-3);
}

.remove-from-group__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-3);
}

/* The whole name is read before the delete, so a long one wraps (FE-521). The
   radius is half of a one-line chip (44px), which looks as before; the full
   pill's round ends would cut through the text of a tall one. */
.remove-from-group__chips .remove-from-group__chip {
  max-width: 100%;
  border-radius: var(--velo-radius-22);
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
}

.remove-from-group__note {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: var(--space-3) 0 0;
}
</style>
