<!--
  VELO Frontend -- VHeader Component (Phase F2.1, updated back-button design)

  Sticky top header. Matches mockup .header styles.

  Two back-button modes (per Figma DS, 2026-05-28):
    1. With separate title -> arrow-only compact pill (63×35), title sits next to it.
       Example: PracticeDetailView (i18n:user.screens.practiceDetail.titleBooked /
       i18n:user.screens.practiceDetail.titlePlain).
    2. Without title -> arrow + backLabel inside the pill (e.g. "<- Check-in").
       Example: CheckinView / FeedbackView.

  Usage (title values are screen copy, e.g. i18n:tabs.dashboard for a role
  dashboard, i18n:user.screens.practiceDetail.titleBooked for a practice):
    <VHeader title="Dashboard" />                            -- title only
    <VHeader title="My practice" show-back @back="..." />     -- mode 1: arrow-only
    <VHeader show-back back-label="Check-in" @back="..." />   -- mode 2: arrow + text

  Long titles (`wrapTitle`, FE-330): a title is one line, clipped with an ellipsis. A screen whose
  title can outgrow a narrow window (<= 345 px) in some language opts in with `wrap-title`: the
  title then wraps to at most two lines, so no word is lost. Opt-in on purpose: the other screens
  keep the one-line header they were shot with.

  Support mark (`brandMark`, FE-103): the `brandMark` prop draws the support
  conversation's mark (VeloLogo `support-mark`, 28px) before the title, where a
  peer avatar would sit in a person-to-person chat. What it shows follows the
  skin's `supportMark` setting (FE-261): the logo set (mandala + wordmark) for
  'logo', the brand icon for 'icon'.
-->

<template>
  <!-- On screens hosted by a layout with a floating-header island (MobileLayout),
       teleport the header into that island so it floats ABOVE the masked feed
       instead of being eaten by the fog (G-1). Elsewhere (shell-less screens,
       admin) `floating` is false and it renders inline exactly as before. -->
  <Teleport defer to=".mobile-layout__island" :disabled="!floating || !onStage">
    <header class="v-header" :class="{ 'v-header--floating': floating }">
      <div class="v-header__left">
        <VBackButton
          v-if="showBack"
          :aria-label="title ? t('ui.back') : backLabel"
          @click="$emit('back')"
        />
        <!-- FE-103: the support conversation's mark -- where a peer avatar would
             sit in a person-to-person chat. FE-261: the skin's `supportMark`
             setting picks the logo set or the brand icon. -->
        <VeloLogo v-if="brandMark" support-mark :size="28" class="v-header__brand-mark" />
        <h1 v-if="title" class="v-header__title" :class="{ 'v-header__title--wrap': wrapTitle }">
          {{ title }}
        </h1>
        <span v-if="badge" class="v-header__badge">{{ badge }}</span>
      </div>
      <div v-if="$slots.action" class="v-header__right">
        <slot name="action" />
      </div>
    </header>
  </Teleport>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { VBackButton, VeloLogo } from '@/components/ui'
import { useFloatingHeader } from '@/components/layout/useFloatingHeader'
import { useKeptActive } from '@/composables/useKeptActive'

// tz-i18n 1.3: the back-aria fallback comes from ui.back; backLabel stays a
// caller prop (shells pass it per screen).

// True when a floating-header island host (MobileLayout) is an ancestor: the
// header then teleports into the island and registers its presence (so the feed
// gets top clearance). False -> inline render, unchanged legacy behaviour.
const floating = useFloatingHeader()
// A screen kept alive off-stage (TabRouterView) takes its header home with it.
const onStage = useKeptActive()

withDefaults(
  defineProps<{
    title?: string
    showBack?: boolean
    backLabel?: string
    badge?: string | number | undefined
    /**
     * FE-103: render the support conversation's mark before the title (the
     * logo set or the brand icon, by the skin's `supportMark` setting; FE-261).
     */
    brandMark?: boolean
    /**
     * FE-330: let a long title wrap to two lines instead of ending in an ellipsis. Off by
     * default; the screens whose title can overflow a narrow window turn it on.
     */
    wrapTitle?: boolean
  }>(),
  {
    title: '',
    showBack: false,
    brandMark: false,
    wrapTitle: false,
  },
)

defineEmits<{
  back: []
}>()
</script>

<style scoped>
.v-header {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-4);
  background: transparent;
  min-height: 56px;
}

/* Floating island variant (G-1): teleported into MobileLayout's island layer, so
   it no longer scrolls inside the masked feed. Rail-aligned to --velo-rail-pad-x
   (= the content rail) with the diary's +20px top offset clearing the Telegram
   chrome. Click-through so the feed scrolls under the title; only the back button
   and the action slot catch taps (mirrors the diary header). */
.v-header--floating {
  position: static;
  z-index: auto;
  /* Top offset from the SHARED token (was a hand-rolled calc(space-3 + 20px)
     = the same 34px by value, but a separate source -- headered screens
     wouldn't move with --velo-fog-headerless-top changes; FE-48 sweep). The
     island's measured height adapts automatically (MobileLayout ResizeObserver);
     HEADER_FALLBACK (68, MobileLayout) still safely over-reserves the
     pre-measurement frame by the token's delta. */
  padding: var(--velo-fog-headerless-top) var(--velo-rail-pad-x) var(--space-2);
  pointer-events: none;
}

.v-header--floating :where(button, a, [role='button']),
.v-header--floating .v-header__right {
  pointer-events: auto;
}

.v-header__left {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

/* The support mark: never squashed by the title's flex competition. */
.v-header__brand-mark {
  flex-shrink: 0;
}

.v-header__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  /* Slightly heavier to match the section-heading reset (operator 2026-06-17);
     the weight is the heading step (--velo-fw-heading). */
  font-weight: var(--velo-fw-heading);
  color: var(--velo-primary);
  /* A one-line title clipped by overflow: hidden needs a line box taller than its glyphs: the
     heading token (--velo-lh-tight, 1.111 on Goodo) would cut the descenders of g and y. The
     value is the heading line height the core always had. */
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* FE-330 (opt-in `wrapTitle`): at most two lines, then the clip. The line height stays the
   heading value above, so two lines do not cut their descenders; `overflow-wrap` breaks a word
   longer than the title box instead of hiding it. */
.v-header__title--wrap {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  white-space: normal;
  overflow-wrap: anywhere;
}

.v-header__badge {
  background: var(--velo-primary);
  color: var(--velo-white);
  font-size: var(--velo-fs-14);
  padding: var(--velo-gap-2) var(--space-2);
  border-radius: var(--radius-full);
  flex-shrink: 0;
}

.v-header__right {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}
</style>
