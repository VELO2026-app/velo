<!--
  VELO Frontend -- PackageMasterLabel (FE-437)

  The name of a package's master in the console. A package carries the
  master's id only (PackageResponse, BE-307), so the name is read from the
  admin's record of that master (GET /admin/masters/{id}, the review page's
  cache entry). While it is loading, or for one without a record, the fallback
  stands.
-->

<template>
  <span>{{ name }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { adminMasterQuery } from '@/composables/queries/admin'

const props = defineProps<{
  /** The master's user id. */
  masterId: string
  /** What stands for the name until it is known. */
  fallback: string
}>()

const query = useQuery(() => adminMasterQuery(props.masterId))
const name = computed(() => query.data.value?.display_name ?? props.fallback)
</script>
