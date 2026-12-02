<!--
  VELO Frontend -- DiaryThreadCardAlt (FE-303, the `alt` layout of the diary)

  The same seven forms as DiaryThreadCard, drawn as the alternative diary design
  (Figma frame 4559:8519, components "Diary / ..." in the section
  4557:8328, file IV92js0q2cBHmHmDxB0zxM). DiaryTimeline picks this card when
  the skin's `layouts.diary` is `alt` (composables/useLayoutMode.ts); the
  classic card stays as it is, so the gold layout does not move.

  What differs from the classic card:
    banner   -- an outlined line, no fill, any tone;
    checkin / feedback -- the same organic bubble (DiaryBubbleShape) at 1.1,
                text in the role classes (Action small + Caption);
    practice -- the verified mark after the master name (5 px away), the
                outcome tag with 6 px sides, centred on the row of the time;
    entry    -- a note tile with the journal artwork (a dream keeps its glyph);
    activity -- an artwork card: title, day and time, the thoughts line.

  Sizes are the design's px, scaled only by `--dgs` (1, smaller on a narrow
  screen so a card still fits the rail); text never scales: it takes the role
  classes of global.css (.velo-type-*), not the diary's entry scale.
-->

<template>
  <!-- ===================== BOOKING LINE (outlined) ===================== -->
  <div v-if="form === 'banner'" class="tg tg--banner">
    <p class="velo-type-caption">{{ bannerLine1 }}</p>
    <p v-if="bannerLine2" class="velo-type-caption">{{ bannerLine2 }}</p>
  </div>

  <!-- ===================== CHECK-IN (bubble, lobe left) ===================== -->
  <button v-else-if="form === 'checkin'" type="button" class="tg tg--checkin" @click="onTap">
    <DiaryBubbleShape side="left" />
    <span class="tg__slot" aria-hidden="true">
      <component :is="standardIcon" :size="41" />
    </span>
    <span class="tg__bubble-body">
      <span class="velo-type-action-small tg__line tg__kind">{{ baseTitle }}</span>
      <span class="velo-type-caption tg__line tg__line--sub">{{ bubblePreview }}</span>
    </span>
  </button>

  <!-- ===================== FEEDBACK (mirrored bubble, lobe right) ===================== -->
  <button v-else-if="form === 'feedback'" type="button" class="tg tg--feedback" @click="onTap">
    <DiaryBubbleShape side="right" />
    <span class="tg__slot" aria-hidden="true">
      <component :is="standardIcon" :size="41" />
    </span>
    <span class="tg__bubble-body">
      <span class="velo-type-action-small tg__line tg__kind">{{ baseTitle }}</span>
      <span class="velo-type-caption tg__line tg__line--sub">{{ bubblePreview }}</span>
    </span>
  </button>

  <!-- ===================== PRACTICE OUTCOME ===================== -->
  <button v-else-if="form === 'practice'" type="button" class="tg tg--practice" @click="onTap">
    <span class="tg__art tg__art--practice" aria-hidden="true">
      <component :is="directionIcon" :size="33" />
    </span>
    <span class="tg__prac-head">
      <span class="velo-type-action-small tg__line">{{ practiceTitle }}</span>
      <span v-if="masterName" class="tg__master">
        <span class="tg__avatar" aria-hidden="true">
          <img
            v-if="masterAvatarUrl"
            :src="masterAvatarUrl"
            alt=""
            class="tg__avatar-img"
            loading="lazy"
            decoding="async"
          />
        </span>
        <span class="velo-type-caption tg__line tg__line--sub tg__master-name">{{
          masterName
        }}</span>
        <IconVerified v-if="masterVerified" class="tg__verified" :size="11.4" />
      </span>
    </span>
    <span class="tg__prac-meta">
      <span v-if="practiceTime" class="velo-type-caption tg__cell">
        <IconCalendar :size="10.7" />{{ practiceTime }}
      </span>
      <span v-if="practiceDuration" class="velo-type-caption tg__cell">
        <IconClock :size="10.7" />{{ practiceDuration }}
      </span>
      <!-- Attended shows the check and the label (i18n:display.outcome.attended);
           a miss keeps its own label (i18n:display.outcome.no_show). -->
      <span
        class="velo-type-label tg__status"
        :class="`tg__status--${outcomeStatus}`"
        data-testid="outcome-tag"
      >
        <IconCheck v-if="outcomeAttended" :size="9" />{{ outcomeLabel }}
      </span>
    </span>
  </button>

  <!-- ===================== NOTE / DREAM (tile + text box) ===================== -->
  <button v-else-if="form === 'entry'" type="button" class="tg tg--entry" @click="onTap">
    <span class="tg__tile" aria-hidden="true">
      <IconDiaryJournal v-if="kind === 'note'" class="tg__tile-art" :size="31.7" />
      <component :is="standardIcon" v-else :size="28" />
    </span>
    <span class="tg__entry-body">
      <span class="velo-type-action-small tg__line tg__kind">{{ baseTitle }}</span>
      <span class="velo-type-caption tg__line tg__line--sub">{{ preview ?? '' }}</span>
    </span>
  </button>

  <!-- ===================== EXTERNAL ACTIVITY (inert artwork card) ===================== -->
  <div v-else-if="form === 'activity'" class="tg tg--activity">
    <span class="tg__art tg__art--activity" aria-hidden="true">
      <IconDiaryActivity :size="33" />
    </span>
    <span
      class="velo-type-action-small tg__line tg__act-title"
      :class="{ tg__kind: activityTypeKnown }"
      >{{ baseTitle }}</span
    >
    <span class="velo-type-caption tg__act-meta">
      <span class="tg__cell"><IconCalendar :size="10.7" />{{ dayMonthLine }}</span>
      <span class="tg__cell"><IconClock :size="10.7" />{{ dateLine }}</span>
    </span>
    <span v-if="preview" class="velo-type-caption tg__line tg__line--sub tg__act-note">{{
      preview
    }}</span>
  </div>

  <!-- ===================== UNKNOWN KIND (explicit fallback) ===================== -->
  <div v-else class="tg tg--fallback">
    <p v-if="baseTitle" class="velo-type-caption tg__fallback-title">{{ baseTitle }}</p>
    <p v-if="preview" class="velo-type-caption">{{ preview }}</p>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useDiaryCardModel } from '@/composables/useDiaryCardModel'
