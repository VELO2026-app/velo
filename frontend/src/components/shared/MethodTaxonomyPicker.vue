<!--
  VELO Frontend -- MethodTaxonomyPicker (batch L, FOUNDATION-1)

  The two-level direction→style method picker, extracted from MasterApplyView's
  inline block (batch J) into ONE reusable component so the apply wizard, the
  edit-profile methods block and the pending method-change display all share a
  single source of truth (DS-single-source mandate).

  Presentational + DS-token-clean. Owns: the search field with suggestions
  (FE-490), level-1 direction chips, per-direction level-2 style chips, the
  white-card layout, and the master's own variants (several, as removable
  chips). Selection state is internal; the public contract
  is a v-model of the STORED flat `methods: string[]` ("direction — style"
  vocabulary), parsed and flattened through @/utils/methodTaxonomy (an
  unmatched string is kept, Q3=A). The outer section label + any validation error stay
  with the parent (they differ per screen: the apply wizard's directions label
  i18n:masterScreens.masterApply.fields.directions vs the edit-profile methods
  title i18n:user.screens.editProfile.methods.title).

  FE-490: a search field over the chips. From two letters it suggests catalog
  directions and styles (case, hyphens and spaces ignored); a suggestion marks
  the method. When the catalog has no match, the field offers to add the typed
  text as the master's own variant. Own variants are many; the whole set is
  capped at MAX_METHODS (the API's methods limit).

  Props:
    - modelValue  : the stored flat methods (v-model).
    - allowCustom : offer "add as own variant" for text the catalog does not
                    have (default true; force off in readonly).
    - readonly    : render as a non-interactive summary — only the SELECTED
                    directions/styles, as filled non-clickable chips, no custom
                    control. Used by the pending method-change display (the
                    readonly block under i18n:user.screens.editProfile.methods.pending).

  FE-374: the chips are the server catalog (composables/queries/taxonomy) and
  nothing else. Until it answers, an editable picker shows a loader or a Retry
  and emits nothing; a readonly one shows the stored strings as they are.
-->

<template>
  <div class="mtp">
    <!-- Without the catalog there is nothing to choose from; the stored strings
         can still be read. -->
    <template v-if="!catalog">
      <VCard v-if="readonly" class="mtp__chip-card" padding="none">
        <div class="mtp__chips">
          <VChip v-for="method in modelValue" :key="method" size="md" :active="true">
            {{ methodDisplayLabel(method) }}
          </VChip>
        </div>
      </VCard>
      <LoadErrorState v-else-if="catalogFailed" @retry="reloadCatalog" />
      <VLoader v-else size="sm" />
    </template>

    <!-- Search (FE-490): suggestions from the catalog, or "add as own variant". -->
    <div v-if="catalog && !readonly" class="mtp__search">
      <VInput
        v-model="query"
        :placeholder="t('methodPicker.searchPlaceholder')"
        :aria-label="t('methodPicker.searchLabel')"
        kind="search"
        :maxlength="MAX_METHOD_LENGTH"
        v-bind="nav.comboboxAttrs.value"
        @focus="onFieldFocus"
        @blur="commitPendingOwn"
        @keydown="onSearchKeydown"
      >
        <template #suffix><IconSearch :size="18" /></template>
      </VInput>
      <div v-if="rows.length" class="mtp__list" v-bind="nav.listAttrs()">
        <button
          v-for="(row, i) in rows"
          :key="row.key"
          type="button"
          class="mtp__row"
          :class="{ 'mtp__row--active': row.selected }"
          v-bind="nav.optionAttrs(i, row.selected)"
          @click="pick(row)"
        >
          <span class="mtp__row-text">
            {{ row.kind === 'own' ? t('methodPicker.addOwn', { text: row.text }) : row.label }}
          </span>
          <span v-if="row.selected" class="mtp__row-check"><IconCheck :size="18" /></span>
          <span v-else-if="row.kind === 'own'" class="mtp__row-check"><IconPlus :size="18" /></span>
        </button>
      </div>
      <p v-if="atLimit && query.trim()" class="mtp__note">{{ t('methodPicker.limit') }}</p>
    </div>

    <!-- Level 1: directions, then the master's own variants. -->
    <VCard v-if="catalog" class="mtp__chip-card" padding="none">
      <div class="mtp__chips">
        <VChip
          v-for="dir in level1Directions"
          :key="dir.value"
          size="md"
          :clickable="!readonly"
          :active="selection.directions.includes(dir.value)"
          @click="toggleDirection(dir.value)"
        >
          {{ dir.label }}
        </VChip>
        <!-- The master's own variants (and, in readonly, every string no row
             took: parseMethods SURFACES them instead of dropping them, Q3=A).
             Editable: a tap removes the variant. -->
        <VChip
          v-for="text in selection.custom"
          :key="`own-${text}`"
          size="md"
          :clickable="!readonly"
          :active="true"
          :aria-label="readonly ? undefined : t('methodPicker.removeOwn', { text })"
          @click="removeCustom(text)"
        >
          {{ customMethodLabel(text) }}
          <IconClose v-if="!readonly" :size="14" />
        </VChip>
      </div>
      <p v-if="!readonly && catalog.directions.length === 0" class="mtp__note">
        {{ t('practice.taxonomy.catalogEmpty') }}
      </p>
      <p v-if="!readonly && atLimit && !query.trim()" class="mtp__note">
        {{ t('methodPicker.limit') }}
      </p>
    </VCard>

    <!-- Level 2: per selected direction that has (in readonly: chosen) styles. -->
    <VCard
      v-for="card in styleCards"
      :key="`styles-${card.dir}`"
      class="mtp__chip-card mtp__styles"
      padding="none"
    >
      <span class="mtp__styles-title">{{ card.label }}</span>
      <div class="mtp__chips">
        <VChip
          v-for="st in card.styles"
          :key="st.value"
          size="md"
          :clickable="!readonly"
          :active="(selection.styles[card.dir] ?? []).includes(st.value)"
          @click="toggleStyle(card.dir, st.value)"
        >
          {{ st.label }}
        </VChip>
      </div>
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, reactive, ref, watch } from 'vue'
import { VCard, VChip, VInput, VLoader } from '@/components/ui'
import { IconCheck, IconClose, IconPlus, IconSearch } from '@/components/icons'
import { useListboxNav } from '@/composables/useListboxNav'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import { useTaxonomyCatalog } from '@/composables/queries/taxonomy'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import {
  catalogDirectionOptions,
  catalogStylesForDirection,
  type DirectionOption,
  type StyleOption,
} from '@/utils/practiceOptions'
import {
  flattenMethods,
  parseMethods,
  DISPLAY_PARSE,
  directionLabel,
  resolveStyleLabel,
  customMethodLabel,
  methodDisplayLabel,
  taxonomyCatalogVersion,
  CUSTOM_JOINER,
  type MethodSelection,
} from '@/utils/methodTaxonomy'

