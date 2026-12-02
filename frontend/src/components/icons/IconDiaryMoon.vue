<!--
  VELO Frontend -- IconDiaryMoon (FE-303, alternative diary layout)

  The half-moon on each side of a date: a half disc whose flat edge faces the
  label (left side: round edge to the left, right side: round edge to the
  right). Source: Figma 4559:8962 "Diary / Date Divider" (file
  IV92js0q2cBHmHmDxB0zxM): two 17.77 px glyph boxes of which only the half
  disc is drawn, so the icon is cropped to that half. `size` is the HEIGHT;
  the width is half of it. Colour via currentColor.
-->
<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="Number(size) / 2"
    :height="size"
    :viewBox="part === 'left' ? '0 0 8.9 17.77' : '8.87 0 8.9 17.77'"
    fill="currentColor"
    aria-hidden="true"
  >
    <path
      v-if="part === 'left'"
      d="M8.88 15.77C8.88 16.87 7.98 17.79 6.9 17.54C5.28 17.17 3.79 16.35 2.6 15.16C0.94 13.5 0 11.24 0 8.88C0 6.53 0.94 4.27 2.6 2.6C3.79 1.41 5.28 0.59 6.9 0.22C7.98 -0.02 8.88 0.9 8.88 2V8.88V15.77Z"
    />
    <path
      v-else
      d="M8.88 15.76C8.88 16.87 9.79 17.79 10.87 17.54C12.48 17.17 13.98 16.35 15.17 15.16C16.83 13.5 17.77 11.24 17.77 8.88C17.77 6.53 16.83 4.27 15.17 2.6C13.98 1.41 12.48 0.59 10.87 0.22C9.79 -0.02 8.88 0.9 8.88 2V8.88V15.76Z"
    />
  </svg>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    /** Which side of the date the moon sits on. */
    part: 'left' | 'right'
    /** Rendered height in px. */
    size?: number | string
  }>(),
  { size: 18 },
)
</script>
