<!--
  VELO Frontend -- CalendarFilterModal (Calendar iteration, F-8)

  Filter modal for the Calendar feed. Groups (per Figma 22_Calendar filter):
    - Topic (i18n:filters.topic)           -- All + multi-select chips (FE-383):
                                              what the client comes with, only
                                              where the instance asks masters
                                              for topics; at most 20 at once
    - Direction (i18n:filters.direction)   -- SINGLE-select chips (incl. the
                                              All chip, i18n:common.all)
    - Style (i18n:filters.style)           -- MULTI-select chips, shown ONLY
                                              when the current direction has
                                              styles
    - Difficulty (i18n:filters.difficulty) -- All + multi-select chips
    - Duration (i18n:filters.duration)     -- All + single-select chips
                                              (duration_bucket)
    - Time of day (i18n:filters.timeOfDay) -- All + single-select chips
                                              (time_of_day)
    - Language (i18n:filters.language)     -- All + multi-select chips (FE-482):
                                              the instance's practice languages,
                                              named in the interface language
    - Gender (i18n:filters.gender)         -- All + single-select chips (FE-488):
                                              the psychologist's gender, only
                                              where the instance shows genders
                                              (master_gender_enabled)

  F-8 (2026-05-29):
    1. No apply button (i18n:filters.apply) — every chip click immediately
       emits `apply`. Modal stays open; user closes via the X (VModal close
       emit) when done.
    2. Style switched from VSelect dropdown to multi-select chips (same UX
       as direction/difficulty). Requires backend B-4 (style: list[str]).
    3. Reset (i18n:common.reset) clears all axes (also emits apply via the
       auto-apply path).

  Why direction is single-select (2026-05-28): styles are
  direction-conditional, so showing a meaningful style picker requires knowing
  the single direction. CalendarFacetFilters.direction stays an array for
  backend compatibility — we just always send 0 or 1 element.

  FE-374: direction and style chips are the server catalog
  (composables/queries/taxonomy) and nothing else. The modal mounts with
  CalendarView (no v-if there), so the catalog is usually in before the funnel
  is tapped. A filter that is already on stays on show as a chip even when the
  catalog no longer lists it, so it can be seen and cleared.

  Usage:
    <CalendarFilterModal
      :open="showFilter"
      :filters="store.filters"
      @apply="store.applyFilters"
      @close="showFilter = false"
    />
-->

