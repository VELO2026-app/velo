<!--
  VELO Frontend -- MeetMusicStrip: the music is on (FE-547)

  A line under the header of the call for as long as the others hear the
  host's music, with the way to stop it in one press: the sheet it was started
  from is closed, and the microphone may be off. The same line tells why the
  music stopped, until the sheet is opened (`more`).

  `heard` is false while the call itself is broken: the music plays on the
  host's device, and nobody receives it.
-->

<template>
  <div
    v-if="music.on.value || music.problem.value"
    class="meet-strip"
    data-testid="meet-music-strip"
  >
    <span v-if="music.on.value" class="meet-strip__meter" aria-hidden="true"
      ><i :style="{ transform: `scaleX(${loudness})` }"
    /></span>
    <IconWarning v-else class="meet-strip__icon" :size="18" />
    <span class="meet-strip__words" role="status">{{ words }}</span>
    <VButton
      v-if="music.on.value"
      size="sm"
      variant="danger"
      data-testid="meet-music-strip-stop"
      :aria-label="t('user.screens.meetCall.music.stop')"
      @click="music.stop()"
      >{{ t('user.screens.meetCall.music.stopShort') }}</VButton
    >
    <VButton v-else size="sm" data-testid="meet-music-strip-more" @click="emit('more')">{{
      t('user.screens.meetCall.music.title')
    }}</VButton>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton } from '@/components/ui'
import { IconWarning } from '@/components/icons'
import type { MeetMusic } from '@/composables/useMeetMusic'
import { musicTrouble } from './musicTrouble'

const props = defineProps<{ music: MeetMusic; heard: boolean }>()
const emit = defineEmits<{ more: [] }>()

/** What goes to the others: the source as loud as the host made it. */
const loudness = computed(() =>
  props.heard ? Math.sqrt(props.music.level.value) * props.music.volume.value : 0,
)

const words = computed(() => {
  const { on, playing, silent } = props.music
  // Why it stopped; while it is on, a problem is of another source, refused in the sheet.
  if (!on.value) return musicTrouble(props.music)
  if (!props.heard) return t('user.screens.meetCall.music.notHeard')
  if (silent.value) return t('user.screens.meetCall.music.silent')
  if (!playing.value) return t('user.screens.meetCall.music.paused')
  return t('user.screens.meetCall.music.forAll')
})
</script>

<style scoped>
.meet-strip {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  align-self: center;
  gap: var(--space-3);
  max-width: min(100%, 560px);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  font-size: var(--velo-fs-14);
  line-height: 1.35;
}

.meet-strip__words {
  min-width: 0;
}

.meet-strip__icon {
  flex-shrink: 0;
}

.meet-strip__meter {
  flex-shrink: 0;
  width: 36px;
  height: 6px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
}

.meet-strip__meter i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--velo-primary);
  transform-origin: left;
  transition: transform 100ms linear;
}
</style>
