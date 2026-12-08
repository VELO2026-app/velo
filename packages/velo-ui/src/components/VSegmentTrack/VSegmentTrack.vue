<!--
  @velo/ui -- VSegmentTrack (DS primitive, extracted 2026-06-16; migrated
  FE-140 batch B)

  The "track + thumb" segmented control: a single glass track with a sliding
  primary fill-pill on the active option. This is the operator-approved master
  idiom and is DISTINCT from VSegment (the two-pill filter on admin lists +
  master practices tabs) — the two idioms intentionally coexist (SHELL fork #5=A).

  Extracted verbatim from two duplicated local copies so the markup + CSS live in
  one place:
    - variant="toggle" — compact auto-width pills (master dashboard period toggle
      + analytics period toggle): track padding 2px, btn text-xs / space-1 space-3,
      inactive colour text-primary.
    - variant="tabs"   — full-width equal segments (analytics tabs + master
      practices tabs): track padding 3px, btn flex:1 / text-sm / 6px 10px,
      inactive colour text-primary.

  Track glass aligned to the operator SVG «1 Practices» (2026-06-18): blue-200 @15
  tint + 2px backdrop blur, and the tabs inactive colour brought to text-primary so
  the Practices and Analytics tab strips are byte-identical (operator fork B=G).

  Usage:
    <VSegmentTrack v-model="period" :options="PERIOD_OPTIONS" variant="toggle" />
    <VSegmentTrack v-model="activeTab" :options="TAB_OPTIONS" variant="tabs" />
    <VSegmentTrack v-model="filter" :options="OPTIONS" variant="tabs" fit />

  An option may carry an `icon` (a DS icon component) rendered before the
  label (the lock on SchoolMembersView's blocked tab,
  i18n:user.screens.schoolMembers.tabs.blocked). Iconless options -- every
  pre-existing caller -- render exactly as before.
-->
<template>
  <div
    class="v-segment-track"
    :class="[`v-segment-track--${variant}`, { 'v-segment-track--fit': fit }]"
    role="tablist"
    :aria-label="ariaLabel || undefined"
    :data-velo-variant="variant"
    :data-velo-fit="fit || undefined"
  >
    <button
      v-for="opt in options"
      :key="opt.value"
      type="button"
      role="tab"
      :aria-selected="modelValue === opt.value"
      class="v-segment-track__btn"
      :class="{ 'v-segment-track__btn--active': modelValue === opt.value }"
      :data-velo-active="modelValue === opt.value || undefined"
      @click="emit('update:modelValue', opt.value)"
    >
      <span v-if="opt.icon" class="v-segment-track__opt">
        <component :is="opt.icon" :size="12" />
        {{ opt.label }}
      </span>
      <template v-else>{{ opt.label }}</template>
    </button>
  </div>
</template>

<script setup lang="ts" generic="T extends string">
import type { Component } from 'vue'

/* Exported for the d.ts emit (the default export's props mention it); the
   option contract travels with the component, like VSegment's SegmentOption.
   Generic so the SFC's own T parameter can bind to it. */
export interface SegOption<T extends string> {
  value: T
  label: string
  /** Optional leading glyph (the lock on SchoolMembersView's blocked tab,
   * i18n:user.screens.schoolMembers.tabs.blocked). */
  icon?: Component
}

withDefaults(
  defineProps<{
    /** Currently-selected option value. */
    modelValue: T
    /** Options rendered left→right. */
    options: ReadonlyArray<SegOption<T>>
    /** Shape: compact auto-width pills ('toggle') or full-width segments ('tabs'). */
    variant?: 'toggle' | 'tabs'
    /** Four or more tabs that must all be seen at once: content-sized segments
     *  share the track, with a smaller label, instead of equal segments. Meant
     *  for `variant="tabs"`. The parent must give the track a width: its size
     *  container no longer takes one from the labels, so in a shrink-to-fit box
     *  (a flex row item, an `auto` grid column, an inline-block) it collapses. */
    fit?: boolean
    ariaLabel?: string
  }>(),
  {
    variant: 'toggle',
    fit: false,
    ariaLabel: '',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: T]
}>()
</script>

<style scoped>
/* Shared track + pill (identical across both variants). */
.v-segment-track {
  display: flex;
  gap: var(--velo-gap-2);
  background: var(--velo-glass-blue-200-15);
  border: 1px solid var(--velo-control-border);
  border-radius: var(--radius-xl);
}

.v-segment-track__btn {
  /* The track keeps its size: the 44px tap target is an invisible layer
     (FE-249). */
  position: relative;
  font-family: var(--font-body);
  background: transparent;
  border: none;
  border-radius: var(--radius-xl);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
  -webkit-tap-highlight-color: transparent;
}

.v-segment-track__btn::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2));
}

.v-segment-track__btn--active {
  background: var(--velo-primary);
  color: var(--velo-on-accent);
}

/* Toggle: compact auto-width pills (dashboard + analytics period toggles). */
.v-segment-track--toggle {
  padding: var(--velo-gap-2);
}

.v-segment-track--toggle .v-segment-track__btn {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  padding: var(--space-1) var(--space-3);
}

/* Tabs: full-width equal segments (analytics tab segment). */
.v-segment-track--tabs {
  padding: var(--velo-gap-3);
}

.v-segment-track--tabs .v-segment-track__btn {
  flex: 1;
  /* Equal shares even when a label is wider than its share (a skin's wider
     font on a 320 px screen): the label uses the side padding instead of
     pushing the last tab past the track (FE-240). */
  min-width: 0;
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  padding: var(--velo-gap-6) var(--velo-gap-11);
}

/* Active label is on-accent (white by default) on the primary fill-pill. Declared at variant
   specificity (and after the variant rules) so it wins over the inactive
   per-variant colour above — otherwise `.v-segment-track--toggle
   .v-segment-track__btn` (0,2,0) overrides `.v-segment-track__btn--active`
   (0,1,0) and the active text stays dark. */
.v-segment-track--toggle .v-segment-track__btn--active,
.v-segment-track--tabs .v-segment-track__btn--active {
  color: var(--velo-on-accent);
}

/* -- Fit (FE-345): every tab is seen at once, no sideways scroll. Segments are
   sized by their labels and share the track; --tabs' equal segments are
   overridden here. The label is smaller, and smaller again on a narrow track
   (a 320 px screen). A label that still does not fit (an instance's own
   wording) takes a second row instead of being cut. */
.v-segment-track--fit {
  flex-wrap: wrap;
  container-type: inline-size;
}

.v-segment-track--fit .v-segment-track__btn {
  flex: 1 1 auto;
  /* A 44px pill; one narrower than 44px keeps its tap target through the
     invisible layer above. */
  min-height: var(--velo-size-44);
  /* A short label ("All") must not squeeze the pill into a sliver whose
     corners cross the track's rounded rim. */
  min-width: var(--velo-size-36);
  padding-inline: var(--velo-gap-3);
  font-size: var(--velo-fs-14);
}

/* The track's content box: 320 px screens fall below, 360 px ones do not. */
@container (max-width: 279px) {
  .v-segment-track--fit .v-segment-track__btn {
    padding-inline: var(--velo-gap-2);
    font-size: var(--velo-fs-12);
  }
}

/* Optional icon+label composition (the blocked-tab lock,
   i18n:user.screens.schoolMembers.tabs.blocked). */
.v-segment-track__opt {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
</style>