const props = withDefaults(
  defineProps<{
    modelValue: string[]
    allowCustom?: boolean
    readonly?: boolean
  }>(),
  {
    allowCustom: true,
    readonly: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [methods: string[]]
}>()

// Lift the focused search field above the soft keyboard once it settles
// (shared composable — same behaviour the wizard had inline).
const { onFieldFocus } = useKeyboardFieldScroll()

// -- Internal selection state (mirrors the wizard's inline refs) -------------
const selection = reactive<MethodSelection>({
  directions: [],
  styles: {},
  customEnabled: false,
  customText: '',
  custom: [],
})

// Order-insensitive set equality (flatten output has no duplicates).
function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x))
}

// PROMPT №503 commit 2: the sameSet() guard above is necessary (without it,
// our own emitChange -> parent v-model -> this watch would loop) but it was
// ALSO blocking a legitimate reparse. A value first parsed against a COLD
// catalog (the immediate watch below runs before the catalog answers) lands in
// selection.customText verbatim; flattenMethods echoes customText back
// UNCHANGED regardless of catalog state, so once the catalog warms and the
// parent re-supplies the exact same text, sameSet() reads "unchanged" and
// bails forever -- the picker never re-interprets it as the now-matched chip
// it actually is. That is the exact mechanism behind the acupuncture value (a
// real existing catalog chip) staying stuck in the free-text box.
//
// Fix: also watch taxonomyCatalogVersion (bumped when the applied catalog
// changes) and track which version produced
// the CURRENT selection. A version bump forces exactly one reparse even when
// sameSet() says the text is unchanged -- the anti-echo-loop guard still
// applies within a single catalog version (our own emit never changes the
// version), so the loop it was written to prevent cannot reappear.
const parsedAtCatalogVersion = ref<number | null>(null)
watch(
  [() => props.modelValue, taxonomyCatalogVersion],
  ([val, version]) => {
    const incoming = val ?? []
    if (parsedAtCatalogVersion.value === version && sameSet(flattenMethods(selection), incoming)) {
      return
    }
    // FE-192: a readonly picker only shows, so a stored catalog value reads
    // as its row. The editable one keeps the stored reading its caller
    // compares against (EditProfileView: normalizedCurrent).
    const parsed = parseMethods(incoming, props.readonly ? DISPLAY_PARSE : {})
    selection.directions = parsed.directions
    selection.styles = parsed.styles
    selection.customEnabled = parsed.customEnabled
    selection.customText = parsed.customText
    selection.custom = parsed.custom
    parsedAtCatalogVersion.value = version
  },
  { immediate: true },
)

