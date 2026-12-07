<!--
  VELO Frontend -- MasterOnboardingView (master onboarding, Phase D slice-1)

  Three-step welcome carousel shown ONCE to a freshly-verified master, as a
  full-screen overlay on first master-dashboard entry (gate + persistence live
  in MasterDashboardView + utils/masterOnboarding; this view is presentational).

  Cloned 1:1 from the user OnboardingView so the two carousels feel like one
  system (operator EYEBALL-1), MINUS the timezone step (the master already set
  their timezone as a user).

  Steps (titles keyed, not quoted):
    0  welcome   (i18n:masterScreens.masterOnboarding.welcome.title)
       -> master-welcome.svg
    1  space     (i18n:masterScreens.masterOnboarding.space.title)
       -> master-space.svg
    2  analytics (i18n:masterScreens.masterOnboarding.analytics.title)
       -> master-analytics.svg

  Navigation (FE-300):
    - A slide turns by a swipe, and by a tap or the arrow keys on the dots (one slider
      control); there is no "Next" button. The last slide shows the button that
      finishes (i18n:masterScreens.masterOnboarding.finish, DSGN-45).
    - "Skip" (i18n:common.skip) dismisses the whole carousel.
    Both finish paths emit a single `done` event; the parent persists the flag
    and hides the overlay (no navigation).

  Illustrations come from the skin package on /onboarding/ (the core ships
  neutral ones on the same paths; utils/skinAssets.ts).
-->

<template>
  <div class="master-onboarding">
    <!-- Skip: dismisses the carousel from any step. -->
    <div class="master-onboarding__skip-row">
      <button type="button" class="master-onboarding__skip" @click="skip">
        {{ t('common.skip') }}
      </button>
    </div>

    <div
      class="master-onboarding__body"
      @pointerdown="swipe.onPointerdown"
      @pointerup="swipe.onPointerup"
      @pointercancel="swipe.onPointercancel"
      @pointerleave="swipe.onPointerleave"
    >
      <img
        :src="currentSlide.image"
        :alt="currentSlide.title"
        class="master-onboarding__illustration"
      />
      <h2 class="master-onboarding__title">{{ currentSlide.title }}</h2>
      <p class="master-onboarding__text">{{ currentSlide.text }}</p>
    </div>

    <div class="master-onboarding__footer">
      <!-- [FE-300] The slides have no «Next»: they turn by a swipe and by a tap (or the
           arrow keys) on the dots; the last slide keeps the button that finishes. -->
      <VPaginationDots
        :total="TOTAL_STEPS"
        :active="step"
        interactive
        :label="t('masterScreens.masterOnboarding.dotsLabel')"
        @select="goTo"
      />

      <button v-if="isLastStep" type="button" class="master-onboarding__button" @click="finish">
        {{ t('masterScreens.masterOnboarding.finish') }}
      </button>
      <!-- Holds the button's place on the other slides (the design keeps the footer's
           height), so the dots do not jump on the last slide. -->
      <span v-else class="master-onboarding__button-room" aria-hidden="true" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { ref, computed } from 'vue'
import { VPaginationDots } from '@/components/ui'
import { useHorizontalSwipe, type SwipeDirection } from '@/composables/useHorizontalSwipe'
import { SKIN_IMAGE } from '@/utils/skinAssets'

const emit = defineEmits<{
  /** Carousel finished (completed or skipped). Parent persists + hides. */
  done: []
}>()

// -- Intro slides. Illustrations: /onboarding/ (the skin's, or the core's neutral ones). --
const SLIDES = [
  {
    image: SKIN_IMAGE.masterWelcome,
    title: t('masterScreens.masterOnboarding.welcome.title'),
    text: t('masterScreens.masterOnboarding.welcome.text'),
  },
  {
    image: SKIN_IMAGE.masterSpace,
    title: t('masterScreens.masterOnboarding.space.title'),
    text: t('masterScreens.masterOnboarding.space.text'),
  },
  {
    image: SKIN_IMAGE.masterAnalytics,
    title: t('masterScreens.masterOnboarding.analytics.title'),
    text: t('masterScreens.masterOnboarding.analytics.text'),
  },
] as const

const TOTAL_STEPS = SLIDES.length

const step = ref(0)
// Emit `done` only once (guards a double-tap on the last step / skip).
const finished = ref(false)

const isLastStep = computed(() => step.value === TOTAL_STEPS - 1)

// step is capped at the last index, so SLIDES[step] is always defined; the
// ?? SLIDES[0] is a defensive fallback for an impossible state.
const currentSlide = computed(() => SLIDES[step.value] ?? SLIDES[0])

function finish(): void {
  if (finished.value) return
  finished.value = true
  emit('done')
}

function skip(): void {
  finish()
}

// -- FE-300: a slide turns by a swipe or by a tap on the dots ------------------------

function goTo(index: number): void {
  step.value = Math.min(Math.max(index, 0), TOTAL_STEPS - 1)
}

/** A swipe turns one slide; past the last one it does nothing: the button finishes. */
function onSwipe(direction: SwipeDirection): void {
  goTo(step.value + (direction === 'next' ? 1 : -1))
}

const swipe = useHorizontalSwipe({ onSwipe })
</script>

<style scoped>
.master-onboarding {
  display: flex;
  flex-direction: column;
  /* Fill the overlay area (the parent overlay owns viewport height + safe-area). */
  min-height: 100%;
  padding: var(--space-5);
  background: transparent;
}

.master-onboarding__skip-row {
  display: flex;
  justify-content: flex-end;
  /* Reserve height so layout doesn't depend on the button. */
  min-height: 24px;
}

.master-onboarding__skip {
  /* The button keeps its size: the 44px tap target is an invisible layer. */
  position: relative;
  background: transparent;
  border: none;
  cursor: pointer;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  padding: var(--space-1) var(--space-2);
}

.master-onboarding__skip::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) 0;
}

.master-onboarding__body {
  /* [FE-300] Vertical scroll stays with the browser; a sideways move reaches the swipe handlers. */
  touch-action: pan-y;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: var(--space-4);
}

.master-onboarding__illustration {
  width: 180px;
  height: 180px;
  object-fit: contain;
}

.master-onboarding__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.master-onboarding__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-secondary);
  margin: 0;
  max-width: var(--velo-content-width-narrow);
  line-height: 1.5;
}

.master-onboarding__footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-5);
  padding-top: var(--space-4);
}

.master-onboarding__button-room {
  display: block;
  width: 100%;
  height: var(--velo-size-50);
}

.master-onboarding__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: var(--velo-content-width);
  height: var(--velo-size-50);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  cursor: pointer;
  border-radius: var(--radius-full);
  border: 1px solid var(--velo-glass-border);
  background: var(--velo-primary);
  color: var(--velo-white);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  box-shadow: var(--velo-shadow-glow);
  transition: opacity var(--transition-fast);
}

.master-onboarding__button:hover {
  opacity: 0.9;
}

.master-onboarding__button:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}
</style>
