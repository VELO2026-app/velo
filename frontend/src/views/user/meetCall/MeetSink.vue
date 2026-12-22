<!--
  VELO Frontend -- MeetSink: one media element of a meet call (FE-197)

  Plays one track, a voice or a picture. The library puts the stream into the
  element itself (attach), and swaps it there when a camera is turned off and
  on again. A browser that refuses to start sound without a tap is reported
  with `blocked`; `resume()` starts it from that tap.
-->

<template>
  <!-- eslint-disable-next-line vuejs-accessibility/media-has-caption -- live speech has no captions -->
  <audio v-if="kind === 'audio'" ref="element" autoplay />
  <!-- eslint-disable-next-line vuejs-accessibility/media-has-caption -- the picture is silent, the voice is a sink of its own -->
  <video v-else ref="element" autoplay playsinline :muted="true" />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { MeetTrack } from '@/platform/meet-call'

const props = defineProps<{ kind: 'audio' | 'video'; track: MeetTrack }>()
const emit = defineEmits<{ blocked: [] }>()

const element = ref<HTMLMediaElement | null>(null)

async function resume(): Promise<void> {
  try {
    await element.value?.play()
  } catch (e) {
    // Any other failure is a stream replaced mid-start; the next one plays.
    if (e instanceof Error && e.name === 'NotAllowedError') emit('blocked')
  }
}

function attach(track: MeetTrack): void {
  if (!element.value) return
  // The promise is about the chosen speaker; without it the system's own plays.
  void track.attach(element.value).catch(() => undefined)
  void resume()
}

watch(
  () => props.track,
  (next, old) => {
    if (element.value) old.detach(element.value)
    attach(next)
  },
)
onMounted(() => attach(props.track))
onBeforeUnmount(() => {
  if (element.value) props.track.detach(element.value)
})

defineExpose({ resume })
</script>
