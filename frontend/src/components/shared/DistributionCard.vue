<!--
  VELO Frontend -- DistributionCard (shared, extracted 2026-10-02)

  The analytics distribution block, generalized from PracticeMoodDistribution
  (tz-practice-analytics.md, the 30-Sep reference): the title and the count
  label share ONE heading line, below it the stacked colored strip with every
  non-zero category's percentage INSIDE its segment, an expandable
  breakdown list (i18n:distribution.breakdown) with one labeled bar per
  category (zero-count categories keep their place there), and an honest
  empty state when nothing was answered.

  API = COUNTS-IN: the caller passes bars with raw counts and each bar's fill
  color (a CSS color or var()). The card owns the percentage maths, the
  «<1% / >99%» edge rounding (formatPercent, tz mandatory rule) and the
  strip/details/empty markup. Zero-count bars take no strip space but stay in
  the details; the segment's min-width yields to its label, never the other
  way around.

  Usage (strings are caller props; SchoolAnalyticsView passes the title
  i18n:user.screens.schoolAnalytics.feedbackPercent, the count line
  i18n:user.screens.schoolAnalytics.conversion and the empty text
  i18n:user.screens.schoolAnalytics.noFeedbacks; bar labels are the mood
  zones, e.g. i18n:mood.fire):
    <DistributionCard
      title="<heading title>"
      count-label="<percent · answered-of-total line>"
      empty-text="<empty-state text>"
      :bars="[{ key: 'fire', label: '<category label>', count: 1, fill: 'var(--velo-peach-300)' }]"
    />

  Layout (FE-304): `layout="classic"` (the default) is the card as every screen has
  always drawn it. `layout="alt"` is the design of the Figma library card "Analytics /
  Feedback Distribution": the role classes (.velo-type-*) for the
  heading, the count and the rows, the grid gaps (.velo-block, .velo-items), the
  design's card padding and a compact reveal pill. A screen asks for it when its
  skin's layout is `alt` (FE-303); the markup is the same, only the look differs.
-->
<template>
  <VCard
    class="distribution"
    :class="{ 'distribution--alt velo-block': alt }"
    :padding="alt ? 'none' : true"
    role="region"
    :aria-labelledby="titleId"
  >
    <div class="distribution__heading">
      <h2 :id="titleId" :class="{ 'velo-type-heading': alt }">{{ title }}</h2>
      <span class="distribution__count" :class="{ 'velo-type-body': alt }">
        <IconGroup :size="alt ? 16 : 18" aria-hidden="true" /> {{ countLabel }}
      </span>
    </div>

    <p v-if="total === 0" class="distribution__empty" :class="{ 'velo-type-body': alt }">
      {{ emptyText }}
    </p>
    <template v-else>
      <div
        class="distribution__stack"
        :class="{ 'velo-type-caption': alt }"
        role="list"
        :aria-label="title"
      >
        <div
          v-for="bar in visibleBars"
          :key="bar.key"
          class="distribution__segment"
          role="listitem"
          :style="{ flex: `${bar.count} 1 0`, background: bar.fill }"
          :aria-label="`${bar.label}: ${bar.count}, ${formatPercent(bar.percent)}`"
        >
          <span aria-hidden="true">{{ formatPercent(bar.percent) }}</span>
        </div>
      </div>

      <div
        v-show="expanded"
        :id="detailsId"
        class="distribution__details"
        :class="{ 'velo-items velo-items--column': alt }"
      >
        <div v-for="bar in details" :key="bar.key">
          <div class="distribution__label" :class="{ 'velo-type-body': alt }">
            <component :is="bar.icon" v-if="bar.icon" :size="alt ? 18 : 22" aria-hidden="true" />
            <span>{{ bar.label }}</span>
            <span class="distribution__value"
              >({{ bar.count }}) {{ formatPercent(bar.percent) }}</span
            >
          </div>
          <div class="distribution__track" aria-hidden="true">
            <div
              class="distribution__fill"
              :style="{ width: `${bar.percent}%`, background: bar.fill }"
            />
          </div>
        </div>
      </div>
      <VShowMore
        :label="expanded ? t('common.hide') : t('distribution.breakdown')"
        :aria-expanded="expanded"
        :aria-controls="detailsId"
        @click="expanded = !expanded"
      />
    </template>
  </VCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, useId, type Component } from 'vue'
import { VCard } from '@/components/ui'
import { IconGroup } from '@/components/icons'
import VShowMore from '@/components/shared/VShowMore.vue'
import { formatPercent } from '@/utils/format'
import type { LayoutMode } from '@/platform/layout'

// tz-i18n 2.2b: the expand pill via common.hide/distribution.breakdown
// (title/countLabel/emptyText are caller props).

export interface DistributionBar {
  /** Stable identity for the strip's list items and details rows. */
  key: string
  /** Category label, shown in the details (the mood zone labels, e.g.
   *  i18n:mood.fire, i18n:mood.good). */
  label: string
  /** Raw answer count; the card derives shares from these. */
  count: number
  /** Segment/fill color: a CSS color or var() reference. */
  fill: string
  /** Optional leading glyph in the details row (mood scale faces). */
  icon?: Component
}

