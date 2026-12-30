<!--
  VELO Frontend -- MeetMusic: the panel of the host's background music in a
  meet call (FE-547, the look of DSGN-83: FE-560)

  Not a dialog: the call goes on around it. The parent decides where it lies
  (over the people on a phone, beside them on a computer), shows it while it is
  wanted and takes it away on `close`. What goes on while it is closed is told
  by MeetMusicStrip.

  Picking a source sends nothing. Before the browser asks for a tab the panel
  says what to do in that window; a problem of the source takes the panel's
  place until it is put right.
-->

<template>
  <section
    :id="id"
    ref="panel"
    class="meet-music"
    tabindex="-1"
    :aria-labelledby="`${id}-title`"
    data-testid="meet-music-panel"
    :data-view="view"
  >
    <div class="meet-music__head">
      <h2 :id="`${id}-title`" class="meet-music__title">
        {{ t('user.screens.meetCall.music.title') }}
      </h2>
      <button
        type="button"
        class="meet-music__close"
        :aria-label="t('user.screens.meetCall.music.collapse')"
        data-testid="meet-music-close"
        @click="emit('close')"
      >
        <IconClose :size="20" />
      </button>
    </div>

    <!-- The browser cannot say more about it: the words stand above the rest. -->
    <div
      v-if="music.problem.value === 'failed'"
      class="meet-music__card meet-music__card--error"
      role="alert"
      data-testid="meet-music-trouble"
    >
      <p class="meet-music__card-text">{{ t('user.screens.meetCall.music.problem.failed') }}</p>
    </div>

    <template v-if="view === 'trouble' || view === 'silent' || view === 'unsupported'">
      <div
        class="meet-music__card meet-music__card--error"
        role="alert"
        data-testid="meet-music-trouble"
      >
        <p class="meet-music__card-title">{{ trouble.title }}</p>
        <p class="meet-music__card-text">{{ trouble.text }}</p>
      </div>
      <VButton
        v-if="view === 'silent'"
        block
        data-testid="meet-music-check"
        @click="music.listen()"
        >{{ t('user.screens.meetCall.music.checkSound') }}</VButton
      >
      <VButton
        block
        :variant="view === 'silent' ? 'secondary' : 'primary'"
        :disabled="music.busy.value"
        data-testid="meet-music-file"
        @click="chooseFile"
        >{{ t('user.screens.meetCall.music.file') }}</VButton
      >
      <VButton
        v-if="mayRetryTab"
        variant="secondary"
        block
        :disabled="music.busy.value"
        data-testid="meet-music-tab-again"
        @click="music.pickTab()"
        >{{ t('user.screens.meetCall.music.pickTabAgain') }}</VButton
      >
    </template>

    <template v-else-if="view === 'tip'">
      <p class="meet-music__text meet-music__text--lead">
        {{ t('user.screens.meetCall.music.tip.lead') }}
      </p>
      <div class="meet-music__card">
        <p class="meet-music__card-title">
          {{ t('user.screens.meetCall.music.tip.windowTitle') }}
        </p>
        <p class="meet-music__card-text">
          {{ t('user.screens.meetCall.music.tip.windowText') }}
        </p>
      </div>
      <div class="meet-music__card">
        <p class="meet-music__card-title">{{ t('user.screens.meetCall.music.tip.orderTitle') }}</p>
        <p class="meet-music__card-text">{{ t('user.screens.meetCall.music.tip.orderText') }}</p>
      </div>
      <VButton
        block
        :loading="music.busy.value"
        data-testid="meet-music-pick-tab"
        @click="music.pickTab()"
        >{{ t('user.screens.meetCall.music.pickTab') }}</VButton
      >
      <VButton
        variant="secondary"
        block
        :disabled="music.busy.value"
        data-testid="meet-music-file"
        @click="chooseFile"
        >{{ t('user.screens.meetCall.music.file') }}</VButton
      >
    </template>

    <template v-else-if="view === 'choose'">
      <p class="meet-music__text">{{ t('user.screens.meetCall.music.intro') }}</p>
      <button
        type="button"
        class="meet-music__choice"
        :disabled="music.busy.value"
        data-testid="meet-music-file"
        @click="chooseFile"
      >
        <span class="meet-music__badge"><IconFile :size="18" /></span>
        <span class="meet-music__lines">
          <span class="meet-music__name">{{ t('user.screens.meetCall.music.fileTitle') }}</span>
          <span class="meet-music__sub">{{
            computer
              ? t('user.screens.meetCall.music.fileComputer')
              : t('user.screens.meetCall.music.filePhone')
          }}</span>
        </span>
      </button>
      <button
        v-if="computer || canShareTab"
        type="button"
        class="meet-music__choice"
        :disabled="music.busy.value"
        data-testid="meet-music-tab"
        @click="step = canShareTab ? 'tip' : 'unsupported'"
      >
        <span class="meet-music__badge"><IconGlobe :size="18" /></span>
        <span class="meet-music__lines">
          <span class="meet-music__name">{{ t('user.screens.meetCall.music.tab') }}</span>
          <span class="meet-music__sub">{{ t('user.screens.meetCall.music.tabText') }}</span>
        </span>
      </button>
    </template>

    <template v-else>
      <div class="meet-music__card meet-music__source" data-testid="meet-music-source">
        <span class="meet-music__badge meet-music__badge--on-card">
          <IconFile v-if="isFile" :size="18" />
          <IconGlobe v-else :size="18" />
        </span>
        <span class="meet-music__lines">
          <span class="meet-music__name">{{ name }}</span>
          <span class="meet-music__sub">{{ kind }}</span>
        </span>
      </div>

      <template v-if="view === 'picked'">
        <div class="meet-music__card">
          <p class="meet-music__card-title">{{ t('user.screens.meetCall.music.connected') }}</p>
          <p class="meet-music__card-text">{{ t('user.screens.meetCall.music.notYet') }}</p>
        </div>
        <VButton
          block
          :loading="music.busy.value"
          data-testid="meet-music-start"
          @click="music.start()"
          >{{ t('user.screens.meetCall.music.start') }}</VButton
        >
        <VButton
          variant="secondary"
          block
          :disabled="music.busy.value"
          data-testid="meet-music-change"
          @click="step = 'choose'"
          >{{ t('user.screens.meetCall.music.change') }}</VButton
        >
      </template>

      <template v-else>
        <p
          class="meet-music__status"
          :class="{ 'meet-music__status--live': audible }"
          data-testid="meet-music-status"
        >
          <MeetMusicBars :level="audible ? loudness : null" />
          <span>{{ status }}</span>
        </p>

        <label class="meet-music__volume">
          <span class="meet-music__row">
            <span>{{ t('user.screens.meetCall.music.volume') }}</span>
            <span aria-hidden="true">{{ percent }}&nbsp;%</span>
          </span>
          <input
            class="meet-music__slider"
            type="range"
            min="0"
            max="100"
            step="5"
            :value="percent"
            :style="{ '--meet-music-fill': `${percent}%` }"
            data-testid="meet-music-volume"
            @input="onVolume"
          />
        </label>

        <template v-if="isFile">
          <div class="meet-music__row">
            <span>{{ t('user.screens.meetCall.music.repeat') }}</span>
            <VSwitch
              :model-value="music.repeat.value"
              :aria-label="t('user.screens.meetCall.music.repeat')"
              data-testid="meet-music-repeat"
              @update:model-value="music.setRepeat"
            />
          </div>
          <VButton
            variant="secondary"
            block
            data-testid="meet-music-pause"
            @click="music.playing.value ? music.pause() : music.resume()"
            >{{
              music.playing.value
                ? t('user.screens.meetCall.music.pause')
                : t('user.screens.meetCall.music.resume')
            }}</VButton
          >
        </template>
        <p v-else class="meet-music__note">{{ t('user.screens.meetCall.music.tabControls') }}</p>

        <VButton variant="danger" block data-testid="meet-music-stop" @click="music.stop()">{{
          t('user.screens.meetCall.music.stopShort')
        }}</VButton>
      </template>
    </template>

    <input
      ref="input"
      class="meet-music__input"
      type="file"
      accept="audio/*"
      tabindex="-1"
      aria-hidden="true"
      @change="onFile"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { t } from '@/locales'
