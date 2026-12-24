<!--
  VELO Frontend -- MeetTimer: the host's timer in a meet call (FE-517)

  A button in the header of the call that shows the time left, and a sheet to
  set it: start, pause, reset. When the time is out the host hears a chime and
  the screen flashes.

  The timer lives on the host's device alone: nothing goes to the others, and
  it is gone when the call leaves the stage (the parent unmounts it). The
  parent also closes the sheet (`open`) when it has a question of its own.
-->

<template>
  <button
    type="button"
    class="meet-timer"
    :class="{ 'meet-timer--on': state !== 'idle' }"
    :aria-label="label"
    :title="label"
    data-testid="meet-timer"
    :data-state="state"
    @click="openSheet"
  >
    <IconClock :size="22" />
    <span v-if="state !== 'idle'" class="meet-timer__left" aria-hidden="true">{{ left }}</span>
  </button>

  <VBottomSheet
    :open="sheetOpen"
    :title="t('user.screens.meetCall.timer.title')"
    @close="sheetOpen = false"
  >
    <div class="meet-timer__sheet" data-testid="meet-timer-sheet">
      <template v-if="state === 'running' || state === 'paused'">
        <p class="meet-timer__big" role="timer">{{ left }}</p>
        <VButton
          v-if="state === 'running'"
          block
          data-testid="meet-timer-pause"
          @click="countdown.pause()"
          >{{ t('user.screens.meetCall.timer.pause') }}</VButton
        >
        <VButton v-else block data-testid="meet-timer-resume" @click="resume">{{
          t('user.screens.meetCall.timer.resume')
        }}</VButton>
        <VButton variant="secondary" block data-testid="meet-timer-reset" @click="countdown.stop()">
          {{ t('user.screens.meetCall.timer.reset') }}
        </VButton>
      </template>

      <template v-else>
        <div class="meet-timer__presets">
          <VChip
            v-for="preset in PRESETS"
            :key="preset"
            clickable
            :active="minutes === preset"
            :aria-pressed="minutes === preset"
            @click="minutes = preset"
            >{{ t('user.screens.meetCall.timer.minutes', { n: preset }) }}</VChip
          >
        </div>
        <div class="meet-timer__stepper">
          <button
            type="button"
            class="meet-timer__step"
            :aria-label="t('user.screens.meetCall.timer.less')"
            :disabled="minutes <= 1"
            data-testid="meet-timer-less"
            @click="minutes--"
          >
            −
          </button>
          <output class="meet-timer__big">{{
            t('user.screens.meetCall.timer.minutes', { n: minutes })
          }}</output>
          <button
            type="button"
            class="meet-timer__step"
            :aria-label="t('user.screens.meetCall.timer.more')"
            :disabled="minutes >= MOST_MINUTES"
            data-testid="meet-timer-more"
            @click="minutes++"
          >
            +
          </button>
        </div>
        <VButton block data-testid="meet-timer-start" @click="start">{{
          t('user.screens.meetCall.timer.start')
        }}</VButton>
      </template>

      <p class="meet-timer__note">{{ t('user.screens.meetCall.timer.onlyYou') }}</p>
    </div>
  </VBottomSheet>

  <!-- Above everything, and never in the way of a press. -->
  <Teleport to="body">
    <div v-if="telling" class="meet-timer-done" data-testid="meet-timer-done">
      <p class="meet-timer-done__words" role="alert">
        {{ t('user.screens.meetCall.timer.done') }}
      </p>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '@/locales'
import { VBottomSheet, VButton, VChip } from '@/components/ui'
import { IconClock } from '@/components/icons'
import { useCountdown } from '@/composables/useCountdown'
import { createChime } from '@/platform/chime'
import { isDocumentHidden, offDocumentEvent, onDocumentEvent } from '@/platform/dom'
import { formatStopwatch } from '@/utils/audio'

const props = defineProps<{
  /** The output the host chose in the call's settings. */
  speakerId: string
}>()

