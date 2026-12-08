// =============================================================================
// VELO Frontend -- the month of a console screen, in the URL (FE-353)
// =============================================================================
//
// `?month=2026-10`, so a reload and the back button land on the same month. No
// parameter means the current month in the viewer's time zone; a month in the
// future or a value that is not a month falls back to it. The screen steps back
// without a limit; its control (ConsoleStepper) turns the step forward off on
// the current month.
// =============================================================================

import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { DateTime } from 'luxon'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const FORMAT = 'yyyy-MM'

/**
 * The month a console screen shows, kept in the `month` query parameter.
 *
 * @param dropOnStep - query parameters that belong to the month left behind
 *   (a page of its list)
 */
export function useUrlMonth(dropOnStep: readonly string[] = []) {
  const route = useRoute()
  const router = useRouter()
  const timeZone = useViewerTimezone()

  const currentMonth = (): string => DateTime.now().setZone(timeZone.value).toFormat(FORMAT)

  const month = computed<string>(() => {
    const raw = route.query.month
    const current = currentMonth()
    if (typeof raw !== 'string' || !DateTime.fromFormat(raw, FORMAT).isValid) return current
    // `YYYY-MM` strings order as the months do.
    return raw < current ? raw : current
  })

  const isCurrent = computed(() => month.value === currentMonth())

  /** Move by whole months. The current month leaves the URL. */
  function step(months: number): void {
    const next = DateTime.fromFormat(month.value, FORMAT).plus({ months }).toFormat(FORMAT)
    const dropped = Object.fromEntries(dropOnStep.map((key) => [key, undefined]))
    void router.replace({
      query: { ...route.query, ...dropped, month: next === currentMonth() ? undefined : next },
    })
  }

  return {
    /** The month on screen, `YYYY-MM`. */
    month,
    /** The month on screen is the current one (no step forward). */
    isCurrent,
    step,
  }
}