<template>
  <VModal :open="open" @close="$emit('close')">
    <div class="cal-filter">
      <h2 class="cal-filter__heading">{{ t('filters.title') }}</h2>

      <!-- Topic (multi-select, FE-383): first, a client looks for help with
           something before a method. -->
      <section v-if="topicsShown" class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.topic') }}</h3>
        <VLoader v-if="topicsLoading" size="sm" />
        <LoadErrorState v-else-if="topicsFailed" @retry="reloadTopics" />
        <div v-else class="cal-filter__chips cal-filter__chips--topics">
          <VChip size="md" clickable :active="draft.topic.length === 0" @click="clearTopic">
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="topic in topicList"
            :key="topic.id"
            size="md"
            clickable
            :active="draft.topic.includes(topic.id)"
            @click="toggleTopic(topic.id)"
          >
            {{ topic.label }}
          </VChip>
        </div>
        <p v-if="draft.topic.length >= TOPIC_FILTER_MAX" class="cal-filter__note">
          {{ t('filters.topicLimit', { max: TOPIC_FILTER_MAX }) }}
        </p>
      </section>

      <!-- Practice direction (single-select) -->
      <section class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.direction') }}</h3>
        <div class="cal-filter__chips">
          <VChip
            size="md"
            clickable
            :active="selectedDirection === undefined"
            @click="clearDirection"
          >
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in directionChips"
            :key="opt.value"
            size="md"
            clickable
            :active="selectedDirection === opt.value"
            @click="setDirection(opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
        <VLoader v-if="catalogLoading" size="sm" />
        <LoadErrorState v-else-if="catalogFailed" @retry="reloadCatalog" />
        <p v-else-if="catalog && catalog.directions.length === 0" class="cal-filter__note">
          {{ t('practice.taxonomy.catalogEmpty') }}
        </p>
      </section>

      <!-- Practice style (direction-dependent multi-select chips) -->
      <section v-if="styleChips.length > 0" class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.style') }}</h3>
        <div class="cal-filter__chips">
          <VChip size="md" clickable :active="draft.style.length === 0" @click="clearStyle">
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in styleChips"
            :key="opt.value"
            size="md"
            clickable
            :active="draft.style.includes(opt.value)"
            @click="toggleStyle(opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
      </section>

      <!-- Difficulty -->
      <section v-if="difficultyShown" class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.difficulty') }}</h3>
        <div class="cal-filter__chips">
          <VChip
            size="md"
            clickable
            :active="draft.difficulty.length === 0"
            @click="clearDifficulty"
          >
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in DIFFICULTY_CHIPS"
            :key="opt.value"
            size="md"
            clickable
            :active="draft.difficulty.includes(opt.value)"
            @click="toggleDifficulty(opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
      </section>

      <!-- Duration (single-select) -->
      <section class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.duration') }}</h3>
        <div class="cal-filter__chips">
          <VChip
            size="md"
            clickable
            :active="draft.duration_bucket === undefined"
            @click="clearSingle('duration_bucket')"
          >
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in DURATION_CHIPS"
            :key="opt.value"
            size="md"
            clickable
            :active="draft.duration_bucket === opt.value"
            @click="toggleSingle('duration_bucket', opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
      </section>

      <!-- Time of day (single-select) -->
      <section class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.timeOfDay') }}</h3>
        <div class="cal-filter__chips">
          <VChip
            size="md"
            clickable
            :active="draft.time_of_day === undefined"
            @click="clearSingle('time_of_day')"
          >
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in TIME_CHIPS"
            :key="opt.value"
            size="md"
            clickable
            :active="draft.time_of_day === opt.value"
            @click="toggleSingle('time_of_day', opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
      </section>

      <!-- Language (multi-select, FE-482) -->
      <section class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.language') }}</h3>
        <div class="cal-filter__chips">
          <VChip size="md" clickable :active="draft.language.length === 0" @click="clearLanguage">
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="opt in languageChips"
            :key="opt.value"
            size="md"
            clickable
            :active="draft.language.includes(opt.value)"
            @click="toggleLanguage(opt.value)"
          >
            {{ opt.label }}
          </VChip>
        </div>
      </section>

      <!-- Psychologist's gender (single-select, FE-488) -->
      <section v-if="settings.master_gender_enabled" class="cal-filter__group">
        <h3 class="cal-filter__label">{{ t('filters.gender') }}</h3>
        <div class="cal-filter__chips">
          <VChip
            size="md"
            clickable
            :active="draft.gender === undefined"
            @click="clearSingle('gender')"
          >
            {{ t('common.all') }}
          </VChip>
          <VChip
            v-for="value in GENDERS"
            :key="value"
            size="md"
            clickable
            :active="draft.gender === value"
            @click="toggleSingle('gender', value)"
          >
            {{ t(`filters.genderChips.${value}`) }}
          </VChip>
        </div>
      </section>

      <!-- F-8: Only the reset button (i18n:common.reset). The apply button
           was removed — every chip tap already emits apply. Closing the
           modal = the X in the VModal header. -->
      <div class="cal-filter__actions">
        <VButton variant="secondary" block @click="onReset">{{ t('common.reset') }}</VButton>
      </div>
    </div>
  </VModal>
</template>

<script setup lang="ts">
import { isDifficultyShown } from '@/utils/sessionDifficulty'
import { t } from '@/locales'
import { reactive, watch, computed } from 'vue'
import { VModal, VButton, VChip, VLoader } from '@/components/ui'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { useTaxonomyCatalog } from '@/composables/queries/taxonomy'
import { useTopics } from '@/composables/queries/topics'
import { useAppSettings } from '@/composables/queries/appSettings'
import { DIFFICULTY_LABEL, TIME_OF_DAY_LABEL, durationBucketLabel } from '@/utils/displayHelpers'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { catalogDirectionOptions, catalogStylesForDirection } from '@/utils/practiceOptions'
import { directionLabel, resolveStyleLabel } from '@/utils/methodTaxonomy'
import { LANGUAGES, practiceLanguageName } from '@/utils/languages'
import type { CalendarFacetFilters } from '@/stores/calendar'
import type { PracticeDifficulty, DurationBucket, TimeOfDay, MasterGender } from '@/api/types'

// tz-i18n 2.2a: heading/section labels/all-chips/reset via filters.*/common.*.

const props = defineProps<{
  open: boolean
  filters: CalendarFacetFilters
}>()

const emit = defineEmits<{
  apply: [filters: CalendarFacetFilters]
  close: []
}>()

