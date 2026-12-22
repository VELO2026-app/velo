<!--
  VELO Frontend -- PracticeFilterBar (FE-271)

  Search and filters of the practices (direction, master, practice type, date
  range), kept in the URL. In the calendar (a demo build, FE-370) the week is the
  range, so the dates are not offered there.
-->

<template>
  <ConsoleFilterBar
    :search="filters.q"
    :search-label="t('console.search.practices')"
    :selects="selects"
    :range="calendar ? undefined : { from: filters.from, to: filters.to }"
    :active="anyFilterSet(calendar ? { ...filters, from: '', to: '' } : filters)"
    @search="(text) => set({ q: text || undefined })"
    @select="(key, value) => set({ [key]: value || undefined })"
    @reset="
      set({
        q: undefined,
        dir: undefined,
        master: undefined,
        format: undefined,
        from: undefined,
        to: undefined,
      })
    "
  >
    <template v-if="$slots.default" #default><slot /></template>
  </ConsoleFilterBar>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { PRACTICE_FORMATS } from '@/api/adminListFilters'
import ConsoleFilterBar from '@/components/console/filters/ConsoleFilterBar.vue'
import { directionChoices } from '@/components/console/filters/directionChoices'
import { anyFilterSet, practiceFiltersOf } from '@/components/console/filters/listFilters'
import { useFilterQuery } from '@/components/console/filters/useFilterQuery'
import { consolePracticeMastersQuery, onFailedRequest } from '@/composables/queries/admin'
import { useToast } from '@/composables/useToast'

const { query, set } = useFilterQuery()
const filters = computed(() => practiceFiltersOf(query.value))
const calendar = computed(() => query.value.view === 'calendar')
const masters = useQuery(consolePracticeMastersQuery)
const directions = directionChoices()
const toast = useToast()

// The select alone cannot tell "no masters" from "not loaded".
onFailedRequest(masters, () => toast.error(t('adminScreens.adminMasters.loadFailed')))

const selects = computed(() => [
  {
    key: 'dir',
    label: t('console.search.direction'),
    value: filters.value.direction,
    options: [{ value: '', label: t('console.search.anyDirection') }, ...directions.value],
  },
  {
    key: 'master',
    label: t('console.search.master'),
    value: filters.value.master,
    options: [
      { value: '', label: t('console.search.anyMaster') },
      ...(masters.data.value ?? []).map((m) => ({ value: m.id, label: m.name })),
    ],
  },
  {
    key: 'format',
    label: t('console.search.format'),
    value: filters.value.format,
    options: [
      { value: '', label: t('console.search.anyFormat') },
      ...PRACTICE_FORMATS.map((value) => ({
        value,
        label: t(`console.search.formats.${value}`),
      })),
    ],
  },
])
</script>
