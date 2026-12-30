<!--
  VELO Frontend -- MeetMusicStrip: what goes on with the music (FE-547, the look
  of DSGN-83: FE-560)

  A card under the header of the host's call, always there: what the music does
  and, under it, what the others hear. While the music is in the call, one press
  stops it: the panel it was started from may be closed, and the microphone off.

  `heard` is false while the call itself is broken: the music plays on the
  host's device, and nobody receives it. `mic` says whether the voice goes too.
-->

<template>
  <div
    class="meet-strip"
    :class="{ 'meet-strip--quiet': !music.on.value && !music.problem.value }"
    data-testid="meet-music-strip"
  >
    <MeetMusicBars v-if="live" class="meet-strip__bars" :level="loudness" />
    <div class="meet-strip__words" role="status">
      <p class="meet-strip__title" :class="{ 'meet-strip__title--live': live }">{{ title }}</p>
      <p v-if="hears" class="meet-strip__hears">{{ hears }}</p>
    </div>
    <VButton
      v-if="music.on.value"
      class="meet-strip__stop"
      size="sm"
      variant="danger"
      data-testid="meet-music-strip-stop"
      :aria-label="t('user.screens.meetCall.music.stop')"
      @click="music.stop()"
      >{{ t('user.screens.meetCall.music.stopShort') }}</VButton
    >
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton } from '@/components/ui'
import type { MeetMusic } from '@/composables/useMeetMusic'
import MeetMusicBars from './MeetMusicBars.vue'

const props = defineProps<{ music: MeetMusic; heard: boolean; mic: boolean }>()

/** The others get the music right now. */
const live = computed(
  () =>
    props.heard &&
    props.music.on.value &&
    props.music.playing.value &&
    !props.music.silent.value &&
    props.music.volume.value > 0,
)

/** What goes to the others: the source as loud as the host made it. */
const loudness = computed(() => Math.sqrt(props.music.level.value) * props.music.volume.value)

const title = computed(() => {
  const { on, playing, silent, volume, problem, stopped } = props.music
  if (!on.value) {
    if (problem.value === 'ended') return t('user.screens.meetCall.music.strip.lost')
    return stopped.value
      ? t('user.screens.meetCall.music.strip.stopped')
      : t('user.screens.meetCall.music.strip.off')
  }
  if (!props.heard) return t('user.screens.meetCall.music.notHeard')
  if (silent.value) return t('user.screens.meetCall.music.strip.noSound')
  if (!playing.value) return t('user.screens.meetCall.music.paused')
  if (volume.value === 0) return t('user.screens.meetCall.music.strip.muted')
  return t('user.screens.meetCall.music.strip.live')
})

/** The second line; nothing while the call is broken and nobody hears anything. */
const hears = computed(() => {
  if (props.music.on.value && !props.heard) return ''
  if (live.value) {
    return props.mic
      ? t('user.screens.meetCall.music.hears.both')
      : t('user.screens.meetCall.music.forAll')
  }
  return props.mic
    ? t('user.screens.meetCall.music.hears.voice')
    : t('user.screens.meetCall.music.hears.none')
})
</script>

<style scoped>
.meet-strip {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--velo-gap-10);
  padding: var(--velo-inset-12);
  border: 1px solid var(--velo-border-light);
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-card-solid);
}

.meet-strip__bars {
  color: var(--velo-success-text);
}

.meet-strip__words {
  flex: 1;
  min-width: 0;
  line-height: 1.35;
}

.meet-strip__title,
.meet-strip__hears {
  margin: 0;
}

.meet-strip__title {
  font-size: var(--velo-fs-14);
  font-weight: var(--velo-fw-medium);
}

.meet-strip__title--live {
  color: var(--velo-success-text);
}

.meet-strip__hears {
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-12);
}

.meet-strip__stop {
  flex-shrink: 0;
}

/* The narrowest phone: the words keep their room. */
@media (max-width: 359px) {
  .meet-strip {
    gap: var(--space-2);
    padding: var(--space-2);
  }

  .meet-strip__title {
    font-size: var(--velo-fs-12);
  }

  .meet-strip__hears {
    font-size: var(--velo-fs-10);
  }
}

/* A phone on its side: the height goes to the people while there is nothing to
   tell. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-strip--quiet {
    display: none;
  }

  .meet-strip {
    padding-block: var(--space-1);
  }
}
</style>
