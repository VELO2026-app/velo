<!--
  VELO Frontend -- MeetStage: the people of a meet call (FE-197)

  Four arrangements, chosen by who is here and by `view`:
    alone -- the person's own picture on the whole stage
    pair  -- the other one on the whole stage, oneself in a corner
    grid  -- equal tiles, as large as the stage allows
    focus -- one on the main place, everybody else in a strip: under it on a
             phone, beside it on a computer

  Who is on the main place: the pinned one; otherwise the host for a
  participant (they came to see the host), and whoever spoke last for the
  host. A press on a tile pins it, a press on the pinned one lets it go.
-->

<template>
  <div ref="stage" class="meet-stage" :class="`meet-stage--${shape}`" :data-shape="shape">
    <template v-if="shape === 'alone' || shape === 'pair'">
      <MeetTile v-bind="(shape === 'alone' ? self : tiles[0]!).tile" class="meet-stage__whole" />
      <MeetPip v-if="shape === 'pair'">
        <MeetTile v-bind="self.tile" compact testid="meet-self" />
      </MeetPip>
    </template>

    <TransitionGroup
      v-else-if="shape === 'grid'"
      tag="div"
      name="meet-people"
      class="meet-stage__grid"
      :class="{ 'meet-stage__grid--scrolls': grid.scrolls }"
      :style="{
        '--tile-w': `${grid.width}px`,
        '--tile-h': `${grid.height}px`,
        maxWidth: gridWidth,
      }"
    >
      <div v-for="one in [...tiles, self]" :key="one.id" class="meet-stage__cell">
        <component
          :is="one.id ? 'button' : 'div'"
          class="meet-stage__press"
          v-bind="one.id ? pressable(one.tile.name) : {}"
          @click="one.id && emit('pin', one.id)"
        >
          <MeetTile v-bind="one.tile" :compact="grid.width < 150" />
        </component>
      </div>
    </TransitionGroup>

    <template v-else>
      <div class="meet-stage__main">
        <component
          :is="pinned ? 'button' : 'div'"
          class="meet-stage__press"
          v-bind="
            pinned
              ? {
                  type: 'button',
                  'aria-label': t('user.screens.meetCall.unpin', { name: main.tile.name }),
                }
              : {}
          "
          @click="pinned && emit('pin', null)"
        >
          <MeetTile v-bind="main.tile" :key="main.id" testid="meet-main" />
        </component>
      </div>
      <TransitionGroup tag="div" name="meet-people" class="meet-stage__strip">
        <div v-for="one in others" :key="one.id" class="meet-stage__small">
          <component
            :is="one.id ? 'button' : 'div'"
            class="meet-stage__press"
            v-bind="one.id ? pressable(one.tile.name) : {}"
            @click="one.id && emit('pin', one.id)"
          >
            <MeetTile v-bind="one.tile" compact />
          </component>
        </div>
      </TransitionGroup>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { t } from '@/locales'
import { useElementSize } from '@/composables/useElementSize'
import type { MeetPerson, MeetPicture, MeetTrack } from '@/platform/meet-call'
import MeetPip from './MeetPip.vue'
import MeetTile from './MeetTile.vue'
import { fitTiles } from './tileLayout'

const props = defineProps<{
  people: MeetPerson[]
  /** The person themself, as their own tile shows them. */
  me: { name: string; avatarUrl: string | undefined; video: MeetTrack | null; micOn: boolean }
  isHost: boolean
  hostAvatarUrl: string | undefined
  view: 'grid' | 'focus'
  pinned: string | null
  speaking: ReadonlySet<string>
  selfSpeaking: boolean
  mainSpeaker: string | null
}>()
const emit = defineEmits<{ pin: [id: string | null]; picture: [picture: MeetPicture] }>()

/** The gap between tiles, px: --space-2. */
const GAP = 8
/** Pictures received at once; the bridge picks those who speak. */
const MOST_PICTURES = 16

const stage = ref<HTMLElement | null>(null)
const size = useElementSize(stage)

/** The person themself has no id: they cannot be pinned. */
const self = computed(() => ({
  id: '',
  tile: {
    name: t('user.screens.meetCall.you'),
    initialsOf: props.me.name,
    avatarUrl: props.me.avatarUrl,
    video: props.me.video,
    micOn: props.me.micOn,
    speaking: props.selfSpeaking,
    // "You" and the word for the host do not make a phrase.
    isHost: false,
    mirrored: true,
  },
}))

const tiles = computed(() =>
  props.people.map((p) => ({
    id: p.id,
    tile: {
      name: p.name ?? t('user.screens.meetCall.guest'),
      initialsOf: p.name ?? t('user.screens.meetCall.guest'),
      avatarUrl: p.isHost ? props.hostAvatarUrl : undefined,
      video: p.video,
      micOn: p.micOn,
      speaking: props.speaking.has(p.id),
      isHost: p.isHost,
      mirrored: false,
    },
  })),
)

