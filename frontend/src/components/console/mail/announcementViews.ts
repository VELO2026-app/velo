// =============================================================================
// VELO Frontend -- the announcement form a demo build puts in place (FE-367)
// =============================================================================
//
// The audiences, channels, button, schedule and test send exist only where the
// build has a source for them (api/adminAnnouncements.ts). The build literal
// guards the import, so a normal build carries none of it. A function, not a
// constant: it is read when the form sets up.
// =============================================================================

import { defineAsyncComponent, type Component } from 'vue'

/** The fuller form, or null in a build without it. */
export function announcementDemoForm(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/mail/AnnouncementDemoForm.vue'))
  }
  return null
}
