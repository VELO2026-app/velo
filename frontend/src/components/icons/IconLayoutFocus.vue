<template>
  <!-- One large tile over three small ones: one person on the main place. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <rect x="2.8" y="3.8" width="18.4" height="10.4" rx="2.6" />
    <rect x="2.8" y="15.8" width="5.2" height="4.4" rx="1.6" />
    <rect x="9.4" y="15.8" width="5.2" height="4.4" rx="1.6" />
    <rect x="16" y="15.8" width="5.2" height="4.4" rx="1.6" />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
