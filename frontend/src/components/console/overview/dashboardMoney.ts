// =============================================================================
// VELO Frontend -- the money blocks of the dashboard (FE-371)
// =============================================================================
//
// Margin, revenue by direction and the masters of the month. They read the
// finance reports (api/financeReports.ts); the month report behind two of them
// only a demo build can answer, so the blocks are the demo's,
// and they belong to the Finance module: a role without it sees none of them
// and nothing asks for them. The reports are monthly while the dashboard steps
// by week or month, so the blocks show the month of the window and name it.
//
// The build literal guards the imports: a normal build carries no block.
// =============================================================================

import { computed, defineAsyncComponent, type Component, type ComputedRef } from 'vue'
import { DateTime } from 'luxon'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { AdminPeriodWindow } from '@/composables/queries/admin'

/**
 * The month the money blocks report for a window of the dashboard: a month
 * window is its month; a week window is the month the week ends in, and the
 * current week the current month.
 *
 * @param window - the window on screen
 * @param now - the present moment in the viewer's time zone
 * @returns `YYYY-MM`
 */
export function moneyMonth(window: AdminPeriodWindow, now: DateTime): string {
  if (window.period === 'month') return now.plus({ months: window.offset }).toFormat('yyyy-MM')
  const day = window.offset === 0 ? now : now.plus({ weeks: window.offset }).endOf('week')
  return day.toFormat('yyyy-MM')
}

/** What the dashboard needs to draw its money blocks. */
export interface DashboardMoney {
  /** The role has the Finance module (false while its levels are unknown). */
  shown: ComputedRef<boolean>
  /** The month the blocks report, `YYYY-MM`. */
  month: ComputedRef<string>
  /** The margin figure, a tile of the figures row. */
  MarginTile: Component
  /** Revenue by direction. */
  DirectionsCard: Component
  /** The masters of the month. */
  TopMastersCard: Component
}

/**
 * The money blocks of the dashboard, or null in a build without the reports.
 *
 * @param window - the window on screen
 */
export function useDashboardMoney(window: () => AdminPeriodWindow): DashboardMoney | null {
  if (__FINANCE_DEMO__) {
    const { maySeeMoney } = useConsoleAccess()
    const zone = useViewerTimezone()
    return {
      shown: computed(() => maySeeMoney()),
      month: computed(() => moneyMonth(window(), DateTime.now().setZone(zone.value))),
      MarginTile: defineAsyncComponent(
        () => import('@/components/console/overview/MarginTile.vue'),
      ),
      DirectionsCard: defineAsyncComponent(
        () => import('@/components/console/overview/DirectionsCard.vue'),
      ),
      TopMastersCard: defineAsyncComponent(
        () => import('@/components/console/overview/TopMastersCard.vue'),
      ),
    }
  }
  return null
}
