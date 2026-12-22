<template>
  <!-- IconVideo crossed out: the camera is off. The bar is cut out of the glyph with a mask, so the gap
       shows whatever the button stands on. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
  >
    <mask :id="maskId" maskUnits="userSpaceOnUse" width="24" height="24">
      <rect width="24" height="24" fill="#fff" />
      <path d="M3.6 3.4L20.2 20.6" stroke="#000" stroke-width="5.2" stroke-linecap="round" />
    </mask>
    <g :mask="`url(#${maskId})`">
      <rect x="1.8" y="5.4" width="14" height="13.2" rx="3.6" />
      <path
        d="M17.4 10.3l3.05-2.3c.72-.54 1.75-.03 1.75.87v6.26c0 .9-1.03 1.41-1.75.87l-3.05-2.3v-3.4Z"
      />
    </g>
    <path d="M3.6 3.4L20.2 20.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
  </svg>
</template>

<script setup lang="ts">
import { useId } from 'vue'

/** Several of these icons live on one page; a mask is found by its id. */
const maskId = useId()

withDefaults(defineProps<{ size?: number | string }>(), { size: 24 })
</script>
