<!--
  VELO Frontend -- UserFilterBar (FE-271)

  Search and the registration-date filter of the users table, kept in the URL
  (the activity filter of the screen stays beside the tabs).
-->

<template>
  <ConsoleFilterBar
    :search="filters.q"
    :search-label="t('console.search.users')"
    :selects="selects"
    :active="anyFilterSet(filters)"
    @search="(text) => set({ q: text || undefined })"
    @select="(key, value) => set({ [key]: value || undefined })"
    @reset="set({ q: undefined, reg: undefined })"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { REGISTRATION_PERIODS } from '@/api/adminListFilters'
import ConsoleFilterBar from '@/components/console/filters/ConsoleFilterBar.vue'
import { anyFilterSet, userFiltersOf } from '@/components/console/filters/listFilters'
import { useFilterQuery } from '@/components/console/filters/useFilterQuery'

const { query, set } = useFilterQuery()
const filters = computed(() => userFiltersOf(query.value))

const selects = computed(() => [
  {
    key: 'reg',
    label: t('console.search.registered'),
    wide: true,
    value: filters.value.registered,
    options: [
      { value: '', label: t('console.search.registeredAny') },
      ...REGISTRATION_PERIODS.map((value) => ({
        value,
        label: t(`console.search.registeredWithin.${value}`),
      })),
    ],
  },
])
</script>
