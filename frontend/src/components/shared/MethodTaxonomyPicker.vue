<!--
  VELO Frontend -- MethodTaxonomyPicker (batch L, FOUNDATION-1)

  The two-level direction→style method picker, extracted from MasterApplyView's
  inline block (batch J) into ONE reusable component so the apply wizard, the
  edit-profile methods block and the pending method-change display all share a
  single source of truth (DS-single-source mandate).

  Presentational + DS-token-clean. Owns: level-1 direction chips, per-direction
  level-2 style chips, the white-card layout, and the custom input
  (i18n:methodPicker.custom). Selection state is internal; the public contract
  is a v-model of the STORED flat `methods: string[]` ("direction — style"
  vocabulary), parsed and flattened through @/utils/methodTaxonomy (an
  unmatched string is kept, Q3=A). The outer section label + any validation error stay
  with the parent (they differ per screen: the apply wizard's directions label
  i18n:masterScreens.masterApply.fields.directions vs the edit-profile methods
  title i18n:user.screens.editProfile.methods.title).

  Props:
    - modelValue  : the stored flat methods (v-model).
    - allowCustom : show the custom chip (i18n:methodPicker.custom) + free-text
                    input (default true;
                    force off in readonly).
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

    <!-- Level 1: directions (+ the custom chip i18n:methodPicker.custom when editable). -->
    <VCard v-else class="mtp__chip-card" padding="none">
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
        <VChip
          v-if="allowCustom && !readonly"
          size="md"
          clickable
          :active="selection.customEnabled"
          @click="toggleCustom"
        >
          {{ t('methodPicker.custom') }}
        </VChip>
        <!-- Readonly display of the strings no row took (R3/R4 fix, PROMPT №391):
             parseMethods SURFACES them instead of dropping them (Q3=A). -->
        <template v-if="readonly">
          <VChip v-for="text in selection.custom" :key="text" size="md" :active="true">
            {{ customMethodLabel(text) }}
          </VChip>
        </template>
      </div>
      <p v-if="!readonly && catalog.directions.length === 0" class="mtp__note">
        {{ t('practice.taxonomy.catalogEmpty') }}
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

    <!-- The custom chip (i18n:methodPicker.custom): a direction the catalog does not list. -->
    <VInput
      v-if="catalog && allowCustom && !readonly && selection.customEnabled"
      v-model="customText"
      :placeholder="t('methodPicker.directionPlaceholder')"
      class="mtp__other"
      @focus="onFieldFocus"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, reactive, ref, watch } from 'vue'
import { VCard, VChip, VInput, VLoader } from '@/components/ui'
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
  directionLabel,
  customMethodLabel,
  methodDisplayLabel,
  taxonomyCatalogVersion,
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

// Lift the focused custom-variant field above the soft keyboard once it settles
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
    const parsed = parseMethods(incoming)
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
  if (idx === -1) list.push(style)
  else list.splice(idx, 1)
  emitChange()
}

function toggleCustom(): void {
  if (props.readonly) return
  selection.customEnabled = !selection.customEnabled
  if (!selection.customEnabled) selection.customText = ''
  emitChange()
}

const customText = computed<string>({
  get: () => selection.customText,
  set: (v: string) => {
    selection.customText = v
    emitChange()
  },
})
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

.mtp__other {
  margin-top: var(--space-1);
}
</style>
