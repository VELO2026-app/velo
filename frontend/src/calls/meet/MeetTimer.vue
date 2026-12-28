<!--
  VELO Frontend -- MeetTimer: the host's timer in a meet call (FE-517)

  A button in the header of the call that shows the time left, and a sheet to
  set it: start, pause, reset. When the time is out the host hears a chime, a
  screen reader is told once, and `telling` is true for five seconds: the call
  screen shows the line under the header (FE-548, DSGN-80). A dialog over the
  screen (`covered`) puts the line off, not the words for a screen reader. The
  counter stays at 0:00 until it is reset or started again.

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

      <VButton
        v-if="state !== 'idle'"
        variant="secondary"
        block
        data-testid="meet-timer-reset"
        @click="countdown.stop()"
      >
        {{ t('user.screens.meetCall.timer.reset') }}
      </VButton>

      <p class="meet-timer__note">{{ t('user.screens.meetCall.timer.onlyYou') }}</p>
    </div>
  </VBottomSheet>

  <!-- A child of <body>, which an open dialog leaves to a screen reader; there
       before the words, so that they are read out. -->
  <Teleport to="body">
    <span class="velo-sr-only" role="status">{{
      said ? t('user.screens.meetCall.timer.done') : ''
    }}</span>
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
  /** A dialog of the call lies over the screen. */
  covered: boolean
}>()
const emit = defineEmits<{
  /** Whether the end of the time is to be shown now. */
  telling: [on: boolean]
}>()

const PRESETS = [3, 5, 10, 15]
const MOST_MINUTES = 90
/** How long the line about the end stays on screen. */
const DONE_MS = 5000

const minutes = ref(5)
const sheetOpen = defineModel<boolean>('open', { default: false })

const chime = createChime()
const countdown = useCountdown(() => {
  // The sheet would lie over the line that says the time is out.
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

const telling = ref(false)
watch(telling, (on) => emit('telling', on))
/** The live region holds the words of this end. */
const said = ref(false)
/** The end has not had its time on screen yet. */
let owed = false
let calm: ReturnType<typeof setTimeout> | null = null

/**
 * A screen reader is told of the end at once, under a dialog too. The line takes
 * its five seconds only while it can be seen: a line already up stays up on a
 * hidden page or under a dialog and gets its full time afterwards. A hidden page
 * holds back the words as well, until the person is back.
 */
function tell(): void {
  if (calm !== null) clearTimeout(calm)
  calm = null
  if (!owed) {
    telling.value = false
    said.value = false
    return
  }
  if (isDocumentHidden()) return
  said.value = true
  if (props.covered) return
  telling.value = true
  calm = setTimeout(() => {
    owed = false
    telling.value = false
    said.value = false
  }, DONE_MS)
}
watch(state, (now) => {
  owed = now === 'done'
  tell()
})
watch(() => props.covered, tell)
onDocumentEvent('visibilitychange', tell)

onBeforeUnmount(() => {
  offDocumentEvent('visibilitychange', tell)
  if (calm !== null) clearTimeout(calm)
  // The watcher is gone by now: the line must not outlive the timer.
  if (telling.value) emit('telling', false)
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

/* A phone on its side: the header takes as little height as it can. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-timer {
    min-width: var(--velo-size-44);
    height: 32px;
  }
}
</style>
