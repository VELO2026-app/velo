<!--
  VELO Frontend -- VoiceCommentField (FE-305; design "Check-in / Comment Field")

  The comment plate of a form screen (FormShell) with voice dictation, in the
  design's two states:
    Idle:       the plate with its placeholder, the mic disc in the bottom-right
                corner INSIDE the plate;
    Recording:  the plate stays as it is (placeholder or the text written so
                far) and the bottom row turns into the take's controls --
                cancel, the recording dot with the stopwatch, and the mic disc
                (stop) -- all on one horizontal axis.

  It wraps the kit's VTextarea, so the field keeps what that component gives
  every form: the rim, the focus ring, keyboard scroll, the error row. The
  controls ride its #trailing slot, absolutely placed against the field's row
  (the slot's content takes no flex room). The transcript APPENDS to the text
  (appendTranscript), clamped to `maxlength`, like VoiceTextarea.

  This is NOT VoiceTextarea's take-over layout (the field hidden behind the
  panel, the mic beside the field): that one belongs to the diary and the
  external-activity form. Here the field stays on screen for the whole take and
  is read-only, so the soft keyboard cannot rise over the controls.

  The mic is gated by the CALLER: FormShell mounts this component only when its
  `voiceInput` is on (CheckinView: the skin's `alt` layout of the screen AND the
  `llm` option). Off, the form renders the plain VTextarea it always had.

  Usage:
    <VoiceCommentField v-model="comment" :maxlength="1000" placeholder="..." />
-->

<template>
  <div class="voice-comment">
    <VTextarea
      ref="fieldRef"
      v-bind="$attrs"
      :model-value="modelValue"
      :maxlength="maxlength"
      :rows="rows"
      :readonly="voiceActive"
      @update:model-value="emit('update:modelValue', $event)"
    >
      <template #trailing>
        <div class="voice-comment__controls">
          <VoiceRecordingPanel
            v-if="voicePanelVisible"
            plate
            :state="voicePhase"
            :elapsed-sec="voiceElapsed"
            @cancel="cancel"
            @stop="stop"
          />
          <!-- Gone for the whole span of a take, the permission prompt included. -->
          <VoiceMicButton v-else-if="!voiceActive" plate @click="micTap" />
        </div>
      </template>
    </VTextarea>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { VTextarea } from '@/components/ui'
import { appendTranscript, useVoiceFieldInput } from '@/composables/useVoiceFieldInput'
// Relative file imports: components/shared has no barrel.
import VoiceRecordingPanel from './VoiceRecordingPanel.vue'
import VoiceMicButton from './VoiceMicButton.vue'

// The fallthrough (placeholder, @focus, ...) goes to VTextarea explicitly.
defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue?: string
    /** The cap the browser enforces; the transcript append stops at it too. */
    maxlength?: number
    /** Visible rows. Two: the plate is 129px high with the controls row in it, text region 46px. */
    rows?: number
  }>(),
  { modelValue: '', rows: 2 },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const fieldRef = ref<{ blur: () => void } | null>(null)

const { voiceActive, voicePhase, voicePanelVisible, voiceElapsed, micTap, stop, cancel } =
  useVoiceFieldInput({
    blurField: () => fieldRef.value?.blur(),
    onTranscript: (text) => {
      emit('update:modelValue', appendTranscript(props.modelValue, text, props.maxlength))
    },
  })
</script>

<style scoped>
/* The controls are placed against the field's row, which is the plate itself
   (the error row sits below it, outside the row). */
.voice-comment :deep(.v-textarea__row) {
  position: relative;
}

/* Figma "Check-in / Comment Field" (4571:10652): a plate 129px high. The text
   region is the top 59px (13px of padding, the first line at 13); the bottom
   70px is the controls row: 15px, a 40px disc, 15px. The 1px rim is already in
   the field's own padding, so the reserve is one rim short. */
.voice-comment :deep(.v-textarea__field) {
  min-height: 129px;
  padding-bottom: calc(var(--velo-gap-15) * 2 + var(--velo-size-40) - var(--velo-border-width));
  line-height: var(--velo-lh-tight);
  /* No drag grip: it would sit under the mic disc, and the design draws none. */
  resize: none;
}

/* The placeholder is the Heading role of the design (Manrope Bold, SemiBold here); what is typed stays regular. */
.voice-comment :deep(.v-textarea__field)::placeholder {
  font-weight: var(--velo-fw-heading);
}

/* The row's own frame inside the plate: 15px from the right and from the bottom, 15px at the left. */
.voice-comment__controls {
  position: absolute;
  inset-inline: var(--velo-gap-15);
  bottom: var(--velo-gap-15);
  display: flex;
  justify-content: flex-end;
  /* The frame is only a place; the plate under it keeps taking taps (focus). */
  pointer-events: none;
}

.voice-comment__controls > * {
  pointer-events: auto;
}
</style>
