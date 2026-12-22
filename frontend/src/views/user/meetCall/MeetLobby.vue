<!--
  VELO Frontend -- MeetLobby: before the call (FE-197)

  One place for three moments -- the check, the entry, waiting for the host --
  so the person's own picture never jumps or restarts between them; only the
  words beside it change. In the check: the picture as the others will see it,
  a meter that proves the microphone hears, the choice of devices, and the
  button. Waiting: a ring that breathes around the same picture, and the
  promise that the door opens by itself.
-->

<template>
  <div class="meet-lobby">
    <div
      class="meet-lobby__preview"
      :class="{ 'meet-lobby__preview--waiting': step === 'waiting' }"
    >
      <MeetTile
        :name="name"
        :avatar-url="avatarUrl"
        :video="media.picture.value"
        :mic-on="media.mic.on.value"
        mirrored
        testid="meet-preview"
      />
      <div v-if="media.asking.value" class="meet-lobby__asking" role="status">
        <VLoader :aria-label="t('user.screens.meetCall.asking')" />
        <p>{{ t('user.screens.meetCall.asking') }}</p>
      </div>
    </div>

    <div class="meet-lobby__side">
      <Transition name="meet-words" mode="out-in">
        <div :key="step" class="meet-lobby__words" role="status">
          <h1 class="meet-lobby__title">{{ words.title }}</h1>
          <p class="meet-lobby__text">{{ words.text }}</p>
        </div>
      </Transition>

      <template v-if="step === 'check'">
        <div class="meet-lobby__meter">
          <IconMic v-if="media.mic.on.value" :size="18" />
          <IconMicOff v-else :size="18" />
          <span class="meet-lobby__dots" aria-hidden="true">
            <i v-for="n in METER" :key="n" :class="{ 'is-on': n <= loud }" />
          </span>
          <span class="meet-lobby__hear">{{ hearing }}</span>
        </div>
        <!-- On a phone the choice is behind the settings button: the way in stays on screen. -->
        <MeetDevices v-if="wide" :media="media" />
        <VButton
          size="lg"
          block
          :loading="entering"
          :disabled="media.asking.value"
          data-testid="meet-enter"
          @click="emit('enter')"
        >
          {{ isHost ? t('user.screens.meetCall.startNow') : t('user.screens.meetCall.enterNow') }}
        </VButton>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton, VLoader } from '@/components/ui'
import { IconMic, IconMicOff } from '@/components/icons'
import type { MeetMedia } from '@/composables/useMeetMedia'
import MeetDevices from './MeetDevices.vue'
import MeetTile from './MeetTile.vue'

const props = defineProps<{
  step: 'check' | 'entering' | 'waiting'
  name: string
  avatarUrl: string | undefined
  isHost: boolean
  media: MeetMedia
  /** A computer's window: there is room for the lists beside the picture. */
  wide: boolean
  /** The press is being carried out (the booking is marked first). */
  entering: boolean
}>()
const emit = defineEmits<{ enter: [] }>()

/** Lamps of the meter. */
const METER = 12
/** Speech rarely gets past half of the scale: a square root spreads it out. */
const loud = computed(() =>
  props.media.mic.on.value ? Math.round(Math.sqrt(props.media.level.value) * METER) : 0,
)

const hearing = computed(() => {
  if (!props.media.mic.on.value) return t('user.screens.meetCall.micIsOff')
  return loud.value > 2
    ? t('user.screens.meetCall.hearsYou')
    : t('user.screens.meetCall.saySomething')
})

function wordsOf(): { title: string; text: string } {
  switch (props.step) {
    case 'waiting':
      return {
        title: t('user.screens.meetCall.waiting.title'),
        text: t('user.screens.meetCall.waiting.text'),
      }
    case 'entering':
      return {
        title: t('user.screens.meetCall.entering.title'),
        text: t('user.screens.meetCall.entering.text'),
      }
    case 'check':
      return {
        title: t('user.screens.meetCall.check.title'),
        text: t('user.screens.meetCall.check.text'),
      }
  }
}
const words = computed(wordsOf)
</script>

<style scoped>
.meet-lobby {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: safe center;
  gap: var(--space-5);
  height: 100%;
  overflow-y: auto;
  /* The breathing ring must not be cut by the scroller. */
  padding: var(--space-3);
}

.meet-lobby__preview {
  position: relative;
  /* The picture gives way first: on a short phone the button stays in sight. */
  flex: 0 1 48vh;
  min-height: 128px;
  max-width: 100%;
  aspect-ratio: 4 / 5;
  border-radius: var(--velo-radius-22);
}

.meet-lobby__preview--waiting::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  border: 2px solid var(--velo-primary);
  animation: meet-breath 3600ms var(--velo-ease-breath) infinite;
}

@keyframes meet-breath {
  0%,
  100% {
    transform: scale(1);
    opacity: 0.5;
  }

  50% {
    transform: scale(1.035);
    opacity: 0.12;
  }
}

.meet-lobby__asking {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: inherit;
  background: var(--velo-bg-card-solid);
  text-align: center;
}

.meet-lobby__side {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: var(--space-4);
  width: min(100%, 380px);
  /* As tall as in the check: the picture keeps its place when the meter and
     the button leave. */
  min-height: 196px;
}

.meet-lobby__words {
  text-align: center;
}

.meet-lobby__title {
  margin: 0 0 var(--space-1);
  font-family: var(--font-heading);
  font-size: var(--velo-fs-22);
  font-weight: var(--velo-fw-heading);
  line-height: 1.25;
}

.meet-lobby__text {
  margin: 0;
  color: var(--velo-text-on-bg-secondary);
  font-size: var(--velo-fs-16);
  line-height: 1.4;
  text-wrap: balance;
}

.meet-lobby__meter {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
}

.meet-lobby__dots {
  display: flex;
  align-items: center;
  gap: var(--velo-gap-3);
}

.meet-lobby__dots i {
  width: 4px;
  height: 14px;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-30);
  transition: background-color 80ms linear;
}

.meet-lobby__dots i.is-on {
  background: var(--velo-success);
}

/* The words under the meter change with every phrase; the row must not. */
.meet-lobby__hear {
  min-width: 9em;
}

@media (min-width: 900px) {
  .meet-lobby {
    flex-direction: row;
    gap: var(--space-10);
  }

  .meet-lobby__preview {
    flex: 0 1 min(58%, 720px);
    aspect-ratio: 16 / 10;
  }

  .meet-lobby__side {
    justify-content: center;
    min-height: 0;
  }

  .meet-lobby__words {
    text-align: left;
  }

  .meet-lobby__title {
    font-size: var(--velo-fs-28);
  }

  .meet-lobby__meter {
    justify-content: flex-start;
  }
}

@media (max-height: 480px) and (orientation: landscape) {
  .meet-lobby {
    flex-direction: row;
  }

  .meet-lobby__preview {
    flex: 0 1 45%;
    max-height: 100%;
    aspect-ratio: 4 / 3;
  }
}

.meet-words-enter-active,
.meet-words-leave-active {
  transition: opacity var(--velo-dur-fast) var(--velo-ease-out);
}

.meet-words-enter-from,
.meet-words-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .meet-lobby__preview--waiting::before {
    animation: none;
  }
}
</style>
