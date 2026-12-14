// =============================================================================
// VELO Frontend -- usePracticeWindows (NEW-10)
// =============================================================================
//
// Pure helper functions for check-in and feedback time window checks.
// Extracted from UserDashboardView and PracticeDetailView to avoid
// duplicating the same arithmetic in two places.
//
// Both views keep their own reactive `now` ref and computeds --
// these helpers only handle the math.
//
// The windows' lengths are the instance's settings (utils/appSettings, FE-436);
// a screen that uses these calls useAppSettings() to read them from the server.
// =============================================================================

import { appSettings } from '@/utils/appSettings'

/**
 * Returns true if `now` is within the check-in window for a practice.
 * Window: [scheduledAt - checkin_window_hours, scheduledAt]
 */
export function isInCheckinWindow(scheduledAtMs: number, nowMs: number): boolean {
  const windowStartMs = scheduledAtMs - appSettings().checkin_window_hours * 60 * 60 * 1000
  return nowMs >= windowStartMs && nowMs <= scheduledAtMs
}

/**
 * Returns true if `now` is within the feedback window for a practice.
 * Window: [scheduledAt + durationMinutes, scheduledAt + durationMinutes + feedback_window_hours]
 */
export function isInFeedbackWindow(
  scheduledAtMs: number,
  durationMinutes: number,
  nowMs: number,
): boolean {
  const practiceEndMs = scheduledAtMs + durationMinutes * 60 * 1000
  const feedbackEndMs = practiceEndMs + appSettings().feedback_window_hours * 60 * 60 * 1000
  return nowMs >= practiceEndMs && nowMs <= feedbackEndMs
}