// -- Chip option lists (label + value), values match the backend literals --
// direction / style: the server catalog, see the header comment.
const {
  catalog,
  loading: catalogLoading,
  failed: catalogFailed,
  reload: reloadCatalog,
} = useTaxonomyCatalog()

// Topic: the instance's list, where it asks masters for them (FE-383). The
// server takes at most this many in one request (BE-314).
const TOPIC_FILTER_MAX = 20
const {
  shown: topicsShown,
  list: topicList,
  loading: topicsLoading,
  failed: topicsFailed,
  reload: reloadTopics,
} = useTopics()

const difficultyShown = isDifficultyShown()

const DIFFICULTY_CHIPS: { value: PracticeDifficulty; label: string }[] = (
  ['beginner', 'medium', 'high'] satisfies PracticeDifficulty[]
).map((v) => ({ value: v, label: DIFFICULTY_LABEL[v] }))

// Duration labels are LOCAL here (the filter mock's own wording:
// i18n:filters.durationChips.short / i18n:filters.durationChips.long).
// The global DURATION_BUCKET_LABEL is left untouched so other surfaces
// (cards / detail) keep their wording. Labels resolve at ACCESS time
// (getters) -- tz-i18n 1.1.
// Where the instance's "long practice" starts is its setting (FE-436): the
// mock's wording holds at the start value, another threshold names its minutes.
const settings = useAppSettings()
const DURATION_CHIPS = computed((): { value: DurationBucket; label: string }[] => {
  const long = settings.value.practice_duration_long_min_minutes
  const mock = long === APP_SETTINGS_START.practice_duration_long_min_minutes
  return [
    {
      value: 'short',
      label: mock ? t('filters.durationChips.short') : durationBucketLabel('short', long),
    },
    {
      value: 'long',
      label: mock ? t('filters.durationChips.long') : durationBucketLabel('long', long),
    },
  ]
})

const TIME_CHIPS: { value: TimeOfDay; label: string }[] = (
  ['morning', 'day', 'evening', 'night'] satisfies TimeOfDay[]
).map((v) => ({ value: v, label: TIME_OF_DAY_LABEL[v] }))

// Language: the instance's practice languages in the order it offers them
// (the default language first, FE-458). The value is the stored endonym -- what
// the backend matches against the masters' profiles; the chip prints the
// language's name in the interface language (FE-416), resolved at ACCESS time.
const languageChips = computed((): { value: string; label: string }[] =>
  LANGUAGES.map((value) => ({ value, label: practiceLanguageName(value) })),
)

const GENDERS = ['female', 'male'] as const satisfies readonly MasterGender[]

// -- Local draft state (single direction; array kept for type compat) --
// F-8: style now multi-select (array). buildFilters omits empty axes.
interface Draft {
  topic: string[]
  direction: string[]
  difficulty: PracticeDifficulty[]
  style: string[]
  duration_bucket: DurationBucket | undefined
  time_of_day: TimeOfDay | undefined
  language: string[]
  gender: MasterGender | undefined
}

const draft = reactive<Draft>({
  topic: [],
  direction: [],
  difficulty: [],
  style: [],
  duration_bucket: undefined,
  time_of_day: undefined,
  language: [],
  gender: undefined,
})

/** Convenience accessor: the single selected direction, or undefined for the
 *  All chip (i18n:common.all). */
const selectedDirection = computed<string | undefined>(() => draft.direction[0])

const directionChips = computed(() => {
  const listed = catalogDirectionOptions(catalog.value)
  const value = selectedDirection.value
  if (value === undefined || listed.some((o) => o.value === value)) return listed
  return [...listed, { value, label: directionLabel(value) }]
})

/** Style chips of the selected direction (none under the All chip,
 *  i18n:common.all, or for a direction without styles), plus the styles the
 *  filter holds that the catalog does not list. */
const styleChips = computed(() => {
  const direction = selectedDirection.value
  if (direction === undefined) return []
  const listed = catalogStylesForDirection(catalog.value, direction)
  const extra = draft.style
    .filter((value) => !listed.some((o) => o.value === value))
    .map((value) => ({ value, label: resolveStyleLabel(direction, value) }))
  return [...listed, ...extra]
})

