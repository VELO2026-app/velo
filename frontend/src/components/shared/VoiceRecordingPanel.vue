<!--
  VELO Frontend -- VoiceRecordingPanel (voice input MVP, step 1)

  The composer field's stand-in while a voice take is live. Lives INSIDE the
  composer's glass field, in the textarea's geometry -- the row never changes
  shape (§5 of the task): [✕] [green pulsing dot + M:SS] ......... [⏹ disc].

  recording:  dot beats softly (opacity pulse, no layout animation), the
              stopwatch counts up tabular-nums; ✕ emits `cancel`, ⏹ `stop`.
  processing: the indicator group swaps to the transcribing label
              (i18n:voice.transcribing) + VLoader and BOTH
              buttons go disabled -- the row is honestly frozen until the
              caller produces a transcript or an error toast.

  `compact` mirrors the composer's capsule mode (single-line field): 36px
  discs instead of 44px, same 44px tappable skirt (FE-26 contract).

  `plate` (FE-305, design "Check-in / Comment Field", state Recording): the same
  row for a comment field whose plate stays visible above it. Cancel is an
  outlined 40px circle, the dot and the stopwatch wear the text colour, the
  stopwatch is the Body role, and the stop disc shows the mic glyph (the design's
  recording row keeps the microphone where the idle one had it). Dot -> stopwatch
  is --velo-gap-10, cancel -> dot --space-4, both the grid's own steps. Every
  value is a token, so each skin keeps its own palette; the default row (composer,
  diary) is untouched.

  Clicks STOP at this panel's root on purpose: the panel replaces the
  textarea inside the composer's clickable field, and a bubbling ✕/⏹ tap
  would reach the field's focus handler and raise the keyboard mid-take (the
  guard there can lose the race once the take's state has cleared).
-->

<template>
  <div
    class="voice-panel"
    :class="{ 'voice-panel--compact': compact, 'voice-panel--plate': plate }"
    data-testid="voice-panel"
    @click.stop
  >
    <button
      type="button"
      class="voice-panel__ghost"
      :aria-label="t('voice.cancelAria')"
      :disabled="!recording"
      data-testid="voice-cancel"
      @click="emit('cancel')"
    >
      <IconClose :size="compact ? 18 : 20" />
    </button>

    <div v-if="recording" class="voice-panel__indicators">
      <span class="voice-panel__dot" aria-hidden="true" />
      <span
        class="voice-panel__time"
        :class="{ 'velo-type-body': plate }"
        data-testid="voice-elapsed"
      >
        {{ formattedTime }}
      </span>
    </div>
    <div v-else class="voice-panel__indicators" data-testid="voice-busy">
      <span class="voice-panel__busy" :class="{ 'velo-type-body': plate }">{{
        t('voice.transcribing')
      }}</span>
      <VLoader size="sm" />
    </div>

    <button
      type="button"
      class="voice-panel__disc"
      :aria-label="t('voice.stopAria')"
      :disabled="!recording"
      data-testid="voice-stop"
      @click="emit('stop')"
    >
      <IconMic v-if="plate" :size="20" />
      <IconStop v-else :size="compact ? 16 : 18" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { IconClose, IconMic, IconStop } from '@/components/icons'
import { VLoader } from '@/components/ui'
import { formatStopwatch } from '@/utils/audio'

const props = withDefaults(
  defineProps<{
    /** Live phase: recording shows the dot/stopwatch, processing the busy row. */
    state: 'recording' | 'processing'
    elapsedSec: number
    /** Composer's capsule mode -- 36px discs on the slim single-line band. */
    compact?: boolean
    /** A comment field's plate (the `alt` Check-in): 40px discs, outlined cancel, mic glyph on the stop disc. */
    plate?: boolean
  }>(),
  { compact: false, plate: false },
)

const emit = defineEmits<{
  cancel: []
  stop: []
}>()

const recording = computed(() => props.state === 'recording')
const formattedTime = computed(() => formatStopwatch(props.elapsedSec))
</script>

<style scoped>
.voice-panel {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  /* Fills the textarea's band: the field's own min-height keeps the row, the
     panel only centres inside it -- zero geometry change on mount/unmount. */
  align-self: stretch;
}

.voice-panel__ghost,
.voice-panel__disc {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: opacity var(--transition-fast);
}

/* Capsule mode: the 36px discs the single-line composer uses, with the same
   -4px invisible skirt growing the tap target back to 44px (FE-26). */
.voice-panel--compact .voice-panel__ghost,
.voice-panel--compact .voice-panel__disc {
  width: 36px;
  height: 36px;
  /* [FE-26 kept] the skirt below is pure hit area on an already-positioned element. */
  position: relative;
}

.voice-panel--compact .voice-panel__ghost::after,
.voice-panel--compact .voice-panel__disc::after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--space-1));
}

/* ✕: a bare glyph, no filled disc -- the stop control is THE disc of this
   row, matching the composer's send/mic disc language. */
.voice-panel__ghost {
  background: transparent;
  color: var(--velo-text-secondary);
}

.voice-panel__disc {
  margin-left: auto;
  background: var(--velo-nav-active-bg);
  color: var(--velo-white);
  position: relative;
  z-index: 1;
}

.voice-panel__ghost:disabled,
.voice-panel__disc:disabled {
  opacity: 0.5;
  cursor: default;
}

.voice-panel__indicators {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

/* Green "recording" dot: soft opacity pulse only -- nothing moves, nothing
   re-lays-out. Teal-600 is the readable green of the success family. */
.voice-panel__dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--velo-teal-600);
  animation: voice-panel-dot-pulse 1.6s ease-in-out infinite;
}

@keyframes voice-panel-dot-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.voice-panel__time {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  /* The stopwatch must not breathe with digit changes. */
  font-variant-numeric: tabular-nums;
}

.voice-panel__busy {
  font-family: var(--font-body);
  color: var(--velo-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The row's own text size; the plate row takes the Body role instead (the
   `velo-type-body` class on the element), so these two stay off it. */
.voice-panel:not(.voice-panel--plate) .voice-panel__time,
.voice-panel:not(.voice-panel--plate) .voice-panel__busy {
  font-size: var(--velo-fs-16);
  letter-spacing: 0.32px;
}

/* === plate (FE-305): design "Check-in / Comment Field", state Recording === */
.voice-panel--plate {
  /* cancel -> indicator group */
  gap: var(--space-4);
}

.voice-panel--plate .voice-panel__indicators {
  /* dot -> stopwatch */
  gap: var(--velo-gap-10);
}

.voice-panel--plate .voice-panel__ghost,
.voice-panel--plate .voice-panel__disc {
  width: var(--velo-size-40);
  height: var(--velo-size-40);
  /* [FE-26 kept] pure hit area: the 40px disc stays a 44px tap target. */
  position: relative;
}

.voice-panel--plate .voice-panel__ghost::after,
.voice-panel--plate .voice-panel__disc::after {
  content: '';
  position: absolute;
  inset: calc(-2 * var(--space-hairline));
}

/* Cancel: an outlined circle in the text colour (the design's 1px stroke). */
.voice-panel--plate .voice-panel__ghost {
  border: var(--space-hairline) solid var(--velo-text-primary);
  color: var(--velo-text-primary);
}

.voice-panel--plate .voice-panel__dot {
  background: var(--velo-text-primary);
}
</style>
