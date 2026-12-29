<template>
  <!-- Two joined notes: the host's background music in a meet call. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M9 17.6V6.2l10.4-2.4v11.4M9 10.4l10.4-2.4" />
    <circle cx="6.4" cy="17.6" r="2.6" />
    <circle cx="16.8" cy="15.2" r="2.6" />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
