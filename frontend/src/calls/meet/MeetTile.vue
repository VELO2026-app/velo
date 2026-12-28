<!--
  VELO Frontend -- MeetTile: one person of a meet call (FE-197)

  The picture, or the avatar while there is none, with the name on a plate in
  the corner. Speaking is shown twice, never by colour alone: a ring around
  the tile and moving bars on the plate. `mirrored` is for the person's own
  camera: they expect a mirror.
-->

<template>
  <div
    class="meet-tile"
    :class="{ 'meet-tile--speaking': speaking, 'meet-tile--compact': compact }"
    :data-testid="testid"
  >
    <Transition name="meet-tile-picture">
      <MeetSink
        v-if="video"
        kind="video"
        class="meet-tile__video"
        :class="{ 'meet-tile__video--mirrored': mirrored }"
        :track="video"
      />
    </Transition>
    <div v-if="!video" class="meet-tile__empty">
      <VAvatar :name="initialsOf || name" :url="avatarUrl" :size="compact ? 'md' : 'xl'" />
    </div>
    <div class="meet-tile__plate">
      <span v-if="speaking" class="meet-tile__bars" aria-hidden="true"><i /><i /><i /></span>
      <IconMicOff v-else-if="!micOn" class="meet-tile__muted" :size="compact ? 12 : 15" />
      <span class="meet-tile__name">{{ name }}</span>
      <span v-if="isHost && !compact" class="meet-tile__host">{{
        t('user.screens.meetCall.host')
      }}</span>
      <span v-if="!micOn" class="meet-tile__sr">{{ t('user.screens.meetCall.micIsOff') }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VAvatar } from '@/components/ui'
import { IconMicOff } from '@/components/icons'
import type { MeetTrack } from '@/platform/meet-call'
import MeetSink from './MeetSink.vue'

withDefaults(
  defineProps<{
    /** What the plate says. */
    name: string
    /** Whose initials stand in for the picture, where the plate says "you". */
    initialsOf?: string
    avatarUrl?: string | undefined
    video: MeetTrack | null
    micOn: boolean
    speaking?: boolean
    isHost?: boolean
    mirrored?: boolean
    /** A small tile: the strip, the person's own corner. */
    compact?: boolean
    testid?: string
  }>(),
  {
    initialsOf: '',
    avatarUrl: undefined,
    speaking: false,
    isHost: false,
    mirrored: false,
    compact: false,
    testid: 'meet-tile',
  },
)
</script>

<style scoped>
.meet-tile {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  isolation: isolate;
  container-type: size;
}

.meet-tile--compact {
  border-radius: var(--radius-md);
}

/* The ring lies over the picture and takes no room: the tiles do not move
   when somebody starts to speak. */
.meet-tile::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 2;
  border-radius: inherit;
  border: 3px solid var(--velo-success);
  opacity: 0;
  transition: opacity var(--velo-dur-base) var(--velo-ease-out);
  pointer-events: none;
}

.meet-tile--speaking::after {
  opacity: 1;
}

.meet-tile__video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  /* A little over the edge: a fractional tile must not show a line of its ground. */
  transform: scale(1.01);
}

.meet-tile__video--mirrored {
  transform: scale(-1.01, 1.01);
}

.meet-tile__empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.meet-tile__plate {
  position: absolute;
  left: var(--space-2);
  bottom: var(--space-2);
  z-index: 1;
  display: flex;
  align-items: center;
  gap: var(--velo-gap-6);
  max-width: calc(100% - 2 * var(--space-2));
  padding: var(--space-1) var(--velo-radius-10);
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  font-size: var(--velo-fs-14);
  line-height: 1.3;
}

.meet-tile--compact .meet-tile__plate {
  left: var(--space-1);
  bottom: var(--space-1);
  max-width: calc(100% - 2 * var(--space-1));
  padding: var(--velo-gap-2) var(--space-2);
  font-size: var(--velo-fs-12);
}

.meet-tile__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meet-tile__host {
  flex-shrink: 0;
  color: var(--velo-text-secondary);
}

/* On a narrow tile the name matters more than the role. */
@container (max-width: 210px) {
  .meet-tile__host {
    display: none;
  }
}

.meet-tile__muted {
  flex-shrink: 0;
  color: var(--velo-danger-text);
}

.meet-tile__bars {
  display: flex;
  align-items: center;
  gap: var(--velo-gap-2);
  height: 12px;
  flex-shrink: 0;
}

.meet-tile__bars i {
  width: 3px;
  height: 100%;
  border-radius: var(--radius-full);
  /* On the plate, so in the colour of its words: the ring is what carries the
     skin's accent over the picture (DSGN-80). */
  background: var(--velo-text-primary);
  transform: scaleY(0.4);
  animation: meet-bars 900ms var(--velo-ease-breath) infinite alternate;
}

.meet-tile__bars i:nth-child(2) {
  animation-delay: -300ms;
}

.meet-tile__bars i:nth-child(3) {
  animation-delay: -600ms;
}

@keyframes meet-bars {
  to {
    transform: scaleY(1);
  }
}

.meet-tile__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.meet-tile-picture-enter-active {
  transition: opacity var(--velo-dur-base) var(--velo-ease-out);
}

.meet-tile-picture-enter-from {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .meet-tile__bars i {
    animation: none;
    transform: scaleY(0.8);
  }
}
</style>
