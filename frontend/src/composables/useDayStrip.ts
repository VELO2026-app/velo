// =============================================================================
// VELO Frontend -- useDayStrip (FE-302)
// =============================================================================
//
// Screen-local state of a WeekStrip (components/shared/WeekStrip.vue): which
// day the ribbon starts at, which day is selected, how far the ribbon may
// still move back. The strip itself is a dumb component; the user calendar
// keeps this state in a Pinia store (stores/calendar.ts) because the week it
// loads hangs off it. A screen that filters a list it already has needs only
// the state, so it lives here, per mount.
//
// Day keys are LOCAL calendar days ('YYYY-MM-DD', the device's zone: the same
// keys the strip draws, stores/calendar.ts `localDateKey`). The strip never
// goes into the past: a past day cannot hold an upcoming session.
//
// `now` is the screen's own clock (useNow), not Date.now(): the strip follows
// the screen's lifecycle and a test pins it.
// =============================================================================

import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { DateTime } from 'luxon'
import { localDateKey } from '@/stores/calendar'
import {
  clampToToday,
  daysBetweenKeys,
  isDayKey,
  shiftDayKey,
  stripAnchorFor,
  STRIP_VISIBLE_DAYS,
} from '@/utils/dayKeys'

/** The state a WeekStrip needs from its screen. */
export interface DayStrip {
  /** The 7 days from the ribbon's start (the strip reads the first; the rest is the contract). */
  days: ComputedRef<Date[]>
  /** The selected day: never before today, so a clock that passes midnight cannot strand it. */
  selectedDate: ComputedRef<string>
  /** Today's key, from the screen's clock. */
  todayKey: ComputedRef<string>
  /** The last of the five visible day pills. */
  visibleEndKey: ComputedRef<string>
  /** Days the ribbon may still move back before it starts at today. */
  maxBackDays: ComputedRef<number>
  /** Select a day by its key. */
  selectDay: (key: string) => void
  /** Select a day picked outside the strip (the month sheet) and bring the strip to it. */
  showDay: (key: string) => void
  /** Move the ribbon by `delta` days (never before today); the selection keeps its date. */
  shiftDays: (delta: number) => void
}

/**
 * The strip's state for one screen mount.
 *
 * @param now - The screen's clock in ms (`useNow`).
 * @param initialDay - A day to open on (for instance one restored from the URL);
 *   anything that is not a valid day from today on is ignored, so it opens on today.
 * @returns The props and handlers of a WeekStrip.
 */
export function useDayStrip(
  now: Readonly<Ref<number>>,
  initialDay: string | null = null,
): DayStrip {
  const todayKey = computed(() => localDateKey(new Date(now.value)))

  // A day that is no day opens on today; a past day does too (the clamps below).
  const start = initialDay !== null && isDayKey(initialDay) ? initialDay : todayKey.value

  const selected = ref(start)
  // A restored day inside the first five pills keeps today first; a farther one
  // opens as the first pill, so it is on screen.
  const anchor = ref(
    daysBetweenKeys(todayKey.value, start) < STRIP_VISIBLE_DAYS ? todayKey.value : start,
  )

  // "Never before today": the stored day may fall behind a clock that passes midnight.
  const anchorKey = computed(() => clampToToday(anchor.value, todayKey.value))
  const selectedDate = computed(() => clampToToday(selected.value, todayKey.value))

  const days = computed(() =>
    Array.from({ length: 7 }, (_, i) =>
      DateTime.fromISO(shiftDayKey(anchorKey.value, i)).toJSDate(),
    ),
  )
  const visibleEndKey = computed(() => shiftDayKey(anchorKey.value, STRIP_VISIBLE_DAYS - 1))
  const maxBackDays = computed(() => daysBetweenKeys(todayKey.value, anchorKey.value))

  function selectDay(key: string): void {
    selected.value = key
  }

  function showDay(key: string): void {
    selected.value = key
    anchor.value = stripAnchorFor(key, todayKey.value)
  }

  function shiftDays(delta: number): void {
    // Counted from the effective anchor, which is never before today: a shift
    // back past today lands on today, and the next shift starts from there.
    anchor.value = shiftDayKey(anchorKey.value, delta)
  }

  return {
    days,
    selectedDate,
    todayKey,
    visibleEndKey,
    maxBackDays,
    selectDay,
    showDay,
    shiftDays,
  }
}
