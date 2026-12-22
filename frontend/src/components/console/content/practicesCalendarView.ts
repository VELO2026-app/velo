// =============================================================================
// VELO Frontend -- the calendar view of the practices, where the build has it (FE-370)
// =============================================================================
//
// The __FINANCE_DEMO__ literal guards the import, so a normal build does not
// carry the calendar.
// =============================================================================

import { defineAsyncComponent, type Component } from 'vue'

/** The calendar of a demo build; null -- the build has no calendar. */
export function practicesCalendarView(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/content/PracticesCalendar.vue'))
  }
  return null
}