import { useEscapeLayer, VButton, VSwitch } from '@/components/ui'
import { IconClose, IconFile, IconGlobe } from '@/components/icons'
import { useMediaQuery } from '@/composables/useMediaQuery'
import type { MeetMusic } from '@/composables/useMeetMusic'
import { activeHTMLElement } from '@/platform/dom'
import { canShareTabSound } from '@/platform/meet-music'
import { formatStopwatch } from '@/utils/audio'
import MeetMusicBars from './MeetMusicBars.vue'
import { musicLoudness, musicSound } from './musicSound'

const props = defineProps<{
  id: string
  music: MeetMusic
  /** The call carries what is sent: false while the connection is broken. */
  heard: boolean
}>()
const emit = defineEmits<{ close: [] }>()

const canShareTab = canShareTabSound()
/** A mouse: a computer, where a browser tab is a thing to talk about. */
const computer = useMediaQuery('(hover: hover) and (pointer: fine)')

const panel = ref<HTMLElement | null>(null)
const input = ref<HTMLInputElement | null>(null)
/** What the host asked to see in the place of the source's own view. */
const step = ref<'choose' | 'tip' | 'unsupported' | null>(null)
// A new source, or none: the panel shows where the music stands.
watch(props.music.source, () => {
  step.value = null
})

