<!--
  VELO Frontend -- VoiceMicButton (voice input, step 2: FE-94)

  The mic disc that opens a voice take on a FIELD (VTextarea, the diary
  entry editor) -- the same Telegram-style disc the composer's own mic is:
  44px, --velo-nav-active-bg, white glyph. Step 2's one deliberate difference
  from the composer's mic: the caller renders it while text is present too,
  because a field transcript APPENDS (§11 appendTranscript) instead of
  replacing an empty field -- visibility is the CALLER's rule, this component
  is only the disc.

  No declared emits on purpose: the single root button receives the parent's
  @click natively (attribute fallthrough), exactly like a plain <button>.
  The parent v-ifs the disc away for the whole span of a take, so no disabled
  state is needed here.

  `plate` (FE-305, design "Check-in / Comment Field"): the disc that sits INSIDE
  the white plate of a comment field, 40px, with the glyph in --velo-on-accent
  (a tint on the accent disc, white in the core). Still a 44px tap target: the
  same invisible skirt the composer's capsule discs wear (FE-26). The default
  disc is untouched.
-->

<template>
  <button
    type="button"
    class="voice-mic"
    :class="{ 'voice-mic--plate': plate }"
    :aria-label="t('composer.voiceAria')"
    data-testid="voice-mic"
  >
    <IconMic :size="20" />
  </button>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { IconMic } from '@/components/icons'

withDefaults(
  defineProps<{
    /** The disc inside a comment field's plate (40px, tinted glyph). */
    plate?: boolean
  }>(),
  { plate: false },
)
</script>

<style scoped>
.voice-mic {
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
  background: var(--velo-nav-active-bg);
  color: var(--velo-white);
  transition: opacity var(--transition-fast);
}

.voice-mic:hover {
  opacity: 0.85;
}

/* FE-305: the plate disc -- Figma 40x40, the glyph a tint of the accent. The
   skirt grows the tap target back to 44px (FE-26), as on the capsule discs. */
.voice-mic--plate {
  position: relative;
  width: var(--velo-size-40);
  height: var(--velo-size-40);
  color: var(--velo-on-accent);
}

.voice-mic--plate::after {
  content: '';
  position: absolute;
  inset: calc(-2 * var(--space-hairline));
}
</style>
