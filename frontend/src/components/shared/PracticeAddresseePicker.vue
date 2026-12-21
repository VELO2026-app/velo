<!--
  VELO Frontend -- PracticeAddresseePicker (FE-444, BE-368)

  Who a personal practice (practice_type `one_on_one`) is for: one person out of
  the master's students, with a search over the whole list. Stands where the
  audience picker stands for the other formats; the create and the edit screen
  share it. A second way to name the person (a one-time link) belongs here too,
  beside the list.

  An admin's forms (console, FE-492) pass `read` -- the same page of one
  master's students over the admin's route -- with an `emptyHint` of their own
  and `hideInvite`: the invite link is the master's to send.

  A failed read is an error with Retry, never an empty list; no students at all
  is a hint with the master's invite link.

  `locked` draws the stored person as text and reads nothing: the backend
  refuses a change then, or the reader is not the practice's master (the list
  would be their own students).
-->

<template>
  <div class="pad">
    <template v-if="locked">
      <p class="pad__name" data-testid="addressee-locked-name">
        {{ currentName || t('masterScreens.personal.nobody') }}
      </p>
      <p v-if="lockedHint" class="pad__note">{{ lockedHint }}</p>
    </template>

    <div v-else-if="loading" class="pad__loading">
      <VLoader size="sm" />
    </div>

    <LoadErrorState
      v-else-if="failed"
      :description="t('masterScreens.masterStudents.toast.loadFailed')"
      @retry="load"
    />

    <template v-else-if="students.length === 0 && !model">
      <p class="pad__note">{{ emptyHint ?? t('masterScreens.personal.noStudents') }}</p>
      <StudentInvite v-if="!hideInvite" />
    </template>

    <template v-else>
      <VInput
        v-model="query"
        kind="search"
        :placeholder="t('masterScreens.masterStudents.search.placeholder')"
        :aria-label="t('masterScreens.masterStudents.search.aria')"
      />
      <div v-if="options.length" class="pad__list">
        <VRadioGroup v-model="model" :options="options" />
      </div>
      <p v-if="noHits" class="pad__note">{{ t('common.searchNoHits') }}</p>
      <p v-if="!complete" class="pad__note">
        {{ t('masterScreens.masterCommon.shownOf', { shown: students.length, total }) }}
      </p>
    </template>

    <span v-if="error && !locked" class="pad__error" role="alert">{{ error }}</span>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted, ref, watch } from 'vue'
import { VInput, VLoader, VRadioGroup } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import StudentInvite from '@/components/shared/StudentInvite.vue'
import { getStudents } from '@/api/masters'
import { useAllPages, type PageReader } from '@/composables/useAllPages'
import type { StudentListItem } from '@/api/types'

const props = defineProps<{
  /** Validation-error line of the field. */
  error?: string | undefined
  /** The stored person's name, for a person the list does not hold and for `locked`. */
  currentName?: string | null | undefined
  /** The person cannot be changed here. */
  locked?: boolean | undefined
  /** Why, when the reason is worth saying. */
  lockedHint?: string | undefined
  /**
   * Drop a picked person the whole list does not hold (a draft or a template
   * may name a former student). Create only: on edit the stored person must
   * survive, or the save would remove them.
   */
  dropUnknown?: boolean | undefined
  /** One page of the list; the signed-in master's own students by default. Read once. */
  read?: PageReader<StudentListItem> | undefined
  /** The line of an empty list, when the reader is not the master. */
  emptyHint?: string | undefined
  /** No invite link under an empty list. */
  hideInvite?: boolean | undefined
}>()

/** The picked person's user id; '' while nobody is picked. */
const model = defineModel<string>({ required: true })

const {
  items: students,
  total,
  complete,
  loading,
  failed,
  load,
} = useAllPages<StudentListItem>(props.read ?? getStudents, !props.locked)
onMounted(() => {
  if (!props.locked) void load()
})
// An edit screen learns from the fresh record that the person may be changed after all.
watch(
  () => props.locked,
  (locked) => {
    if (!locked) void load()
  },
)

watch([model, loading], () => {
  if (!props.dropUnknown || !model.value) return
  if (loading.value || failed.value || !complete.value) return
  if (!students.value.some((s) => s.id === model.value)) model.value = ''
})

const query = ref('')
const matches = computed((): StudentListItem[] => {
  const q = query.value.trim().toLowerCase()
  if (!q) return students.value
  return students.value.filter((s) => s.name.toLowerCase().includes(q))
})
const noHits = computed(() => query.value.trim() !== '' && matches.value.length === 0)

// The picked person stays on the list whatever is typed: a search must not hide
// who the practice is about to be for.
const options = computed(() => {
  const rows = matches.value.map((s) => ({ value: s.id, label: s.name }))
  if (!model.value || rows.some((o) => o.value === model.value)) return rows
  const picked = students.value.find((s) => s.id === model.value)
  const label = picked?.name ?? props.currentName
  return label ? [{ value: model.value, label }, ...rows] : rows
})
</script>

<style scoped>
.pad {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3);
}

.pad :deep(.v-input) {
  margin-bottom: 0;
}

.pad__list {
  max-height: 40vh;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.pad__loading {
  display: flex;
  justify-content: center;
  padding: var(--space-2) 0;
}

.pad__name {
  margin: 0;
  font-size: var(--velo-fs-16);
  overflow-wrap: anywhere;
}

.pad__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.4;
}

.pad__error {
  font-size: var(--velo-fs-14);
  color: var(--velo-error);
}
</style>