const props = withDefaults(
  defineProps<{
    title: string
    /** Right side of the heading line, e.g. the conversion line
     *  (i18n:user.screens.schoolAnalytics.conversion) or a plain
     *  answered-of-total pair (i18n:shared.components.moodOf). */
    countLabel: string
    bars: ReadonlyArray<DistributionBar>
    emptyText: string
    initiallyExpanded?: boolean
    /** The card's look: the classic one (every screen so far) or the alternative design. */
    layout?: LayoutMode
  }>(),
  { initiallyExpanded: false, layout: 'classic' },
)

const alt = computed(() => props.layout === 'alt')

const expanded = ref(props.initiallyExpanded)
const detailsId = useId()
const titleId = useId()
const total = computed(() => props.bars.reduce((sum, bar) => sum + bar.count, 0))

function withPercent(bar: DistributionBar): DistributionBar & { percent: number } {
  return { ...bar, percent: total.value ? (bar.count / total.value) * 100 : 0 }
}
// Zero-count bars take no strip space; the details keep every category, in
// descending scale order like the reference mockup.
const visibleBars = computed(() =>
  props.bars.filter((bar) => bar.count > 0).map((bar) => withPercent(bar)),
)
const details = computed(() => [...props.bars].reverse().map((bar) => withPercent(bar)))
</script>

<style scoped>
.distribution {
  display: flex;
  flex-direction: column;
}
.distribution:not(.distribution--alt) {
  gap: var(--space-3);
}
.distribution__heading,
.distribution__label,
.distribution__count {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.distribution__heading {
  justify-content: space-between;
  flex-wrap: wrap;
}
.distribution h2 {
  margin: 0;
}
.distribution:not(.distribution--alt) h2 {
  font-size: var(--velo-fs-20);
}
.distribution__count {
  white-space: nowrap;
}
.distribution:not(.distribution--alt) .distribution__count {
  font-size: var(--velo-fs-14);
}
.distribution__stack {
  display: flex;
  gap: var(--velo-gap-3);
  height: 28px;
}
.distribution:not(.distribution--alt) .distribution__stack {
  font-size: var(--velo-fs-12);
}
.distribution__segment {
  /* The label matters more than the proportions: a narrow segment widens
     to fit its text. */
  min-width: max-content;
  padding-inline: var(--space-1);
  white-space: nowrap;
  display: grid;
  place-items: center;
  border-radius: var(--velo-radius-badge);
}
.distribution:not(.distribution--alt) .distribution__segment {
  font-size: var(--velo-fs-12);
}
.distribution:not(.distribution--alt) .distribution__details {
  display: grid;
  gap: var(--space-3);
}
.distribution__label {
  margin-bottom: var(--space-1);
  flex-wrap: wrap;
}
.distribution:not(.distribution--alt) .distribution__label {
  font-size: var(--velo-fs-18);
}
.distribution__label svg {
  flex-shrink: 0;
}
.distribution__value {
  margin-left: auto;
  color: var(--velo-text-secondary);
  font-size: var(--velo-fs-14);
  overflow-wrap: anywhere;
}
.distribution__track {
  height: 11px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-15);
}
.distribution__fill {
  height: 100%;
  border-radius: inherit;
}
.distribution__empty {
  margin: 0;
  color: var(--velo-text-secondary);
}
.distribution:not(.distribution--alt) :deep(.v-show-more) {
  min-height: 44px;
}
.distribution :deep(.v-show-more:focus-visible) {
  outline: 2px solid var(--velo-primary);
  outline-offset: 3px;
}

/* ===== Alt layout (FE-304): the design of the library card "Analytics / Feedback Distribution" =====
   The card is a block of the grid (.velo-block: 15 px between its parts, the rows are
   .velo-items), the texts are the role classes; here only what a class cannot say. */
.distribution--alt {
  padding: var(--velo-card-padding-y) var(--velo-inset-row);
}
.distribution.distribution--alt .distribution__heading,
.distribution.distribution--alt .distribution__label,
.distribution.distribution--alt .distribution__count {
  gap: var(--velo-gap-5);
}
.distribution.distribution--alt .distribution__stack {
  height: var(--space-5);
}
.distribution.distribution--alt .distribution__label {
  margin-bottom: var(--velo-gap-5);
}
.distribution--alt .distribution__track {
  height: var(--velo-size-10);
}
/* The reveal pill: the design's compact outline pill, the body role, a hairline border.
   The tap target stays 44 px tall through the invisible layer (VSegmentTrack's recipe). */
.distribution--alt :deep(.v-show-more) {
  position: relative;
  margin-top: 0;
  padding: var(--space-1) var(--space-5);
  border-width: var(--space-hairline);
  font-size: var(--velo-fs-14);
  line-height: var(--velo-lh-tight);
}
.distribution--alt :deep(.v-show-more)::after {
  content: '';
  position: absolute;
  inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) 0;
}
</style>
