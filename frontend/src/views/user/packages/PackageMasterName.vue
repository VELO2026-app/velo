<!--
  VELO Frontend -- PackageMasterName (FE-437)

  The name of a package's master. A package carries the master's id only
  (PackageResponse, BE-307), so the name is read from the master's public page
  (GET /masters/{id}, the same cache entry). While it is loading, or for a
  master whose page does not answer, the fallback stands.
-->

<template>
  <span>{{ name }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { publicMasterQuery } from '@/composables/queries/publicMaster'

const props = defineProps<{
  /** The master's user id. */
  masterId: string
  /** What stands for the name until it is known. */
  fallback: string
}>()

const query = useQuery(() => publicMasterQuery(props.masterId))
const name = computed(() => query.data.value?.display_name ?? props.fallback)
</script>