function emitChange(): void {
  emit('update:modelValue', flattenMethods(selection))
}

// -- The server catalog -------------------------------------------------------
const { catalog, failed: catalogFailed, reload: reloadCatalog } = useTaxonomyCatalog()

// -- Level 1 (directions) ----------------------------------------------------
// Editable: the whole catalog. Readonly: only the chosen directions.
const level1Directions = computed<DirectionOption[]>(() => {
  const all = catalogDirectionOptions(catalog.value)
  return props.readonly ? all.filter((o) => selection.directions.includes(o.value)) : all
})

// -- Level 2 (styles per selected direction) ---------------------------------
// Editable: every style of the direction (active ones highlighted). Readonly:
// only the chosen styles. A direction with no styles (or, in readonly, no
// chosen styles) contributes no level-2 card.
const styleCards = computed(() => {
  const cards: { dir: string; label: string; styles: StyleOption[] }[] = []
  for (const dir of selection.directions) {
    const all = catalogStylesForDirection(catalog.value, dir)
    if (all.length === 0) continue
    const chosen = selection.styles[dir] ?? []
    const styles = props.readonly ? all.filter((s) => chosen.includes(s.value)) : all
    if (props.readonly && styles.length === 0) continue
    cards.push({ dir, label: directionLabel(dir), styles })
  }
  return cards
})

// -- Toggles -----------------------------------------------------------------
function toggleDirection(dir: string): void {
  if (props.readonly) return
  const idx = selection.directions.indexOf(dir)
  if (idx === -1) {
    if (atLimit.value) return
    selection.directions.push(dir)
  } else {
    selection.directions.splice(idx, 1)
    // Deselecting a direction drops any styles picked under it.
    delete selection.styles[dir]
  }
  emitChange()
}

function toggleStyle(dir: string, style: string): void {
  if (props.readonly) return
  const list = selection.styles[dir] ?? (selection.styles[dir] = [])
  const idx = list.indexOf(style)
  if (idx === -1) {
    // The first style replaces the bare direction entry; later ones add one.
    if (list.length > 0 && atLimit.value) return
    list.push(style)
  } else list.splice(idx, 1)
  emitChange()
}

/** The API caps `methods` at 20 entries of 1-200 characters (masters/schemas.py). */
const MAX_METHODS = 20
const MAX_METHOD_LENGTH = 200

/** Entries the selection stores now. */
const methodCount = computed(() => flattenMethods(selection).length)
const atLimit = computed(() => methodCount.value >= MAX_METHODS)

/** The own variants are one array; keep the joined text in step with it. */
function setCustom(list: string[]): void {
  selection.custom = list
  selection.customText = list.join(CUSTOM_JOINER)
  selection.customEnabled = list.length > 0
  emitChange()
}

function addCustom(text: string): void {
  setCustom([...selection.custom, text.trim().slice(0, MAX_METHOD_LENGTH)])
}

function removeCustom(text: string): void {
  if (props.readonly) return
  setCustom(selection.custom.filter((x) => x !== text))
}

// -- Search (FE-490) -----------------------------------------------------------
const query = ref('')

/** Case, hyphens, dashes, spaces and the yo/ye letter do not matter when matching. */
function searchKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u0451/g, '\u0435')
    .replace(/[\s\-\u2010-\u2015]/g, '')
}

const queryKey = computed(() => searchKey(query.value))
/** Suggestions start from two letters. */
const queryReady = computed(() => queryKey.value.length >= 2)

interface SearchRow {
  key: string
  kind: 'direction' | 'style' | 'own'
  label: string
  text: string
  dir: string
  style: string
  selected: boolean
}

const MAX_SUGGESTIONS = 8

/** Does the query sit in the shown label or in the catalog's own one? */
function hits(...labels: string[]): boolean {
  return labels.some((label) => searchKey(label).includes(queryKey.value))
}

