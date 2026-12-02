<!--
  VELO Frontend -- DiaryTimeline (Diary redesign, screen 40 "map")

  The unified feed rendered as a vertical "thread": a central axis with cards
  strung along it as compact beads (DiaryThreadCard), split into day groups by
  date-nodes. Aligned to the Figma map screens (2026-05-29):
    - cards are CENTERED on the axis (no left/right alternation);
    - date-nodes are a centered label flanked by ornament flourishes;
    - the thread is carried by DISCRETE decor connectors -- no continuous
      background line (operator decision 2026-06-08).

  ORDER (chat-mode): oldest at the TOP, newest at the BOTTOM. The feed arrives
  newest-first; we render a chronological copy so the newest entry sits at the
  bottom, next to the composer (see DiaryFeedView for the scroll handling).

  Cards themselves are delegated to DiaryThreadCard; this component only owns
  the axis/date-node layout and the day grouping. The flat-column view uses
  DiaryList + DiaryFeedCard instead (toggled in DiaryFeedView).

  FE-303: two layouts (composables/useLayoutMode.ts, family `diary`, brand record
  `layouts`). `classic` is the thread above. `alt` follows the alternative diary design: a
  half-moon on each side of the date, a curled arrow from the date to the first
  card and from the last card to the next date, a 15 px dash between two cards,
  every gap 10 px (the grid's .velo-items step), the cards of
  DiaryThreadCardAlt at the design's own px (no diary entry scale).
-->

<template>
  <div class="timeline" :class="{ 'timeline--alt': alt }">
    <template v-for="(group, gi) in dayGroups" :key="group.dayKey">
      <!-- Day separator: big decor link above the date node (Decor 2 / big; the
           alt layout draws the curled arrow). The FIRST group carries none: a
           connector hanging from nothing read as a dead gap above the thread's
           very first entry (owner request). -->
      <div v-if="gi > 0" class="timeline__link" :class="{ 'timeline__link--squiggle': alt }">
        <IconDiarySquiggle v-if="alt" class="timeline__squiggle" />
        <IconDecor2 v-else part="big" :size="30" />
      </div>

      <!-- Date node: a decor flourish on each side of the label (Decor); the alt
           look puts a half-moon there. -->
      <div class="timeline__date-node">
        <IconDiaryMoon v-if="alt" part="left" />
        <IconDecor v-else part="left" :size="39" />
        <span class="timeline__date-label" :class="{ 'velo-type-heading': alt }">{{
          group.label
        }}</span>
        <IconDiaryMoon v-if="alt" part="right" />
        <IconDecor v-else part="right" :size="39" />
      </div>

      <!-- Big decor link from the date node down to the day's first card. -->
      <div class="timeline__link" :class="{ 'timeline__link--squiggle': alt }">
        <IconDiarySquiggle v-if="alt" class="timeline__squiggle" />
        <IconDecor2 v-else part="big" :size="30" />
      </div>

      <!-- Cards of this day, centered, joined by the small decor link
           (Decor 2 / small; the alt layout draws a dash) — shown between cards,
           not before the first one. -->
      <template v-for="({ item, state }, i) in group.rows" :key="itemKey ? itemKey(item) : item.id">
        <div v-if="i > 0" class="timeline__link">
          <span v-if="alt" class="timeline__dash" />
          <IconDecor2 v-else part="small" :size="18" />
        </div>
        <!-- data-entry-id: the search-jump scroll target (DiaryFeedView's
             revealJumpTarget). -->
        <!-- Optimistic entries (pendingState): "sending" is a quiet dim;
             "failed" adds a caption and the card's tap retries. Delivery is a
             pure opacity change on the same node (itemKey keeps it). -->
        <div
          class="timeline__row"
          :class="[pendingClass(state), { 'diary-entry-scale': !alt }]"
          :data-entry-id="item.id"
          :data-state="state"
        >
          <component
            :is="alt ? DiaryThreadCardAlt : DiaryThreadCard"
            :item="item"
            :timezone="timezone"
            @tap="(p: { item: DiaryFeedItem; editable: boolean }) => emit('tap', p)"
          />
          <p v-if="state === 'failed'" class="timeline__not-sent">
            {{ t('user.screens.diaryFeed.notSent') }}
          </p>
        </div>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import DiaryThreadCard from '@/components/shared/DiaryThreadCard.vue'
import DiaryThreadCardAlt from '@/components/shared/DiaryThreadCardAlt.vue'
import { IconDecor, IconDecor2, IconDiaryMoon, IconDiarySquiggle } from '@/components/icons'
import { useLayoutMode } from '@/composables/useLayoutMode'
import { dayKeyOf, dayLabelOf } from '@/utils/format'
import type { DiaryFeedItem } from '@/api/types'

type PendingState = 'sending' | 'failed' | 'sent' | undefined

const props = defineProps<{
  items: DiaryFeedItem[]
  timezone?: string
  /** Stable v-for key (an optimistic entry keeps its key once delivered). */
  itemKey?: (item: DiaryFeedItem) => string
  /** Optimistic state of a row, undefined for an ordinary feed item. */
  pendingState?: (item: DiaryFeedItem) => PendingState
}>()

function pendingClass(state: PendingState): Record<string, boolean> {
  return {
    'timeline__row--sending': state === 'sending',
    'timeline__row--failed': state === 'failed',
  }
}

const emit = defineEmits<{
  tap: [payload: { item: DiaryFeedItem; editable: boolean }]
}>()

const tz = computed(() => props.timezone ?? 'UTC')

// FE-303: the skin's layout mode of the diary (brand record `layouts`, contract 2.6); both ship in the core.
const alt = useLayoutMode('diary') === 'alt'

// -- group into days ---------------------------------------------------------

interface DayGroup {
  dayKey: string
  label: string
  /** Rows of the day; the optimistic state is resolved once per row. */
  rows: Array<{ item: DiaryFeedItem; state: PendingState }>
}

const dayGroups = computed<DayGroup[]>(() => {
  const groups: DayGroup[] = []
  let current: DayGroup | null = null

  // Chat-mode: the feed arrives newest-first; render a chronological copy so
  // the newest entry is at the bottom. reverse() runs on a shallow copy;
  // props.items is not mutated.
  const chronological = [...props.items].reverse()

  for (const item of chronological) {
    const key = dayKeyOf(item.occurred_at, tz.value)
    if (!current || current.dayKey !== key) {
      current = { dayKey: key, label: dayLabelOf(item.occurred_at, tz.value), rows: [] }
      groups.push(current)
    }
    current.rows.push({ item, state: props.pendingState?.(item) })
  }

  return groups
})
</script>

<style scoped>
.timeline {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0;
  width: 100%;
  /* No top padding: the body's own top padding (the shared headerless token)
     is already the clearance under the floating header, and anything extra
     above the first date node read as a big gap before the thread's first
     entry (owner request). */
  padding: 0 0 var(--space-3);
}

/* Date node: decor flourish + label + decor flourish. No axis line — the
   decor links carry the thread (operator decision 2026-06-08). */
.timeline__date-node {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  color: var(--velo-text-primary);
}

.timeline__date-label {
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  white-space: nowrap;
}

/* Strong date node (thread-events reference): big bold label, one line. Classic only: the alt
   layout takes size, weight and line height from its role class (.velo-type-heading), which a
   scoped rule on the label itself would outweigh (the role is a global class, one step lower). */
.timeline:not(.timeline--alt) .timeline__date-label {
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-bold);
  line-height: 1;
}

