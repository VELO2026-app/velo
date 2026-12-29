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

  A take must not be lost to a tap elsewhere: while it owns the field (the
  permission prompt, the recording, the transcription) the component reports it
  upward through `v-model:voice-active`, and the caller holds its submit (FormShell,
  the same rule as the diary's save, FE-94). It reports false again when it goes
  away mid-take, so a caller never keeps a stale hold.

  Usage:
    <VoiceCommentField v-model="comment" v-model:voice-active="busy" :maxlength="1000" placeholder="..." />
-->

<template>
  <div ref="rootRef" class="voice-comment">
    <!-- Two rows: the plate is 129px high with the controls row in it, the text region 46px. -->
    <VTextarea
      ref="fieldRef"
      v-bind="$attrs"
      :model-value="modelValue"
      :maxlength="maxlength"
      :rows="2"
      :readonly="voiceActive"
      @update:model-value="emit('update:modelValue', $event)"
    >
      <template #trailing>
        <!-- The controls band is the plate's, outside the textarea: a tap on it still opens the keyboard. -->
        <div class="voice-comment__band" @click="focusField" />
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
import { onBeforeUnmount, ref, watch } from 'vue'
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
  }>(),
  { modelValue: '' },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** A take owns the field (prompt, recording, transcription): the caller holds its submit. */
  'update:voiceActive': [active: boolean]
}>()

const fieldRef = ref<{ blur: () => void } | null>(null)
const rootRef = ref<HTMLElement | null>(null)

const { voiceActive, voicePhase, voicePanelVisible, voiceElapsed, micTap, stop, cancel } =
  useVoiceFieldInput({
    blurField: () => fieldRef.value?.blur(),
    onTranscript: (text) => {
      emit('update:modelValue', appendTranscript(props.modelValue, text, props.maxlength))
    },
  })

/** A tap on the bare band under the text region opens the keyboard, as a tap on the text does
 *  (the band is the plate's, not the textarea's). Not during a take: the keyboard stays down. */
function focusField(): void {
  if (voiceActive.value) return
  rootRef.value?.querySelector('textarea')?.focus()
}

watch(voiceActive, (active) => emit('update:voiceActive', active))
// Gone mid-take (the form swaps for an error rung): the take dies with the field, the hold must too.
onBeforeUnmount(() => {
  if (voiceActive.value) emit('update:voiceActive', false)
})
</script>

<style scoped>
/* Figma "Check-in / Comment Field" (4571:10652): a plate 129px high. The text
   region is the top 59px (13px of padding, the first line at 13); the bottom
   70px is the controls row: 15px, a 40px disc, 15px.

   The plate is the field's ROW, not the textarea: its surface, rim and focus
   ring live here, and the textarea inside is only the text region. A textarea
   scrolls under its own padding, so with the controls band as the field's
   padding a long comment ran under the disc (FE-309); with the band outside
   the textarea, its scrollport ends above the controls and the caret stays
   in sight. The controls are placed against this row (the error row sits
   below it, outside the row). */
.voice-comment :deep(.v-textarea__row) {
  position: relative;
  align-items: stretch;
  min-height: 129px;
  /* The 1px rim is the row's own now, so the band under the text region is 70px less one rim. */
  padding-bottom: calc(var(--velo-gap-15) * 2 + var(--velo-size-40) - var(--velo-border-width));
  background: var(--velo-bg-card-solid);
  border: var(--velo-border-width) solid var(--velo-border-input-rest);
  border-radius: var(--velo-radius-badge);
  transition:
    border-color var(--transition-base),
    box-shadow var(--transition-base);
}

.voice-comment :deep(.v-textarea__row:focus-within) {
  border-color: var(--velo-border-input-ring);
  box-shadow: var(--velo-shadow-field-focus);
}

.voice-comment :deep(.v-textarea--error .v-textarea__row) {
  border-color: var(--velo-error);
  box-shadow: var(--velo-shadow-field-error);
}

/* The field hands its surface, rim and ring to the row (the selector outweighs the kit's
   focus and error rules). The padding is the kit's own: the text sits where it did. */
.voice-comment :deep(.v-textarea .v-textarea__field) {
  min-height: 0;
  padding-bottom: 0;
  line-height: var(--velo-lh-tight);
  background: transparent;
  border: 0;
  box-shadow: none;
  /* No drag grip: it would sit under the mic disc, and the design draws none. */
  resize: none;
}

/* The kit rings an errored field outside its own rim (FE-556); here the rim is the row's, so
   the ring is too. */
.voice-comment :deep(.v-textarea--error .v-textarea__field:focus-visible) {
  outline: none;
}

.voice-comment :deep(.v-textarea--error .v-textarea__row:focus-within) {
  outline: 2px solid var(--velo-border-input-ring);
  outline-offset: 2px;
}

/* The placeholder is the Heading role of the design, so it takes the skin's heading weight; what is typed
   stays regular. */
.voice-comment :deep(.v-textarea__field)::placeholder {
  font-weight: var(--velo-fw-heading);
}

/* The bare band under the text region: the row's padding, as a tap target (the controls sit above it). */
.voice-comment__band {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: calc(var(--velo-gap-15) * 2 + var(--velo-size-40) - var(--velo-border-width));
}

/* The row's own frame inside the plate: 15px from the right and from the bottom, 15px at the left
   (the plate's rim is outside the row's padding box, hence one rim less). */
.voice-comment__controls {
  position: absolute;
  inset-inline: calc(var(--velo-gap-15) - var(--velo-border-width));
  bottom: calc(var(--velo-gap-15) - var(--velo-border-width));
  display: flex;
  justify-content: flex-end;
  /* The frame is only a place; the plate under it keeps taking taps (focus). */
  pointer-events: none;
}

.voice-comment__controls > * {
  pointer-events: auto;
}
</style>
