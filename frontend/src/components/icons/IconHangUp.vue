<template>
  <!-- Handset laid down: leave the call. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <path
      d="M12 8.1c3.5 0 6.7 1.1 9.1 3.1.7.6 1 1.5.8 2.4l-.4 1.9c-.2 1-1.2 1.6-2.2 1.4l-2.6-.6c-.8-.2-1.4-.9-1.4-1.7v-1.7c-1-.3-2.1-.5-3.3-.5s-2.3.2-3.3.5v1.7c0 .8-.6 1.5-1.4 1.7l-2.6.6c-1 .2-2-.4-2.2-1.4l-.4-1.9c-.2-.9.1-1.8.8-2.4 2.4-2 5.6-3.1 9.1-3.1Z"
    />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
