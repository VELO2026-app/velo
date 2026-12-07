<!--
  VELO Frontend -- MasterFilterBar (FE-271)

  Search and filters of the masters table (direction, school), kept in the URL.
  Demo builds only (api/adminListSearch.ts).
-->

<template>
  <ConsoleFilterBar
    :search="filters.q"
    :search-label="t('console.search.masters')"
    :selects="selects"
    :active="anyFilterSet(filters)"
    @search="(text) => set({ q: text || undefined })"
    @select="(key, value) => set({ [key]: value || undefined })"
    @reset="set({ q: undefined, dir: undefined, school: undefined })"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import ConsoleFilterBar from '@/components/console/demo/ConsoleFilterBar.vue'
import { directionChoices } from '@/components/console/demo/directionChoices'
import { anyFilterSet, masterFiltersOf } from '@/components/console/demo/listFilters'
import { useFilterQuery } from '@/components/console/demo/useFilterQuery'
import { consoleSchoolChoicesQuery } from '@/composables/queries/admin'

const { query, set } = useFilterQuery()
const filters = computed(() => masterFiltersOf(query.value))
const schools = useQuery(consoleSchoolChoicesQuery)
const directions = directionChoices()

const selects = computed(() => [
  {
    key: 'dir',
    label: t('console.search.direction'),
    value: filters.value.direction,
    options: [{ value: '', label: t('console.search.anyDirection') }, ...directions.value],
  },
  {
    key: 'school',
    label: t('console.search.school'),
    value: filters.value.school,
    options: [
      { value: '', label: t('console.search.anySchool') },
      ...(schools.data.value ?? []).map((s) => ({ value: s.id, label: s.name })),
    ],
  },
])
</script>
