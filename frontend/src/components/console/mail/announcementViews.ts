// =============================================================================
// VELO Frontend -- what a demo build puts in the mail module (FE-367, FE-271)
// =============================================================================
//
// The audiences, channels, button, schedule and test send, and the history of
// the sent ones, exist only where the build has a source for them
// (api/adminAnnouncements.ts). The build literal guards each import, so a
// normal build carries none of it. Functions, not constants: they are read
// when a screen sets up.
// =============================================================================

import { defineAsyncComponent, type Component } from 'vue'

/** The fuller form, or null in a build without it. */
export function announcementDemoForm(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/mail/AnnouncementDemoForm.vue'))
  }
  return null
}

/**
 * The history of the sent announcements (BE-256), or null in a build without
 * a source of it.
 */
export function announcementHistory(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/mail/SentAnnouncements.vue'))
  }
  return null
}