import DiaryBubbleShape from '@/components/shared/DiaryBubbleShape.vue'
import {
  IconCheck,
  IconCalendar,
  IconClock,
  IconDiaryActivity,
  IconDiaryJournal,
  IconVerified,
} from '@/components/icons'
import type { DiaryEventKind, DiaryFeedItem } from '@/api/types'

const props = defineProps<{
  item: DiaryFeedItem
  timezone?: string | undefined
}>()

const emit = defineEmits<{
  tap: [payload: { item: DiaryFeedItem; editable: boolean }]
}>()

// The shared card model: the same kind -> title / icon / preview derivation as the classic card.
const {
  kind,
  baseTitle,
  preview,
  dateLine,
  dayMonthLine,
  standardIcon,
  directionIcon,
  bannerSubtitle,
  practiceTitle,
  masterName,
  masterAvatarUrl,
  masterVerified,
  practiceTime,
  practiceDuration,
  outcomeStatus,
  outcomeLabel,
  ratingLabel,
  moodLabel,
  editable,
} = useDiaryCardModel(
  () => props.item,
  () => props.timezone,
)

// -- form resolution: explicit kind -> form, anything else is the inert fallback ------
type ThreadForm = 'banner' | 'checkin' | 'feedback' | 'practice' | 'entry' | 'activity' | 'fallback'

const FORM_BY_KIND: Record<DiaryEventKind, ThreadForm> = {
  booking_confirmed: 'banner',
  booking_cancelled_by_user: 'banner',
  practice_rescheduled: 'banner',
  practice_cancelled_by_master: 'banner',
  checkin: 'checkin',
  feedback: 'feedback',
  practice_outcome: 'practice',
  note: 'entry',
  dream: 'entry',
  external_activity: 'activity',
  thread_started: 'fallback',
}
// The feed's kind is an open string at runtime: the lookup is typed open.
const formByKind: Readonly<Partial<Record<string, ThreadForm>>> = FORM_BY_KIND
const form = computed<ThreadForm>(() => formByKind[kind.value] ?? 'fallback')

