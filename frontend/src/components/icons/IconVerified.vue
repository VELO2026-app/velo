<!--
  VELO Frontend -- IconVerified (FE-303, alternative diary layout)

  The verified-master mark: a teal disc with a green check. Source: Figma
  4559:9090 "Diary / Practice Card" (file IV92js0q2cBHmHmDxB0zxM),
  the glyph after the master's name. Both tones are tokens: the disc
  --velo-glass-teal-30, the check --velo-success. Shown when the diary
  snapshot says `master_verified`.
-->
<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 12 12"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="5.69" cy="5.69" r="5.69" style="fill: var(--velo-glass-teal-30)" />
    <path
      d="M2.85 5.8l1.97 1.97 3.07-3.5"
      stroke-width="1.07"
      stroke-linecap="round"
      stroke-linejoin="round"
      style="stroke: var(--velo-success)"
    />
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ size?: number | string }>(), { size: 12 })
</script>
