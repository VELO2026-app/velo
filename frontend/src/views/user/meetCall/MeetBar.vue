<!--
  VELO Frontend -- MeetBar: the controls of a meet call (FE-197)

  Microphone, camera, arrangement, settings, leave -- in this order on every
  screen of the call, so the hand finds them without looking. The arrangement
  is offered only where there is something to arrange (`canArrange`).
-->

<template>
  <div class="meet-bar" role="toolbar" :aria-label="t('user.screens.meetCall.controls')">
    <MeetRoundButton
      :label="
        media.mic.on.value
          ? t('user.screens.meetCall.turnMicOff')
          : t('user.screens.meetCall.turnMicOn')
      "
      :caption="t('user.screens.meetCall.mic')"
      :off="!media.mic.on.value"
      :alert="media.mic.problem.value !== null"
      :busy="media.mic.busy.value"
      data-testid="meet-mic"
      @click="media.toggle('mic')"
    >
      <IconMic v-if="media.mic.on.value" :size="22" />
      <IconMicOff v-else :size="22" />
    </MeetRoundButton>
    <MeetRoundButton
      :label="
        media.camera.on.value
          ? t('user.screens.meetCall.turnCameraOff')
          : t('user.screens.meetCall.turnCameraOn')
      "
      :caption="t('user.screens.meetCall.camera')"
      :off="!media.camera.on.value"
      :alert="media.camera.problem.value !== null"
      :busy="media.camera.busy.value"
      data-testid="meet-camera"
      @click="media.toggle('camera')"
    >
      <IconVideo v-if="media.camera.on.value" :size="24" />
      <IconVideoOff v-else :size="24" />
    </MeetRoundButton>
    <MeetRoundButton
      v-if="canArrange"
      :label="
        view === 'grid' ? t('user.screens.meetCall.showOne') : t('user.screens.meetCall.showAll')
      "
      :caption="t('user.screens.meetCall.arrangement')"
      data-testid="meet-view"
      @click="emit('arrange')"
    >
      <!-- What a press gives, not what is on screen now. -->
      <IconLayoutFocus v-if="view === 'grid'" :size="24" />
      <IconLayoutGrid v-else :size="24" />
    </MeetRoundButton>
    <MeetRoundButton
      v-if="canSettle"
      :label="t('user.screens.meetCall.devices')"
      :caption="t('user.screens.meetCall.devicesShort')"
      data-testid="meet-devices"
      @click="emit('settings')"
    >
      <IconSliders :size="24" />
    </MeetRoundButton>
    <MeetRoundButton
      v-if="canLeave"
      danger
      :label="t('user.screens.meetCall.leave.action')"
      :caption="t('user.screens.meetCall.leave.action')"
      data-testid="meet-leave"
      @click="emit('leave')"
    >
      <IconHangUp :size="26" />
    </MeetRoundButton>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import {
  IconHangUp,
  IconLayoutFocus,
  IconLayoutGrid,
  IconMic,
  IconMicOff,
  IconSliders,
  IconVideo,
  IconVideoOff,
} from '@/components/icons'
import type { MeetMedia } from '@/composables/useMeetMedia'
import MeetRoundButton from './MeetRoundButton.vue'

defineProps<{
  media: MeetMedia
  view: 'grid' | 'focus'
  canArrange: boolean
  canSettle: boolean
  canLeave: boolean
}>()
const emit = defineEmits<{ arrange: []; settings: []; leave: [] }>()
</script>

<style scoped>
.meet-bar {
  display: flex;
  justify-content: center;
  gap: var(--space-3);
}

@media (min-width: 720px) {
  .meet-bar {
    gap: var(--space-5);
  }
}

@media (max-height: 480px) and (orientation: landscape) {
  .meet-bar {
    flex-direction: column;
    gap: var(--space-3);
  }
}
</style>
