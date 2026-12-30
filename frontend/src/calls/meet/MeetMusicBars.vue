<!--
  VELO Frontend -- MeetMusicBars: the level of the host's music (FE-560)

  Four bars, as high as the music that goes to the others is loud; flat dots
  when nothing of it does (`level` null). For the eye: the words beside them say
  what goes on.
-->

<template>
  <span
    class="meet-bars"
    :class="{ 'meet-bars--flat': level === null }"
    aria-hidden="true"
    data-testid="meet-music-bars"
    ><i v-for="weight in WEIGHTS" :key="weight" :style="heightOf(weight)"
  /></span>
</template>

<script setup lang="ts">
const props = defineProps<{ level: number | null }>()

/** How high each bar stands at full loudness. */
const WEIGHTS = [10, 16, 13, 8]

function heightOf(weight: number): { height: string } {
  if (props.level === null) return { height: '3px' }
  const loudness = Math.min(1, Math.max(0, props.level))
  return { height: `${Math.round(weight * (0.35 + 0.65 * loudness))}px` }
}
</script>

<style scoped>
.meet-bars {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: calc(var(--space-1) / 2);
  width: 20px;
  height: 16px;
}

.meet-bars i {
  width: 3px;
  border-radius: var(--radius-full);
  background: currentcolor;
  transition: height 100ms linear;
}
</style>