const view = computed(() => {
  const problem = props.music.problem.value
  if (problem && problem !== 'failed') return 'trouble' as const
  if (props.music.silent.value) return 'silent' as const
  if (step.value) return step.value
  if (props.music.on.value) return 'playing' as const
  return props.music.source.value ? ('picked' as const) : ('choose' as const)
})

const trouble = computed((): { title: string; text: string } => {
  if (view.value === 'unsupported') {
    return {
      title: t('user.screens.meetCall.music.unsupportedTitle'),
      text: t('user.screens.meetCall.music.unsupportedText'),
    }
  }
  const problem = props.music.problem.value
  if (problem && problem !== 'failed') {
    return {
      title: t(`user.screens.meetCall.music.problemTitle.${problem}`),
      text: t(`user.screens.meetCall.music.problem.${problem}`),
    }
  }
  return {
    title: t('user.screens.meetCall.music.silentTitle'),
    text: t('user.screens.meetCall.music.silent'),
  }
})
/** A problem of a tab leaves the tab to be asked for once more. */
const mayRetryTab = computed(
  () => canShareTab && view.value === 'trouble' && props.music.problem.value !== 'unreadable',
)

const isFile = computed(() => props.music.source.value?.kind === 'file')
const name = computed(() => {
  const source = props.music.source.value
  return source?.kind === 'file' ? source.name : t('user.screens.meetCall.music.tabPicked')
})
const kind = computed(() => {
  if (!isFile.value) return t('user.screens.meetCall.music.tab')
  const seconds = props.music.seconds.value
  return seconds === null
    ? t('user.screens.meetCall.music.fileTitle')
    : t('user.screens.meetCall.music.fileLength', { time: formatStopwatch(seconds) })
})

const percent = computed(() => Math.round(props.music.volume.value * 100))
const sound = computed(() => musicSound(props.music, props.heard))
/** Something of the source reaches the others. */
const audible = computed(() => sound.value === 'live')
const loudness = computed(() => musicLoudness(props.music))
const status = computed(() => {
  if (sound.value === 'unheard') return t('user.screens.meetCall.music.notHeard')
  if (sound.value === 'paused') return t('user.screens.meetCall.music.pausedStatus')
  if (sound.value === 'muted') return t('user.screens.meetCall.music.mutedStatus')
  // A silent tab has a view of its own: this line is not on screen then.
  return t('user.screens.meetCall.music.sending')
})

function chooseFile(): void {
  input.value?.click()
}

function onFile(event: Event): void {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  // Cleared, or the same file picked again would change nothing.
  field.value = ''
  if (file) void props.music.pickFile(file)
}

function onVolume(event: Event): void {
  props.music.setVolume(Number((event.target as HTMLInputElement).value) / 100)
}

useEscapeLayer(
  () => true,
  () => emit('close'),
)

