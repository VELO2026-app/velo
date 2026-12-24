<!--
  VELO Frontend -- MeetDevices: which camera, microphone and speaker (FE-197)

  Shown in the check before the call and in the call's settings. A list with
  nothing to choose from is not shown: a phone has one microphone and no
  choice of speaker. A device whose name the browser hides gets a number.
-->

<template>
  <div v-if="lists.length > 0" class="meet-devices">
    <VSelect
      v-for="list in lists"
      :key="list.kind"
      flush
      outlined
      :label="list.label"
      :model-value="list.chosen"
      :options="list.options"
      :data-testid="`meet-devices-${list.kind}`"
      @update:model-value="(id: string) => choose(list.kind, id)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VSelect } from '@/components/ui'
import type { MeetMedia } from '@/composables/useMeetMedia'
import type { MeetDevice } from '@/platform/meet-media'

const props = defineProps<{ media: MeetMedia }>()

type Kind = 'camera' | 'mic' | 'speaker'

const lists = computed(() => {
  const { camera, mic, speaker } = props.media.devices.value
  const list = (kind: Kind, label: string, devices: MeetDevice[], chosen: string) => ({
    kind,
    label,
    chosen,
    options: devices.map((d, i) => ({ value: d.id, label: d.label || `${label} ${i + 1}` })),
  })
  return [
    list('camera', t('user.screens.meetCall.camera'), camera, props.media.camera.deviceId.value),
    list('mic', t('user.screens.meetCall.mic'), mic, props.media.mic.deviceId.value),
    list('speaker', t('user.screens.meetCall.speaker'), speaker, props.media.speakerId.value),
  ].filter((l) => l.options.length > 1)
})

function choose(kind: Kind, id: string): void {
  if (kind === 'speaker') void props.media.chooseSpeaker(id)
  else void props.media.choose(kind, id)
}
</script>

<style scoped>
.meet-devices {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
