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

/** Day pills the strip shows besides its stationary month chip (WeekStrip: six columns). */
export const STRIP_VISIBLE_DAYS = 5

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

/** A local-midnight day of a 'YYYY-MM-DD' key. */
function dayOf(key: string): DateTime {
  return DateTime.fromISO(key)
}

/** The key `delta` calendar days from `key` (DST-safe: calendar arithmetic, not 24 h steps). */
function shiftKey(key: string, delta: number): string {
  return dayOf(key).plus({ days: delta }).toFormat('yyyy-MM-dd')
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
function daysBetween(from: string, to: string): number {
  return Math.round(dayOf(to).diff(dayOf(from), 'days').days)
}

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

  const start =
    initialDay !== null &&
    DAY_KEY.test(initialDay) &&
    dayOf(initialDay).isValid &&
    initialDay >= todayKey.value
      ? initialDay
      : todayKey.value

  const selected = ref(start)
  // A restored day inside the first five pills keeps today first; a farther one
  // opens as the first pill, so it is on screen.
  const anchor = ref(
    daysBetween(todayKey.value, start) < STRIP_VISIBLE_DAYS ? todayKey.value : start,
  )

  // Keys sort as dates, so "not before today" is a string comparison.
  const anchorKey = computed(() => (anchor.value < todayKey.value ? todayKey.value : anchor.value))
  const selectedDate = computed(() =>
    selected.value < todayKey.value ? todayKey.value : selected.value,
  )

  const days = computed(() =>
    Array.from({ length: 7 }, (_, i) => dayOf(shiftKey(anchorKey.value, i)).toJSDate()),
  )
  const visibleEndKey = computed(() => shiftKey(anchorKey.value, STRIP_VISIBLE_DAYS - 1))
  const maxBackDays = computed(() => daysBetween(todayKey.value, anchorKey.value))

  function selectDay(key: string): void {
    selected.value = key
  }

  function shiftDays(delta: number): void {
    // Counted from the effective anchor, which is never before today: a shift
    // back past today lands on today, and the next shift starts from there.
    anchor.value = shiftKey(anchorKey.value, delta)
  }

  return { days, selectedDate, todayKey, visibleEndKey, maxBackDays, selectDay, shiftDays }
}
