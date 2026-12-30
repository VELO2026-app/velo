<!--
  VELO Frontend -- MeetMusicButton: opens the music panel of a meet call
  (FE-560, DSGN-83)

  In the header of the host's call, beside the timer. Filled while the panel is
  open; what the music does is told by MeetMusicStrip.
-->

<template>
  <button
    ref="button"
    type="button"
    class="meet-music-button"
    :class="{ 'meet-music-button--open': open }"
    :aria-expanded="open"
    :aria-controls="open ? panel : undefined"
    data-testid="meet-music"
    :data-state="on ? 'on' : 'off'"
    @click="emit('toggle')"
  >
    <IconSoundHealing class="meet-music-button__icon" :size="18" />
    <span>{{ t('user.screens.meetCall.music.title') }}</span>
  </button>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { t } from '@/locales'
import { IconSoundHealing } from '@/components/icons'

defineProps<{
  /** The panel is open. */
  open: boolean
  /** The id of the panel. */
  panel: string
  /** The music is in the call. */
  on: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()

const button = ref<HTMLButtonElement | null>(null)

/** The panel is gone: the way back to it takes the focus again. */
defineExpose({ focus: () => button.value?.focus({ preventScroll: true }) })
</script>

<style scoped>
.meet-music-button {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  height: var(--velo-size-44);
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  font: inherit;
  font-size: var(--velo-fs-14);
  font-weight: var(--velo-fw-medium);
  cursor: pointer;
}

.meet-music-button--open {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.meet-music-button:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-music-button__icon {
  flex-shrink: 0;
}

/* The narrowest phone: the name stays, the icon goes. */
@media (max-width: 359px) {
  .meet-music-button__icon {
    display: none;
  }
}

/* A phone on its side: the header takes as little height as it can. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-music-button {
    height: 32px;
  }
}
</style>
