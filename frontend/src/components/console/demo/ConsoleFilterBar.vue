<!--
  VELO Frontend -- ConsoleFilterBar (FE-271)

  The row over a console table: the search field, the filter selects, an
  optional date range, "reset" while something is set, and the "demo data"
  mark -- these filters have no API yet (api/adminListSearch.ts). The values
  are the caller's (it keeps them in the URL); the search text is emitted
  after a pause in typing. The default slot is a control of the screen's own at
  the end of the row (the practices' list / calendar switch).
-->

<template>
  <div class="console-filters" data-testid="console-filters">
    <div class="console-filters__search">
      <VInput
        v-model="draft"
        type="search"
        :label="searchLabel"
        hide-label
        :placeholder="searchLabel"
        data-testid="filters-search"
      />
    </div>
    <div v-for="select in selects" :key="select.key" class="console-filters__select">
      <VSelect
        flush
        outlined
        :model-value="select.value"
        :options="select.options"
        :aria-label="select.label"
        :data-testid="`filter-${select.key}`"
        @update:model-value="(value) => emit('select', select.key, value)"
      />
    </div>
    <!-- One group, so the two days never end up on different rows. -->
    <div v-if="range" class="console-filters__range">
      <div v-for="edge in EDGES" :key="edge" class="console-filters__date">
        <VInput
          type="date"
          :model-value="range[edge]"
          :label="t(`console.search.${edge}`)"
          hide-label
          :data-testid="`filter-${edge}`"
          @update:model-value="(value) => emit('select', edge, String(value))"
        >
          <template #prefix>{{ t(`console.search.${edge}`) }}</template>
        </VInput>
      </div>
    </div>
    <VButton v-if="active" variant="ghost" size="sm" data-testid="filters-reset" @click="reset">
      {{ t('console.search.reset') }}
    </VButton>
    <ConsoleBadge tone="warning" data-testid="filters-demo-badge">
      {{ t('console.finance.demo.badge') }}
    </ConsoleBadge>
    <div v-if="$slots.default" class="console-filters__end">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, watch } from 'vue'
import { VButton, VInput, VSelect } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import { useDebouncedSearch } from '@/composables/useDebouncedSearch'

/** One filter select of the bar; the value '' is "any". */
export interface FilterSelect {
  /** The mark of the filter in the URL. */
  key: string
  /** Accessible name. */
  label: string
  value: string
  options: { value: string; label: string }[]
}

const EDGES = ['from', 'to'] as const

const props = defineProps<{
  /** The search text now applied. */
  search: string
  /** What the search looks through (placeholder and accessible name). */
  searchLabel: string
  selects: FilterSelect[]
  /** The date range, `YYYY-MM-DD` or ''; absent -- the list has none. */
  range?: { from: string; to: string } | undefined
  /** Something is set: "reset" is offered. */
  active: boolean
}>()

const emit = defineEmits<{
  /** The search text settled. */
  search: [text: string]
  /** A select or a date changed. */
  select: [key: string, value: string]
  /** Clear every filter. */
  reset: []
}>()

const draft = ref(props.search)

// The applied text moved without typing (reset, Back): the field follows. A
// space typed at the end is not a change -- the applied text is trimmed.
watch(
  () => props.search,
  (applied) => {
    if (applied !== draft.value.trim()) draft.value = applied
  },
)

/** Reset also drops text typed and not applied yet: it must not come back. */
function reset(): void {
  draft.value = ''
  emit('reset')
}

useDebouncedSearch(
  () => draft.value,
  (value) => {
    const text = value.trim()
    if (text !== props.search) emit('search', text)
  },
)
</script>

<style scoped>
.console-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.console-filters__search {
  flex: 1 1 240px;
  max-width: 360px;
}

.console-filters__select {
  width: 240px;
}

.console-filters__end {
  margin-left: auto;
}

.console-filters__range {
  display: flex;
  gap: var(--space-3);
}

.console-filters__date {
  width: 190px;
}

/* A control of a toolbar, not a form row: no gap under it, body-size text. */
.console-filters :deep(.v-input) {
  margin-bottom: 0;
}

.console-filters :deep(.v-input__field) {
  font-size: var(--velo-fs-16);
}
</style>