/* Decor links on the thread: big = day separator (above & below the date),
   small = between cards within a day. Tight breathing room around them. */
.timeline__link {
  display: flex;
  justify-content: center;
  color: var(--velo-text-primary);
  padding: var(--space-hairline) 0;
}

/* -- Card rows (all centered) -- */
.timeline__row {
  display: flex;
  justify-content: center;
  width: 100%;
  /* sending -> sent brightens in place (same node, itemKey). */
  transition: opacity var(--velo-dur-base) var(--velo-ease-out);
}

/* Optimistic entry on its way: quietly dimmed, geometry untouched. */
.timeline__row--sending {
  opacity: 0.6;
}

.timeline__row--failed {
  flex-direction: column;
  align-items: center;
}

/* -- alt layout (FE-303): the grid's 10 px step between every element, the date
   with half-moons, the curled arrow and the 15 px dash as the links. -- */
.timeline--alt {
  gap: var(--velo-gap-10);
}

.timeline--alt .timeline__date-node {
  gap: calc(var(--velo-gap-10) + var(--velo-gap-2));
}

.timeline--alt .timeline__link {
  padding: 0;
}

/* The arrow's stem sits at 17.34 of its 25 px box: put that line on the axis. */
.timeline__link--squiggle {
  position: relative;
  width: 100%;
  height: 33px;
}

.timeline__squiggle {
  position: absolute;
  top: 0;
  left: calc(50% - 17.34px);
}

.timeline__dash {
  display: block;
  width: 2px;
  height: 15px;
  border-radius: var(--radius-full);
  background: currentColor;
}

.timeline__not-sent {
  margin: var(--space-1) 0 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  text-align: center;
}
</style>