const shape = computed(() => {
  if (tiles.value.length === 0) return 'alone'
  if (tiles.value.length === 1) return 'pair'
  return props.view
})

const main = computed(() => {
  const by = (id: string | null) => tiles.value.find((one) => one.id === id)
  return (
    by(props.pinned) ??
    (props.isHost ? undefined : tiles.value.find((one) => one.tile.isHost)) ??
    by(props.mainSpeaker) ??
    tiles.value[0] ??
    self.value
  )
})
const others = computed(() => [
  ...tiles.value.filter((one) => one.id !== main.value.id),
  self.value,
])

const grid = computed(() => fitTiles(tiles.value.length + 1, size.value, GAP))
/** Rows break where the arrangement says, and a short last row stays centred. */
const gridWidth = computed(
  () =>
    `${Math.ceil(grid.value.columns * grid.value.width + (grid.value.columns - 1) * GAP) + 1}px`,
)

function pressable(name: string): Record<string, string> {
  return { type: 'button', 'aria-label': t('user.screens.meetCall.pin', { name }) }
}

/** Ask for no more than the screen shows: a phone's battery and network pay for it. */
const picture = computed((): MeetPicture => {
  const large = shape.value === 'pair' || shape.value === 'focus'
  const main_ = shape.value === 'pair' ? tiles.value[0] : main.value
  return {
    limit: MOST_PICTURES,
    height: large || tiles.value.length > 5 ? 180 : 360,
    main: large && main_ ? { id: main_.id, height: 720 } : null,
  }
})
watch(
  () => JSON.stringify(picture.value),
  () => emit('picture', picture.value),
  { immediate: true },
)
</script>

<style scoped>
.meet-stage {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.meet-stage--grid {
  display: flex;
  overflow-y: auto;
}

/* No scrollbar where nothing scrolls. When a line takes height from the stage
   (the connection, the end of the timer), the tiles follow one layout later; a
   bar that comes and goes in between changes the width inside the size
   observer's delivery, which is the "ResizeObserver loop" error the app
   reports. */
.meet-stage--grid:not(:has(.meet-stage__grid--scrolls)) {
  overflow: hidden;
}

.meet-stage__grid {
  display: flex;
  flex-wrap: wrap;
  align-content: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 100%;
  margin: auto;
}

.meet-stage__grid--scrolls {
  align-content: flex-start;
}

.meet-stage__cell {
  width: var(--tile-w);
  height: var(--tile-h);
}

.meet-stage__press {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--velo-radius-22);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
}

button.meet-stage__press {
  cursor: pointer;
}

.meet-stage__press:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-stage--focus {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.meet-stage__main {
  flex: 1;
  min-height: 0;
}

.meet-stage__strip {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
  overflow-x: auto;
  scrollbar-width: none;
}

.meet-stage__small {
  flex-shrink: 0;
  width: 92px;
  height: 116px;
}

/* Few people: the strip sits under the middle of the main picture. Auto
   margins, not justify-content: a long strip must still scroll to its start. */
.meet-stage__small:first-child {
  margin-left: auto;
}

.meet-stage__small:last-child {
  margin-right: auto;
}

@media (min-width: 900px) {
  .meet-stage--focus {
    flex-direction: row;
  }

  .meet-stage__main {
    min-width: 0;
  }

  .meet-stage__strip {
    flex-direction: column;
    width: 212px;
    overflow: hidden auto;
  }

  .meet-stage__small {
    width: 100%;
    height: auto;
    aspect-ratio: 16 / 10;
  }

  .meet-stage__small:first-child {
    margin: auto 0 0;
  }

  .meet-stage__small:last-child {
    margin: 0 0 auto;
  }
}

/* A phone on its side: height is what is missing. A picture stretched over the
   whole width would show a forehead and a chin; it stops at a film frame. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-stage__whole,
  .meet-stage__main .meet-stage__press {
    max-width: calc(100cqh * 16 / 9);
    margin: 0 auto;
  }

  .meet-stage--focus {
    flex-direction: row;
  }

  .meet-stage__strip {
    flex-direction: column;
    overflow: hidden auto;
  }

  .meet-stage__small {
    width: 120px;
    height: 76px;
  }

  .meet-stage__small:first-child,
  .meet-stage__small:last-child {
    margin: 0;
  }
}

.meet-people-enter-active,
.meet-people-move {
  transition:
    transform var(--velo-dur-base) var(--velo-ease-out),
    opacity var(--velo-dur-base) var(--velo-ease-out);
}

.meet-people-enter-from {
  opacity: 0;
  transform: scale(0.92);
}

@media (prefers-reduced-motion: reduce) {
  .meet-people-enter-active,
  .meet-people-move {
    transition: none;
  }
}
</style>
