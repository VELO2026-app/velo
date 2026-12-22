<template>
  <!-- Four equal tiles: everybody at once. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <rect x="2.8" y="3.8" width="8.4" height="7.4" rx="2.2" />
    <rect x="12.8" y="3.8" width="8.4" height="7.4" rx="2.2" />
    <rect x="2.8" y="12.8" width="8.4" height="7.4" rx="2.2" />
    <rect x="12.8" y="12.8" width="8.4" height="7.4" rx="2.2" />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
