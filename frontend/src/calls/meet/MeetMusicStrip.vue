<!--
  VELO Frontend -- MeetMusicStrip: what goes on with the music (FE-547, the look
  of DSGN-83: FE-560)

  A card under the header of the host's call, always there: what the music does
  and, under it, what the others hear. While the music is in the call, one press
  stops it: the panel it was started from may be closed, and the microphone off.

  `heard` is false while the call itself is broken: the music plays on the
  host's device, and nobody receives it. `mic` says whether the voice goes too.
  `open` says whether the panel is on screen: a music that broke names its
  reason here, unless the panel beside is telling a start that failed.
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
import { musicLoudness, musicSound } from './musicSound'

const props = defineProps<{
  music: MeetMusic
  heard: boolean
  mic: boolean
  open: boolean
}>()

const sound = computed(() => musicSound(props.music, props.heard))
/** The others get the music right now. */
const live = computed(() => props.music.on.value && sound.value === 'live')
const loudness = computed(() => musicLoudness(props.music))

/**
 * Why there is no music, while its problem is still to be read. A start that
 * failed under the open panel is not told twice: DSGN-83 keeps "the music is
 * off" over it.
 */
const reason = computed(() => {
  const problem = props.music.problem.value
  if (!problem) return null
  if (problem === 'ended') return t('user.screens.meetCall.music.strip.lost')
  if (props.open && !props.music.stopped.value) return null
  return problem === 'failed'
    ? t('user.screens.meetCall.music.problem.failed')
    : t(`user.screens.meetCall.music.problemTitle.${problem}`)
})

const title = computed(() => {
  if (!props.music.on.value) {
    if (reason.value) return reason.value
    return props.music.stopped.value
      ? t('user.screens.meetCall.music.strip.stopped')
      : t('user.screens.meetCall.music.strip.off')
  }
  if (sound.value === 'unheard') return t('user.screens.meetCall.music.notHeard')
  if (sound.value === 'silent') return t('user.screens.meetCall.music.strip.noSound')
  if (sound.value === 'paused') return t('user.screens.meetCall.music.paused')
  if (sound.value === 'muted') return t('user.screens.meetCall.music.strip.muted')
  return t('user.screens.meetCall.music.strip.live')
})

/** The second line; nothing while the call is broken and nobody hears anything. */
const hears = computed(() => {
  if (!props.heard) return ''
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

/* The frames draw it lighter than the kit's heading weight. */
.meet-strip :deep(.v-btn) {
  font-weight: var(--velo-fw-medium);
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
