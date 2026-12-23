// =============================================================================
// VELO Frontend -- the master's «Zoom» entry to his own practice
// =============================================================================
//
// One behaviour for the two places that offer it: the nearest-practice card on
// the master dashboard and the practice screen (FE-413). Each view draws its
// own buttons; the state, the way in and the retry of a failed meeting live
// here.
//
// Standalone F4: «Zoom» opens the master's live screen, where the meeting
// starts inside VELO (Meeting SDK, as host). No Zoom link is opened anywhere,
// and the server decides there whether he may start it; the button only stays
// honest.
//
// A practice on meet (FE-505) opens the same screen under another word. When
// its call did not open, the way in has the move (i18n:user.screens.meetCall.move.action) beside it.
// =============================================================================

import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import { retryZoomMeeting } from '@/api/practices'
import { myPracticesChanged } from '@/composables/queries/master'
import { useMoveToZoom } from '@/composables/useMoveToZoom'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import { useMeetOutageStore } from '@/stores/meetOutage'
import { onMeet, zoomEntryState, type ZoomEntryStateKind } from '@/utils/zoomEntryState'
import type { PracticeResponse } from '@/api/types'

/**
 * The master's Zoom entry.
 *
 * @param onMeetingChanged - Runs after a retry that moved the meeting, for a
 *  screen that holds its own copy of the practice (the lists are refreshed
 *  here either way).
 *
 * @remarks
 * Every practice passed in must be the current master's OWN: "can he start it"
 * is then "is the meeting ACTIVE" -- the same condition the server's ladder
 * puts before its HOST rung.
 */
export function useMasterZoomEntry(onMeetingChanged?: () => Promise<void>) {
  const router = useRouter()
  const toast = useToast()
  const queryCache = useQueryCache()

  /** Zoom option (FE-163): when off, no «Zoom» / retry entry at all. */
  const enabled = isOptionEnabled('zoom')

  /** The practice whose retry is in flight, if any. */
  const retryingId = ref<string | null>(null)

  /** 'failed' (A4 V2 / PROMPT №572) and 'pending' as for every list row
   *  (utils/zoomEntryState.ts). */
  function stateFor(p: PracticeResponse): ZoomEntryStateKind {
    if (onMeet(p)) return 'ready'
    return zoomEntryState(p.zoom_meeting_status === 'active', p.zoom_meeting_status)
  }

  /** The word on the way in. */
  function labelFor(p: PracticeResponse): string {
    return onMeet(p) ? t('user.screens.practiceLive.start') : 'Zoom'
  }

  function openLive(practiceId: string): void {
    void router.push({ name: 'master-practice-live', params: { practiceId } })
  }

  const outage = useMeetOutageStore()
  const move = useMoveToZoom(
    (_entry, practiceId) => openLive(practiceId),
    () => void onMeetingChanged?.(),
  )

  /** The practice's call did not open: it can go on in Zoom. */
  function offersMove(p: PracticeResponse): boolean {
    return enabled && onMeet(p) && outage.isDown(p.id)
  }

  function enter(p: PracticeResponse): void {
    if (stateFor(p) !== 'ready') {
      toast.info(t('masterScreens.masterDashboard.zoom.preparing'))
      return
    }
    openLive(p.id)
  }

  async function refresh(): Promise<void> {
    await myPracticesChanged(queryCache)
    await onMeetingChanged?.()
  }

  /**
   * A4 V2 (PROMPT №572): retry of a create_failed meeting. The endpoint itself
   * never raises for a Zoom-side failure (same "never blocks" contract as
   * publish) -- it resolves 200 either way, so success/failure is read off the
   * RETURNED zoom_meeting_status, not off a thrown error. Thrown errors here
   * mean the REQUEST itself couldn't be honored (already recovered, ownership,
   * network), not that Zoom said no again.
   */
  async function retry(p: PracticeResponse): Promise<void> {
    if (retryingId.value) return
    retryingId.value = p.id
    try {
      const updated = await retryZoomMeeting(p.id)
      if (updated.zoom_meeting_status === 'active') {
        toast.success(t('masterScreens.masterDashboard.toast.zoomCreated'))
      } else {
        toast.error(t('masterScreens.masterDashboard.toast.zoomStillFailed'))
      }
      await refresh()
    } catch (e) {
      if (e instanceof ApiResponseError && e.code === 'zoom_meeting_not_failed') {
        // Recovered by itself (poller won the race) -- refresh, no error tone.
        toast.info(t('masterScreens.masterDashboard.toast.zoomAlreadyUpdated'))
        await refresh()
      } else {
        toast.error(t('masterScreens.masterDashboard.toast.retryFailed'))
      }
    } finally {
      retryingId.value = null
    }
  }

  return { enabled, retryingId, stateFor, labelFor, enter, retry, offersMove, move }
}
