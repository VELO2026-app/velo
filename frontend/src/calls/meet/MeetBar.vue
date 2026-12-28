<!--
  VELO Frontend -- MeetBar: the controls of a meet call (FE-197)

  Microphone, camera, arrangement, settings, leave -- in this order on every
  screen of the call, so the hand finds them without looking. The arrangement
  is offered only where there is something to arrange (`canArrange`). On a
  phone held upright they stand on a panel of their own, each named, the
  microphone and the camera with their state (FE-548).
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
      :state-text="
        media.mic.on.value
          ? t('user.screens.meetCall.deviceOn')
          : t('user.screens.meetCall.deviceOff')
      "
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
      :state-text="
        media.camera.on.value
          ? t('user.screens.meetCall.deviceOn')
          : t('user.screens.meetCall.deviceOff')
      "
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

@media (max-width: 719px) and (orientation: portrait) {
  .meet-bar {
    align-items: flex-start;
    gap: 0;
    padding: var(--space-2) calc(env(safe-area-inset-right, 0px) + var(--velo-gap-10))
      calc(env(safe-area-inset-bottom, 0px) + var(--space-3))
      calc(env(safe-area-inset-left, 0px) + var(--velo-gap-10));
    background: var(--velo-bg-card-solid);
  }

  /* Five equal places across, however many buttons there are and however long
     their names. */
  .meet-bar > * {
    flex: 0 0 20%;
    min-width: 0;
  }
}
</style>