onMounted(() => panel.value?.focus({ preventScroll: true }))
// The button that was pressed may be gone with the view it stood in.
watch(
  view,
  () => {
    const active = activeHTMLElement()
    if (!active || active === active.ownerDocument.body) {
      panel.value?.focus({ preventScroll: true })
    }
  },
  { flush: 'post' },
)
</script>

<style scoped>
.meet-music {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-4);
  border: 1px solid var(--velo-border-light);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  outline: none;
}

/* The column scrolls; its parts keep their height. */
.meet-music > * {
  flex-shrink: 0;
}

.meet-music__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.meet-music__title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: var(--velo-fs-20);
  font-weight: var(--velo-fw-medium);
}

.meet-music__close {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  padding: 0;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--velo-bg-subtle);
  color: var(--velo-text-primary);
  cursor: pointer;
}

.meet-music__text,
.meet-music__note {
  margin: 0;
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-14);
  line-height: 1.35;
}

.meet-music__text--lead {
  color: var(--velo-text-primary);
}

.meet-music__note {
  font-size: var(--velo-fs-12);
}

/* The frames draw the panel's buttons lighter than the kit's heading weight. */
.meet-music :deep(.v-btn) {
  font-weight: var(--velo-fw-medium);
}

.meet-music__card {
  padding: var(--space-3);
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-subtle);
}

.meet-music__card--error {
  background: var(--velo-error-bg);
}

.meet-music__card-title,
.meet-music__card-text {
  margin: 0;
  line-height: 1.35;
}

.meet-music__card-title {
  font-size: var(--velo-fs-14);
  font-weight: var(--velo-fw-medium);
}

.meet-music__card--error .meet-music__card-title {
  color: var(--velo-error-text);
}

.meet-music__card-text {
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-12);
}

.meet-music__card-title + .meet-music__card-text {
  margin-top: var(--space-1);
}

.meet-music__choice {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-3);
  border: 1px solid var(--velo-border);
  border-radius: var(--velo-radius-12);
  background: transparent;
  color: var(--velo-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.meet-music__choice:disabled {
  opacity: 0.5;
  cursor: default;
}

.meet-music__source {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.meet-music__badge {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  border-radius: var(--radius-full);
  background: var(--velo-bg-subtle);
}

.meet-music__badge--on-card {
  background: var(--velo-bg-card-solid);
}

.meet-music__lines {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.35;
}

.meet-music__name {
  overflow: hidden;
  font-size: var(--velo-fs-14);
  font-weight: var(--velo-fw-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meet-music__sub {
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-12);
}

.meet-music__status {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-3);
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-subtle);
  font-size: var(--velo-fs-12);
  font-weight: var(--velo-fw-medium);
}

.meet-music__status--live {
  background: var(--velo-glass-teal-30);
  color: var(--velo-success-text);
}

.meet-music__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-36);
  font-size: var(--velo-fs-14);
  font-weight: var(--velo-fw-medium);
}

.meet-music__volume {
  display: block;
}

.meet-music__slider {
  display: block;
  width: 100%;
  height: var(--velo-size-44);
  margin: 0;
  background: transparent;
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
}

.meet-music__slider::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: var(--radius-full);
  background: linear-gradient(
    to right,
    var(--velo-primary) var(--meet-music-fill),
    var(--velo-bg-subtle) var(--meet-music-fill)
  );
}

.meet-music__slider::-webkit-slider-thumb {
  width: 20px;
  height: 20px;
  margin-top: calc(var(--space-1) * -7 / 4);
  border: 1px solid var(--velo-primary);
  border-radius: var(--radius-full);
  background: var(--velo-white);
  -webkit-appearance: none;
}

.meet-music__slider::-moz-range-track {
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--velo-bg-subtle);
}

.meet-music__slider::-moz-range-progress {
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--velo-primary);
}

.meet-music__slider::-moz-range-thumb {
  width: 18px;
  height: 18px;
  border: 1px solid var(--velo-primary);
  border-radius: var(--radius-full);
  background: var(--velo-white);
}

.meet-music__close:focus-visible,
.meet-music__choice:focus-visible,
.meet-music__slider:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-music__input {
  display: none;
}
</style>