/** Sync the draft from incoming filters whenever the modal opens. */
function syncFromProps(): void {
  draft.topic = [...(props.filters.topic ?? [])]
  const incoming = props.filters.direction ?? []
  const first = incoming[0]
  draft.direction = first !== undefined ? [first] : []
  draft.difficulty = [...(props.filters.difficulty ?? [])]
  draft.style = [...(props.filters.style ?? [])]
  draft.duration_bucket = props.filters.duration_bucket
  draft.time_of_day = props.filters.time_of_day
  draft.language = [...(props.filters.language ?? [])]
  draft.gender = props.filters.gender
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) syncFromProps()
  },
  { immediate: true },
)

// -- Build the facet filters object, omitting empty axes (undefined). --
function buildFilters(): CalendarFacetFilters {
  return {
    topic: draft.topic.length ? [...draft.topic] : undefined,
    direction: draft.direction.length ? [...draft.direction] : undefined,
    difficulty: difficultyShown && draft.difficulty.length ? [...draft.difficulty] : undefined,
    style: draft.style.length ? [...draft.style] : undefined,
    duration_bucket: draft.duration_bucket,
    time_of_day: draft.time_of_day,
    language: draft.language.length ? [...draft.language] : undefined,
    gender: draft.gender,
  }
}

/** F-8: apply current draft immediately. Modal stays open. */
function applyNow(): void {
  emit('apply', buildFilters())
}

// -- Topic (multi-select) --
function toggleTopic(id: string): void {
  const idx = draft.topic.indexOf(id)
  if (idx !== -1) draft.topic.splice(idx, 1)
  else if (draft.topic.length < TOPIC_FILTER_MAX) draft.topic.push(id)
  else return
  applyNow()
}

function clearTopic(): void {
  draft.topic = []
  applyNow()
}

// -- Direction (single-select) --
function setDirection(value: string): void {
  if (draft.direction[0] === value) {
    // Tap the active chip again to clear it (acts like the All reset, i18n:common.all).
    draft.direction = []
  } else {
    draft.direction = [value]
  }
  // Selected direction changed -> the previous styles might be invalid for
  // the new direction; clear them. (The style chips section also disappears
  // if the new direction has no styles.)
  draft.style = []
  applyNow()
}

function clearDirection(): void {
  draft.direction = []
  draft.style = []
  applyNow()
}

// -- Style (multi-select) --
function toggleStyle(value: string): void {
  const idx = draft.style.indexOf(value)
  if (idx === -1) draft.style.push(value)
  else draft.style.splice(idx, 1)
  applyNow()
}

function clearStyle(): void {
  draft.style = []
  applyNow()
}

// -- Difficulty (multi-select) --
function toggleDifficulty(value: PracticeDifficulty): void {
  const idx = draft.difficulty.indexOf(value)
  if (idx === -1) draft.difficulty.push(value)
  else draft.difficulty.splice(idx, 1)
  applyNow()
}

function clearDifficulty(): void {
  draft.difficulty = []
  applyNow()
}

// -- Language (multi-select) --
function toggleLanguage(value: string): void {
  const idx = draft.language.indexOf(value)
  if (idx === -1) draft.language.push(value)
  else draft.language.splice(idx, 1)
  applyNow()
}

function clearLanguage(): void {
  draft.language = []
  applyNow()
}

// -- Single-select axes (duration_bucket / time_of_day / gender) --
type SingleKey = 'duration_bucket' | 'time_of_day' | 'gender'

function toggleSingle(key: SingleKey, value: DurationBucket | TimeOfDay | MasterGender): void {
  draft[key] = (draft[key] === value ? undefined : value) as never
  applyNow()
}

function clearSingle(key: SingleKey): void {
  draft[key] = undefined
  applyNow()
}

/** F-8: Reset (i18n:common.reset) clears every axis then applies (the
 *  lenta returns the full feed). Modal stays open — user closes via X
 *  when done. */
function onReset(): void {
  draft.topic = []
  draft.direction = []
  draft.difficulty = []
  draft.style = []
  draft.duration_bucket = undefined
  draft.time_of_day = undefined
  draft.language = []
  draft.gender = undefined
  applyNow()
}
</script>

<style scoped>
.cal-filter {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.cal-filter__heading {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: 0;
}

.cal-filter__group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.cal-filter__label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  font-weight: 400;
  color: var(--velo-text-secondary);
  margin: 0;
}

.cal-filter__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* A topic's name is the admin's own, up to 100 characters: it wraps. */
.cal-filter__chips--topics :deep(.v-chip) {
  white-space: normal;
}

/* (filter chips now provided by <VChip size="md" clickable>) */

.cal-filter__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.cal-filter__actions {
  display: flex;
  gap: var(--space-3);
  margin-top: var(--space-2);
}
</style>
