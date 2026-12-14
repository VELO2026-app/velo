// =============================================================================
// VELO Frontend -- Mood Scale (FE-85, tz-mood-scale.md)
// =============================================================================
//
// The numeric contract of the unified 1..10 state scale shared by Check-in
// (mood) and Feedback (rating): five emotions, two scores each. The label set
// lives here too, so a saved score is never named a different emotion later
// (tz §1, translated: the numeric contract and the labels live in one shared
// scale module).
//
// PURE module: no .vue imports (tz §4.3). The key -> icon binding lives in
// utils/ratingIcons.ts (UI layer), the interaction lives in MoodSlider.vue.
//
// Canonical index formula (tz §1):
//   const index = Math.floor((clamp(score, 1, 10) - 1) / 2)
// Drag on the range keeps the exact number the user stopped on (1/3/5/7/9
// included); a card tap / finished swipe picks the TOP score of the pair
// (2/4/6/8/10). The boundary between emotions is 2|3, 4|5, 6|7, 8|9.
//
// SERVER ZONES (BE-77): the backend splits every stored score into the same
// five zones and sends the zone KEY (ScoreZone in generated.ts) on its feeds
// and distributions. MoodScaleKey is checked against ScoreZone at the type
// level below -- a key added, removed or renamed on either side fails
// vue-tsc, so the two vocabularies cannot drift. That check is a lock on this
// module, not a second dictionary.
// =============================================================================

import type { ScoreZone } from '@/api/types'
import i18n from '@/locales'

const { t } = i18n.global

/** The five emotions of the 1..10 mood and rating scale, worst to best. */
export type MoodScaleKey = 'bad' | 'low' | 'neutral' | 'good' | 'fire'

// Exact type equality (not mutual assignability, which a union subset would
// pass through a widening context). Exported so noUnusedLocals keeps it.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type AssertTrue<T extends true> = T
/**
 * Compile-time lock: the front's zone keys equal the backend's ScoreZone exactly.
 * Nothing imports it; the export is what keeps noUnusedLocals quiet.
 *
 * @internal
 */
export type MoodScaleKeyMatchesServerZone = AssertTrue<Equal<MoodScaleKey, ScoreZone>>

/** Lowest score of the scale. */
export const MOOD_SCALE_MIN = 1
/** Highest score of the scale. */
export const MOOD_SCALE_MAX = 10

/**
 * Both forms open here: the EXACT score 5 with its neutral label
 * (i18n:mood.neutral) (tz §2.4). Not a zone centre -- submitting an untouched
 * form sends 5, not the pair's click value 6.
 */
export const MOOD_SCALE_DEFAULT_SCORE = 5

/** Scale order, left to right on the slider. */
export const MOOD_SCALE_KEYS = [
  'bad',
  'low',
  'neutral',
  'good',
  'fire',
] as const satisfies readonly MoodScaleKey[]

// Labels resolve at ACCESS time (getters), not at import: a saved score is
// named by the ACTIVE locale's emotion word (tz-i18n 1.1).
/** Emotion word per zone, resolved in the active locale at access time. */
export const MOOD_SCALE_LABELS: Record<MoodScaleKey, string> = {
  get bad(): string {
    return t('mood.bad')
  },
  get low(): string {
    return t('mood.low')
  },
  get neutral(): string {
    return t('mood.neutral')
  },
  get good(): string {
    return t('mood.good')
  },
  get fire(): string {
    return t('mood.fire')
  },
}

/** Display-side clamp of a (possibly damaged) stored score. */
export function clampMoodScore(score: number): number {
  // NaN has no ordering, so it cannot clamp -- it degrades to the default.
  // +/-Infinity clamp naturally onto the scale ends below.
  if (Number.isNaN(score)) return MOOD_SCALE_DEFAULT_SCORE
  return Math.min(MOOD_SCALE_MAX, Math.max(MOOD_SCALE_MIN, Math.round(score)))
}

/** `score -> emotion index 0..4` (the canonical tz formula). */
/** The five emotion positions on the strip, 0..4 left-to-right. */
export type MoodScaleIndex = 0 | 1 | 2 | 3 | 4

/** `score -> emotion index 0..4` (the canonical tz formula), narrowed to the
 *  tuple-index union so `MOOD_SCALE_KEYS[index]` stays a total lookup. */
export function moodIndexFromScore(score: number): MoodScaleIndex {
  // clampMoodScore ∈ 1..10  =>  (score - 1) / 2 ∈ 0..4.5  =>  floor ∈ 0..4.
  return Math.floor((clampMoodScore(score) - 1) / 2) as MoodScaleIndex
}

/** `index -> the emotion's tap/swipe score`: the TOP value of its pair (tz §1). */
export function moodScoreFromIndex(index: number): number {
  return Math.min(MOOD_SCALE_KEYS.length - 1, Math.max(0, Math.round(index))) * 2 + 2
}

/**
 * `score -> thumb position 0..100` with the neutral pair on the middle of the track (FE-332).
 * The linear position of 5 is 44.4% and of 6 is 55.6%: neither is the middle, so the thumb
 * sat off the centre of the neutral card. Here the scores below the neutral pair share the
 * left half (1 at 0%, 5 at 50%) and the scores above it the right half (6 at 50%, 10 at
 * 100%): the neutral pair, 5 and 6, both rest on the centre, and the end scores stay on the
 * track ends. A pure function of the score, so a trip to an end and back lands on the centre.
 */
export function moodThumbPercentCentered(score: number): number {
  const clamped = clampMoodScore(score)
  const neutralHigh = moodScoreFromIndex(2) // 6: the top of the neutral pair
  const neutralLow = neutralHigh - 1 // 5
  if (clamped <= neutralLow)
    return ((clamped - MOOD_SCALE_MIN) / (neutralLow - MOOD_SCALE_MIN)) * 50
  return 50 + ((clamped - neutralHigh) / (MOOD_SCALE_MAX - neutralHigh)) * 50
}

/** `score -> semantic key` ('bad' | 'low' | 'neutral' | 'good' | 'fire'). */
export function moodKeyFromScore(score: number): MoodScaleKey {
  return MOOD_SCALE_KEYS[moodIndexFromScore(score)]
}

/** `score -> the emotion label` (i18n:mood.bad .. i18n:mood.fire). One label set for both forms. */
export function moodLabelFromScore(score: number): string {
  return MOOD_SCALE_LABELS[moodKeyFromScore(score)]
}

/** Range input's aria-valuetext, composed via i18n:mood.valueText (tz §8). */
export function moodValueText(score: number): string {
  return t('mood.valueText', {
    score: clampMoodScore(score),
    max: MOOD_SCALE_MAX,
    label: moodLabelFromScore(score),
  })
}

/** Sum of a per-zone count record (the server's ScoreZoneCounts). */
export function zoneTotal(counts: Record<MoodScaleKey, number>): number {
  return MOOD_SCALE_KEYS.reduce((sum, key) => sum + counts[key], 0)
}

/** `Per-zone counts -> rounded percentages` of their total.
 *
 * @returns All-zero record when there are no counts (total 0). */
export function zonePercents(counts: Record<MoodScaleKey, number>): Record<MoodScaleKey, number> {
  const total = zoneTotal(counts)
  const pcts = {} as Record<MoodScaleKey, number>
  for (const key of MOOD_SCALE_KEYS) {
    pcts[key] = total > 0 ? Math.round((counts[key] / total) * 100) : 0
  }
  return pcts
}