const PRESETS = [3, 5, 10, 15]
const MOST_MINUTES = 90
/** How long the end stays on screen. */
const DONE_MS = 5000

const minutes = ref(5)
const sheetOpen = defineModel<boolean>('open', { default: false })

const chime = createChime()
const countdown = useCountdown(() => {
  // The sheet would cover the flash.
  sheetOpen.value = false
  chime.ring()
})
const state = countdown.state

const left = computed(() => formatStopwatch(Math.ceil(countdown.leftMs.value / 1000)))

const label = computed(() => {
  if (state.value === 'running') {
    return t('user.screens.meetCall.timer.left', { time: left.value })
  }
  if (state.value === 'paused') {
    return t('user.screens.meetCall.timer.paused', { time: left.value })
  }
  if (state.value === 'done') return t('user.screens.meetCall.timer.done')
  return t('user.screens.meetCall.timer.title')
})

function openSheet(): void {
  if (state.value === 'done') countdown.stop()
  sheetOpen.value = true
}

function start(): void {
  chime.arm(props.speakerId)
  countdown.start(minutes.value * 60_000)
  sheetOpen.value = false
}

function resume(): void {
  chime.arm(props.speakerId)
  countdown.resume()
}

// Another speaker chosen while the timer runs.
watch(
  () => props.speakerId,
  (id) => chime.route(id),
)

/** The end is on screen: only while there is somebody to see it. */
const telling = ref(false)
let calm: ReturnType<typeof setTimeout> | null = null

function tell(): void {
  if (calm !== null) clearTimeout(calm)
  telling.value = state.value === 'done' && !isDocumentHidden()
  calm = telling.value ? setTimeout(() => countdown.stop(), DONE_MS) : null
}
watch(state, tell)
onDocumentEvent('visibilitychange', tell)

onBeforeUnmount(() => {
  offDocumentEvent('visibilitychange', tell)
  if (calm !== null) clearTimeout(calm)
  chime.close()
})
</script>

<style scoped>
.meet-timer {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-width: var(--velo-size-44);
  height: var(--velo-size-44);
  margin-left: auto;
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  font: inherit;
  font-size: var(--velo-fs-16);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.meet-timer--on {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.meet-timer__sheet {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  text-align: center;
}

/* One row on the narrowest phone too: equal columns. */
.meet-timer__presets {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--space-2);
}

.meet-timer__stepper {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-5);
}

.meet-timer__step {
  width: var(--velo-size-50);
  height: var(--velo-size-50);
  padding: 0;
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
  color: var(--velo-primary);
  font: inherit;
  font-size: var(--velo-fs-20);
  cursor: pointer;
}

.meet-timer__step:disabled {
  opacity: 0.4;
  cursor: default;
}

.meet-timer:focus-visible,
.meet-timer__step:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-timer__big {
  min-width: 5ch;
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-32);
  font-weight: var(--velo-fw-heading);
  font-variant-numeric: tabular-nums;
}

.meet-timer__note {
  margin: 0;
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-14);
}

.meet-timer-done {
  position: fixed;
  inset: 0;
  z-index: var(--z-toast);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  pointer-events: none;
}

/* The flash itself: once a second, well under the three a second that can
   harm (WCAG 2.3.1). */
.meet-timer-done::before {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--velo-primary);
  opacity: 0;
  animation: meet-timer-flash 1s ease-in-out 4;
}

@keyframes meet-timer-flash {
  50% {
    opacity: 0.7;
  }
}

.meet-timer-done__words {
  position: relative;
  margin: 0;
  padding: var(--space-4) var(--space-5);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  font-family: var(--font-heading);
  font-size: var(--velo-fs-32);
  font-weight: var(--velo-fw-heading);
  text-align: center;
}

@media (prefers-reduced-motion: reduce) {
  .meet-timer-done::before {
    animation: none;
    opacity: 0.35;
  }
}

/* A phone on its side: the header takes as little height as it can. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-timer {
    min-width: var(--velo-size-44);
    height: 32px;
  }
}
</style>
