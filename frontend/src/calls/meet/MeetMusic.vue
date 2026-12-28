<!--
  VELO Frontend -- MeetMusic: the host's background music in a meet call (FE-547)

  A button in the header of the call, beside the timer, and a sheet: pick a
  file or a browser tab, play it to everybody, change its volume, stop it.
  Picking plays nothing. What goes on while the sheet is closed is told by
  MeetMusicStrip.

  The tab is offered only where the browser can give its sound (`canShareTab`).
  The parent closes the sheet (`open`) when it has a question of its own.
-->

<template>
  <button
    type="button"
    class="meet-music"
    :class="{ 'meet-music--on': music.on.value }"
    :aria-label="label"
    :title="label"
    data-testid="meet-music"
    :data-state="music.on.value ? 'on' : 'off'"
    @click="open = true"
  >
    <IconMusic :size="22" />
  </button>

  <VBottomSheet :open="open" :title="t('user.screens.meetCall.music.title')" @close="shut">
    <div class="meet-music__sheet" data-testid="meet-music-sheet">
      <p v-if="trouble" class="meet-music__trouble" role="alert" data-testid="meet-music-trouble">
        {{ trouble }}
      </p>

      <p v-if="music.source.value" class="meet-music__source" data-testid="meet-music-source">
        <IconMusic :size="20" />
        <span class="meet-music__name">{{ name }}</span>
      </p>

      <template v-if="music.on.value">
        <VButton
          v-if="isFile"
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
        <p v-else class="meet-music__note">{{ t('user.screens.meetCall.music.tabControls') }}</p>
      </template>

      <template v-if="music.source.value">
        <label class="meet-music__row">
          <span>{{ t('user.screens.meetCall.music.volume') }}</span>
          <input
            class="meet-music__volume"
            type="range"
            min="0"
            max="100"
            step="5"
            :value="Math.round(music.volume.value * 100)"
            data-testid="meet-music-volume"
            @input="onVolume"
          />
        </label>
        <div v-if="isFile" class="meet-music__row">
          <span>{{ t('user.screens.meetCall.music.repeat') }}</span>
          <VSwitch
            :model-value="music.repeat.value"
            :aria-label="t('user.screens.meetCall.music.repeat')"
            data-testid="meet-music-repeat"
            @update:model-value="music.setRepeat"
          />
        </div>
      </template>

      <VButton
        v-if="music.on.value"
        variant="danger"
        block
        data-testid="meet-music-stop"
        @click="music.stop()"
        >{{ t('user.screens.meetCall.music.stop') }}</VButton
      >
      <VButton
        v-else-if="music.source.value"
        block
        :loading="music.busy.value"
        data-testid="meet-music-start"
        @click="music.start()"
        >{{ t('user.screens.meetCall.music.start') }}</VButton
      >

      <template v-if="!music.on.value || music.silent.value">
        <VButton
          :variant="music.source.value ? 'secondary' : 'primary'"
          block
          :disabled="music.busy.value"
          data-testid="meet-music-file"
          @click="input?.click()"
          >{{
            isFile
              ? t('user.screens.meetCall.music.otherFile')
              : t('user.screens.meetCall.music.file')
          }}</VButton
        >
        <template v-if="canShareTab">
          <VButton
            variant="secondary"
            block
            :disabled="music.busy.value"
            data-testid="meet-music-tab"
            @click="music.pickTab()"
            >{{ t('user.screens.meetCall.music.tab') }}</VButton
          >
          <p class="meet-music__note">{{ t('user.screens.meetCall.music.tabHint') }}</p>
        </template>
      </template>

      <p class="meet-music__note">{{ t('user.screens.meetCall.music.headphones') }}</p>
      <input
        ref="input"
        class="meet-music__input"
        type="file"
        accept="audio/*"
        tabindex="-1"
        aria-hidden="true"
        @change="onFile"
      />
    </div>
  </VBottomSheet>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '@/locales'
import { VBottomSheet, VButton, VSwitch } from '@/components/ui'
import { IconMusic } from '@/components/icons'
import type { MeetMusic } from '@/composables/useMeetMusic'
import { canShareTabSound } from '@/platform/meet-music'

const props = defineProps<{ music: MeetMusic }>()
const open = defineModel<boolean>('open', { default: false })

const canShareTab = canShareTabSound()
const input = ref<HTMLInputElement | null>(null)

const isFile = computed(() => props.music.source.value?.kind === 'file')
const name = computed(() => {
  const source = props.music.source.value
  return source?.kind === 'file' ? source.name : t('user.screens.meetCall.music.tabPicked')
})
const label = computed(() =>
  props.music.on.value
    ? t('user.screens.meetCall.music.forAll')
    : t('user.screens.meetCall.music.title'),
)
const trouble = computed(() => {
  const { problem, silent } = props.music
  if (problem.value) return t(`user.screens.meetCall.music.problem.${problem.value}`)
  return silent.value ? t('user.screens.meetCall.music.silent') : null
})

function shut(): void {
  open.value = false
  props.music.dismiss()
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
</script>

<style scoped>
.meet-music {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-44);
  height: var(--velo-size-44);
  padding: 0;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
  cursor: pointer;
}

.meet-music--on {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

.meet-music__sheet {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.meet-music__source {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-width: 0;
  margin: 0;
  font-size: var(--velo-fs-17);
}

.meet-music__source svg {
  flex-shrink: 0;
}

.meet-music__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meet-music__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-44);
  font-size: var(--velo-fs-16);
}

.meet-music__volume {
  flex: 1;
  min-width: 0;
  max-width: 260px;
  height: var(--velo-size-44);
  margin: 0;
  accent-color: var(--velo-primary);
  cursor: pointer;
}

.meet-music:focus-visible,
.meet-music__volume:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.meet-music__note,
.meet-music__trouble {
  margin: 0;
  font-size: var(--velo-fs-14);
  line-height: 1.4;
  text-align: center;
}

.meet-music__note {
  color: var(--velo-text-secondary);
}

.meet-music__trouble {
  color: var(--velo-danger-text);
}

.meet-music__input {
  display: none;
}

/* A phone on its side: the header takes as little height as it can. */
@media (max-height: 480px) and (orientation: landscape) {
  .meet-music {
    height: 32px;
  }
}
</style>
