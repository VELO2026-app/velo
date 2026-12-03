<!--
  VELO Frontend -- VBackButton (unified design-system back button)

  ONE back button for every screen: a 64x36 PILL (fully rounded) with a single
  long arrow glyph (icon-only, no text), dead-centred. Navigation stays in
  the caller -- this component only emits `click`; wire it to router.back()
  or a custom handler at the call site.

  [FE-300] Geometry of the DSGN-32 design ("VBackButton", 64x36, radius 200,
  arrow frame 26x18, arrow 23x12 at stroke 1.7): supersedes the 44px circle of
  FE-42 for every skin. The drawn pill is 36 high, under the 44px touch floor,
  so the tappable zone grows to 44 through an invisible overlay (the same
  hit-area pattern as VModal close / VSwitch / VCheckbox). The arrow is its
  own glyph, drawn left-pointing: the shared IconArrowRight has a 14px shaft,
  the design's back arrow a 23px one. VMoreLink keeps its own 63x40 pill: it
  is a forward-link with a text label, a different canon.

  [2026-09-07, diary header] variant prop: 'solid' (default -- the opaque
  white pill every other screen uses) | 'glass' -- the
  composer's Liquid Glass frost (blur(18) saturate(180%) + a white rim, and
  a white 20% fill -- bumped from the composer's 12% by the owner the same
  day, to read slightly less transparent), for the diary's floating header
  button over the scrolling feed.

  Usage:
    <VBackButton @click="router.back()" />
    <VBackButton variant="glass" aria-label="Exit the diary" @click="exitDiary" />
-->

<template>
  <button
    type="button"
    class="v-back"
    :class="{ 'v-back--glass': variant === 'glass' }"
    :aria-label="ariaLabel ?? t('ui.back')"
    @click="$emit('click')"
  >
    <svg
      class="v-back__arrow"
      xmlns="http://www.w3.org/2000/svg"
      width="26"
      height="18"
      viewBox="0 0 26 18"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M25 9H2" />
      <path d="M8 3L2 9L8 15" />
    </svg>
  </button>
</template>

<script setup lang="ts">
import { t } from '../../i18n'

// tz-i18n 1.3: aria fallback resolves at render time (?? t() in template).

withDefaults(
  defineProps<{
    /** Accessible label; navigation is the caller's, this is just the control. */
    ariaLabel?: string
    /** 'solid' = opaque white (DS default); 'glass' = frosted, for floating over scrolling content. */
    variant?: 'solid' | 'glass'
  }>(),
  { variant: 'solid' },
)

defineEmits<{ click: [] }>()
</script>

<style scoped>
.v-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* [FE-300] The design's 64x36 pill (radius 200 = fully rounded). Arrow
     centring is the flex pair above; the tappable zone is grown to the 44px
     touch floor by ::after below. */
  width: 64px;
  height: var(--velo-size-36);
  /* The pill sits in the 44px band the round button used to fill (the design
     centres it in a 44px header row), so a row that holds it keeps its height
     and nothing below it shifts. The band follows the height token. */
  margin-block: calc((var(--velo-size-44) - var(--velo-size-36)) / 2);
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--velo-back-button-bg);
  color: var(--velo-back-button-fg);
  cursor: pointer;
  transition: opacity var(--transition-fast);
  position: relative;
}

/* [FE-26] 44px touch-target bar, [FE-300] sized for the 36px pill: the pill stays
   64x36 visually; only the tappable zone grows to the 44px floor via an invisible
   overlay (VSegment's formula: it follows the box, so the height token is the one
   number to change). Width is already >= 44. Same hit-area-overlay pattern as
   VModal close / VSwitch / VCheckbox. */
.v-back::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) 0;
}

.v-back:hover,
.v-back:active {
  opacity: 0.85;
}

/* [2026-09-07, diary header] Glass variant: the composer's Liquid Glass frost
   recipe -- white 20% surface (owner-bumped from the composer's 12% the same
   day, to read slightly less transparent) over blur(18) saturate(180) with a
   white rim -- the feed scrolling beneath the floating button still reads
   through it, just denser. The solid variant stays the DS default everywhere
   else. */
.v-back--glass {
  background: var(--velo-back-button-glass-bg);
  border: 1px solid var(--velo-frost-border);
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
}

/* The glyph is drawn pointing back (left) already: no mirroring. */
.v-back__arrow {
  display: block;
  flex-shrink: 0;
}
</style>