// -- banner copy: the same lines as the classic card ------------------------------------
const bannerLine1 = computed(() =>
  kind.value === 'booking_confirmed' ? t('diary.bannerConfirmedTitle') : baseTitle.value,
)
const bannerLine2 = computed(() => {
  if (kind.value !== 'booking_confirmed') return bannerSubtitle.value
  return masterName.value
    ? t('diary.bannerConfirmedRef', { title: practiceTitle.value, master: masterName.value })
    : t('diary.bannerConfirmedRefNoMaster', { title: practiceTitle.value })
})

// -- bubble copy: the comment preview; the mood / rating label only when there is none ----
const bubblePreview = computed(() => {
  if (preview.value) return preview.value
  return form.value === 'checkin' ? moodLabel.value : ratingLabel.value
})

const outcomeAttended = computed(() => outcomeStatus.value === 'attended')

// An activity of a dictionary type is titled by its label (i18n:display.externalActivity.*), set lowercase like the
// other kind labels; a custom activity keeps the user's own name as typed.
const activityTypeKnown = computed(() => {
  const type = props.item.snapshot?.['activity_type']
  return typeof type === 'string' && type !== 'custom'
})

function onTap(): void {
  emit('tap', { item: props.item, editable: editable.value })
}
</script>

<style scoped>
/* Design px at 402 (Figma "Diary / ..."), each scaled by --dgs: 1, and
   smaller on a narrow screen so the widest card (293.65) still fits the 33 px rails
   (320 -> 254 px of room, 340 -> 274, 360 -> 294). The 1.1 of the bubble silhouette
   is the same factor the design drew it at: DiaryBubbleShape reads --velo-de-k. */
.tg {
  --dgs: 1;
  --velo-de-k: calc(1.1 * var(--dgs));
  font-family: var(--font-body);
  color: var(--velo-text-primary);
  border: none;
  background: none;
  padding: 0;
  text-align: left;
  cursor: pointer;
}

@media (max-width: 359px) {
  .tg {
    --dgs: 0.93;
  }
}

@media (max-width: 339px) {
  .tg {
    --dgs: 0.86;
  }
}

/* One text line that never wraps; the second line of a card is the muted one. */
.tg__line {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tg__line--sub {
  color: var(--velo-text-muted);
}

/* The kind labels of the design are lowercase (check-in, diary, meditation); the practice
   title and a custom activity name are the user's text and keep their case. */
.tg__kind {
  text-transform: lowercase;
}

/* ---- booking line: outlined, no fill ---- */
.tg--banner {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: calc(267px * var(--dgs));
  max-width: 100%;
  min-height: calc(48px * var(--dgs));
  padding: var(--velo-gap-10) var(--space-4);
  border: 1px solid var(--velo-border);
  border-radius: var(--radius-md);
  text-align: center;
  cursor: default;
}

/* ---- check-in / feedback: the organic bubble, lobe left / right ---- */
.tg--checkin,
.tg--feedback {
  position: relative;
  width: calc(267px * var(--velo-de-k));
  height: calc(47px * var(--velo-de-k));
  /* paints the silhouette SVG (fill=currentColor) solid white */
  color: var(--velo-bg-card-solid);
}

.tg__slot {
  position: absolute;
  top: calc(5px * var(--dgs));
  width: calc(41px * var(--dgs));
  height: calc(41px * var(--dgs));
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tg__slot :deep(svg) {
  width: 100%;
  height: 100%;
}

.tg--checkin .tg__slot {
  left: calc(5px * var(--dgs));
}

.tg--feedback .tg__slot {
  right: calc(5px * var(--dgs));
}

.tg__bubble-body {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  color: var(--velo-text-primary);
}

.tg--checkin .tg__bubble-body {
  left: calc(85.6px * var(--dgs));
  right: calc(17.6px * var(--dgs));
}

.tg--feedback .tg__bubble-body {
  left: calc(21px * var(--dgs));
  right: calc(85.8px * var(--dgs));
}

/* ---- practice outcome: 239 x 74 card ---- */
.tg--practice,
.tg--activity {
  position: relative;
  display: block;
  width: calc(239.1px * var(--dgs));
  height: calc(74px * var(--dgs));
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-card-solid);
}

.tg__art {
  position: absolute;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--velo-text-primary);
}

.tg__art :deep(svg) {
  width: 100%;
  height: 100%;
}

