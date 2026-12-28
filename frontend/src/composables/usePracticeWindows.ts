// =============================================================================
// VELO Frontend -- usePracticeWindows (NEW-10)
// =============================================================================
//
// The check-in and feedback time windows, shared by UserDashboardView,
// PracticeDetailView and PracticeLiveView. Each view keeps its own reactive
// `now` ref and computeds -- these functions only do the math.
//
// The windows' lengths are the instance's settings (FE-436). The functions are
// reachable only through usePracticeWindows(), which reads the settings, so no
// screen can judge a window and forget to ask for them.
// =============================================================================

import { useAppSettings } from '@/composables/queries/appSettings'

const HOUR_MS = 60 * 60 * 1000

/** The two windows of a practice, by the instance's settings. */
export interface PracticeWindows {
  /**
   * Whether `now` is within the check-in window:
   * [scheduledAt - checkin_window_hours, scheduledAt].
   */
  isInCheckinWindow: (scheduledAtMs: number, nowMs: number) => boolean
  /**
   * What stands in the Check-in place (FE-546): the button inside the check-in
   * window, the sent note once the check-in is done, nothing before the window
   * or from the start on.
   */
  checkinSlot: (
    scheduledAtMs: number,
    hasCheckin: boolean,
    nowMs: number,
  ) => 'button' | 'sent' | null
  /**
   * Whether `now` is within the feedback window:
   * [end, end + feedback_window_hours], end = scheduledAt + durationMinutes.
   */
  isInFeedbackWindow: (scheduledAtMs: number, durationMinutes: number, nowMs: number) => boolean
}

/** The windows for a screen (call in setup). */
export function usePracticeWindows(): PracticeWindows {
  const settings = useAppSettings()
  function isInCheckinWindow(scheduledAtMs: number, nowMs: number): boolean {
    const windowStartMs = scheduledAtMs - settings.value.checkin_window_hours * HOUR_MS
    return nowMs >= windowStartMs && nowMs <= scheduledAtMs
  }
  return {
    isInCheckinWindow,
    checkinSlot(scheduledAtMs, hasCheckin, nowMs) {
      if (nowMs >= scheduledAtMs) return null
      if (hasCheckin) return 'sent'
      return isInCheckinWindow(scheduledAtMs, nowMs) ? 'button' : null
    },
    isInFeedbackWindow(scheduledAtMs, durationMinutes, nowMs) {
      const practiceEndMs = scheduledAtMs + durationMinutes * 60 * 1000
      const feedbackEndMs = practiceEndMs + settings.value.feedback_window_hours * HOUR_MS
      return nowMs >= practiceEndMs && nowMs <= feedbackEndMs
    },
  }
}
