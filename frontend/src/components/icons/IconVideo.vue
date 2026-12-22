<template>
  <!-- Video camera: the call's camera button (IconCamera is a photo camera). -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <rect x="1.8" y="5.4" width="14" height="13.2" rx="3.6" />
    <path
      d="M17.4 10.3l3.05-2.3c.72-.54 1.75-.03 1.75.87v6.26c0 .9-1.03 1.41-1.75.87l-3.05-2.3v-3.4Z"
    />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