.tg__art--practice {
  left: calc(10px * var(--dgs));
  top: calc(8.5px * var(--dgs));
  width: calc(33px * var(--dgs));
  height: calc(33px * var(--dgs));
}

.tg__prac-head {
  position: absolute;
  left: calc(54.8px * var(--dgs));
  right: calc(10px * var(--dgs));
  top: calc(7.75px * var(--dgs));
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-2);
  min-width: 0;
}

/* name, then the verified mark 5 px after it (FE-303) */
.tg__master {
  display: flex;
  align-items: center;
  gap: var(--velo-gap-5);
  min-width: 0;
}

.tg__avatar {
  position: relative;
  flex: 0 0 calc(11.4px * var(--dgs));
  width: calc(11.4px * var(--dgs));
  height: calc(11.4px * var(--dgs));
  border-radius: var(--radius-full);
  background: var(--velo-primary);
  overflow: hidden;
}

/* no photo: the design's placeholder, a dark disc with a light dot */
.tg__avatar::after {
  content: '';
  position: absolute;
  inset: 0;
  margin: auto;
  width: 38%;
  height: 38%;
  border-radius: var(--radius-full);
  background: var(--velo-white);
}

.tg__avatar-img {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.tg__master-name {
  flex: 0 1 auto;
}

.tg__verified {
  flex: 0 0 auto;
}

.tg__prac-meta {
  position: absolute;
  left: calc(12px * var(--dgs));
  right: calc(10.3px * var(--dgs));
  bottom: calc(8px * var(--dgs));
  height: calc(17px * var(--dgs));
  display: flex;
  align-items: center;
  gap: var(--velo-gap-5);
}

.tg__cell {
  display: inline-flex;
  align-items: center;
  gap: var(--velo-gap-3);
  color: var(--velo-text-muted);
  white-space: nowrap;
}

/* The outcome tag: 6 px sides, a 4 px gap to the check, centred on the row. */
.tg__status {
  box-sizing: border-box;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  height: 100%;
  padding: 0 var(--velo-gap-6);
  gap: var(--space-1);
  border-radius: var(--velo-radius-4);
  white-space: nowrap;
}

.tg__status--attended {
  background: var(--velo-glass-teal-30);
  color: var(--velo-success-text);
}

.tg__status--no_show {
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-secondary);
}

/* ---- external activity: inert artwork card ---- */
.tg--activity {
  cursor: default;
}

.tg__art--activity {
  left: calc(11px * var(--dgs));
  top: calc(10px * var(--dgs));
  width: calc(33px * var(--dgs));
  height: calc(32px * var(--dgs));
}

.tg__act-title {
  position: absolute;
  left: calc(54.7px * var(--dgs));
  right: calc(10px * var(--dgs));
  top: calc(8.7px * var(--dgs));
}

.tg__act-meta {
  position: absolute;
  left: calc(55px * var(--dgs));
  top: calc(27.7px * var(--dgs));
  display: flex;
  align-items: center;
  gap: var(--velo-gap-5);
}

.tg__act-note {
  position: absolute;
  left: calc(11px * var(--dgs));
  right: calc(13px * var(--dgs));
  top: calc(51px * var(--dgs));
}

/* ---- note / dream: a tile and a text box with a gap between them ---- */
.tg--entry {
  display: flex;
  gap: calc(var(--velo-gap-6) * var(--dgs));
  width: calc(293.3px * var(--dgs));
  max-width: 100%;
  height: calc(51.4px * var(--dgs));
}

.tg__tile {
  position: relative;
  flex: 0 0 calc(51.4px * var(--dgs));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--velo-radius-badge);
  background: var(--velo-bg-card-solid);
  color: var(--velo-text-primary);
}

.tg__tile-art {
  position: absolute;
  left: calc(10px * var(--dgs));
  top: calc(8.1px * var(--dgs));
}

.tg__entry-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 calc((var(--velo-gap-10) + var(--space-2)) * var(--dgs));
  border-radius: var(--velo-radius-badge);
  background: var(--velo-bg-card-solid);
}

/* ---- unknown kind fallback: the inert neutral chip, as in the classic card ---- */
.tg--fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  max-width: 100%;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  border: 1.5px solid var(--velo-border);
  background: var(--velo-glass-blue-15);
  color: var(--velo-text-secondary);
  text-align: center;
  cursor: default;
}
</style>
