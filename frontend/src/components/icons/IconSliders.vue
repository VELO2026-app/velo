<template>
  <!-- Two sliders: the settings of what is on screen (a meet call's devices). -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.2"
    stroke-linecap="round"
  >
    <path d="M3.4 7.6h7.2M17.4 7.6h3.2M3.4 16.4h3.2M13.4 16.4h7.2" />
    <circle cx="14" cy="7.6" r="2.7" />
    <circle cx="10" cy="16.4" r="2.7" />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