const matches = computed<SearchRow[]>(() => {
  // At the limit nothing more can be added: no suggestions, only the note.
  if (!catalog.value || !queryReady.value || atLimit.value) return []
  const found: SearchRow[] = []
  for (const dir of catalog.value.directions) {
    const dirText = directionLabel(dir.value)
    // The label of the interface language and the catalog's own label both count.
    if (hits(dirText, dir.label)) {
      found.push({
        key: `d:${dir.value}`,
        kind: 'direction',
        label: dirText,
        text: dirText,
        dir: dir.value,
        style: '',
        selected: selection.directions.includes(dir.value),
      })
    }
    for (const st of catalogStylesForDirection(catalog.value, dir.value)) {
      const styleText = resolveStyleLabel(dir.value, st.value)
      if (!hits(styleText, st.label)) continue
      found.push({
        key: `s:${dir.value}:${st.value}`,
        kind: 'style',
        label: `${dirText} — ${styleText}`,
        text: styleText,
        dir: dir.value,
        style: st.value,
        selected: (selection.styles[dir.value] ?? []).includes(st.value),
      })
    }
  }
  return found.slice(0, MAX_SUGGESTIONS)
})

/** Does a suggestion name exactly what was typed? */
const hasExactMatch = computed(() =>
  matches.value.some(
    (row) => searchKey(row.text) === queryKey.value || searchKey(row.label) === queryKey.value,
  ),
)

/** No suggestion names the text exactly: offer it as the master's own variant. */
const ownRow = computed<SearchRow | null>(() => {
  const text = query.value.trim()
  if (!props.allowCustom || props.readonly || !queryReady.value || atLimit.value) return null
  if (hasExactMatch.value) return null
  if (selection.custom.some((x) => searchKey(x) === queryKey.value)) return null
  return {
    key: 'own',
    kind: 'own',
    label: text,
    text,
    dir: '',
    style: '',
    selected: false,
  }
})

const rows = computed<SearchRow[]>(() => [
  ...matches.value,
  ...(ownRow.value ? [ownRow.value] : []),
])

const nav = useListboxNav({
  count: () => rows.value.length,
  resetOn: rows,
  onSelect: (i) => {
    const row = rows.value[i]
    if (row) pick(row, true)
  },
})

/**
 * Take a row. A tap on a chosen row clears it (as its chip does); Enter only
 * adds, so a second Enter never drops what the first one chose.
 */
function pick(row: SearchRow, addOnly = false): void {
  if (props.readonly) return
  if (row.kind === 'own') {
    addCustom(row.text)
  } else if (row.kind === 'direction') {
    if (!(addOnly && row.selected)) toggleDirection(row.dir)
  } else if (!(addOnly && row.selected)) {
    if (!selection.directions.includes(row.dir)) selection.directions.push(row.dir)
    toggleStyle(row.dir, row.style)
  }
  query.value = ''
}

// Leaving the field with text no suggestion matches keeps it as an own
// variant, so the text is not lost on submit. Text with suggestions is a
// search the master left half-done and stays in the field.
function commitPendingOwn(): void {
  if (props.readonly || !ownRow.value || matches.value.length) return
  addCustom(ownRow.value.text)
  query.value = ''
}

// Enter must never submit the surrounding form; with one suggestion (or only
// the own-variant row) it adds that row.
function onSearchKeydown(event: KeyboardEvent): void {
  if (nav.onKeydown(event)) return
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault()
    const only =
      matches.value.length === 1
        ? matches.value[0]
        : matches.value.length
          ? undefined
          : ownRow.value
    if (only) pick(only, true)
  }
}
</script>

<style scoped>
.mtp {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* White VCard backdrop around each chip group (J2c/J2d). */
.mtp__chip-card {
  padding: var(--space-3);
}

.mtp__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* FE-240: a long chip (a legacy method kept verbatim) wraps inside itself
   instead of running past the screen's edge (the kit's VChip is
   white-space: nowrap). */
.mtp__chips > .v-chip {
  max-width: 100%;
  white-space: normal;
}

/* The empty-catalog note under the chips. */
.mtp__note {
  margin: var(--space-2) 0 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* Level-2 (styles) card: a small direction heading above its style chips. */
.mtp__styles {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.mtp__styles-title {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  letter-spacing: 0.02em;
}

.mtp__search {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.mtp__list {
  max-height: min(320px, calc(var(--velo-vvh, 100lvh) * 0.45));
  overflow-y: auto;
  scrollbar-width: none;
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
}

.mtp__list::-webkit-scrollbar {
  display: none;
}

.mtp__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 48px;
  padding: var(--space-3) var(--space-4);
  background: transparent;
  border: none;
  cursor: pointer;
  text-align: left;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
}

.mtp__row + .mtp__row {
  border-top: 1px solid var(--velo-border-light);
}

.mtp__row--active {
  background: var(--velo-glass-blue-15);
}

.mtp__row-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.mtp__row-check {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  color: var(--velo-teal-600);
}
</style>
