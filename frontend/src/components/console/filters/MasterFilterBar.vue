<!--
  VELO Frontend -- MasterFilterBar (FE-271)

  Search and filters of the masters table (direction, school), kept in the URL.
  An instance without schools has no school filter.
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
import ConsoleFilterBar from '@/components/console/filters/ConsoleFilterBar.vue'
import { directionChoices } from '@/components/console/filters/directionChoices'
import { anyFilterSet, masterFiltersOf } from '@/components/console/filters/listFilters'
import { useFilterQuery } from '@/components/console/filters/useFilterQuery'
import { adminActiveSchoolsQuery, onFailedRequest } from '@/composables/queries/admin'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'

const { query, set } = useFilterQuery()
const filters = computed(() => masterFiltersOf(query.value))
const schoolsOn = isOptionEnabled('schools')
const schools = useQuery(() => adminActiveSchoolsQuery(schoolsOn))
const directions = directionChoices()
const toast = useToast()

// The select alone cannot tell "no schools" from "not loaded".
onFailedRequest(schools, () => toast.error(t('school.loadFailed')))

const selects = computed(() => [
  {
    key: 'dir',
    label: t('console.search.direction'),
    value: filters.value.direction,
    options: [{ value: '', label: t('console.search.anyDirection') }, ...directions.value],
  },
  ...(schoolsOn
    ? [
        {
          key: 'school',
          label: t('console.search.school'),
          value: filters.value.school,
          options: [
            { value: '', label: t('console.search.anySchool') },
            ...(schools.data.value ?? []).map((s) => ({ value: s.id, label: s.name })),
          ],
        },
      ]
    : []),
])
</script>
