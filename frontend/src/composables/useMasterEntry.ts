// =============================================================================
// VELO Frontend -- the master's way into his own practice
// =============================================================================
//
// One behaviour for the two places that offer it: the nearest-practice card on
// the master dashboard and the practice screen (FE-413). Each view draws its
// own buttons; the state, the way in, the retry of a meeting that was not made
// and the move to the next service live here.
//
// The button opens the master's live screen, where the call starts inside
// VELO, whatever service holds it. The server decides there whether he may
// start it; the button only stays honest.
// =============================================================================

import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useQueryCache } from '@pinia/colada'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import { retryMeeting } from '@/api/practices'
import { myPracticesChanged } from '@/composables/queries/master'
import { useMoveMeeting } from '@/composables/useMoveMeeting'
import { useToast } from '@/composables/useToast'
import { isOptionEnabled } from '@/platform/instance'
import { useCallOutageStore } from '@/stores/callOutage'
import type { PracticeResponse } from '@/api/types'

/**
 * What the master can do: start; wait; ask for the meeting again; nothing (the
 * meeting has no way in); or the practice has no call and no button.
 */
export type MasterEntryState = 'ready' | 'pending' | 'retry' | 'unavailable' | 'none'

/**
 * The master's entry.
 *
 * @param onMeetingChanged - Runs after a retry or a move, for a screen that
 *  holds its own copy of the practice (the lists are refreshed here either
 *  way).
 *
 * @remarks
 * Every practice passed in must be the current master's OWN: `no_place` and
 * the move are said to him alone.
 */
export function useMasterEntry(onMeetingChanged?: () => Promise<void>) {
  const router = useRouter()
  const toast = useToast()
  const queryCache = useQueryCache()
  const outage = useCallOutageStore()

  /** The practice whose retry is in flight, if any. */
  const retryingId = ref<string | null>(null)

  /**
   * The meeting decides and not the option (FE-163): one made before the calls
   * were turned off still opens. A practice published while they were off has
   * no meeting; with them on it can be asked for.
   */
  function stateFor(p: PracticeResponse): MasterEntryState {
    const state = p.entry_state ?? 'none'
    switch (state) {
      case 'ready':
      case 'pending':
      case 'unavailable':
        return state
      case 'failed':
      case 'no_place':
        return 'retry'
      case 'none':
        return isOptionEnabled('stream') ? 'retry' : 'none'
    }
  }

  /** Why the practice cannot be started, in the master's words. */
  function noteFor(p: PracticeResponse): string | null {
    switch (stateFor(p)) {
      case 'retry':
        return p.entry_state === 'no_place'
          ? t('masterScreens.masterDashboard.meetingNoPlace')
          : t('masterScreens.masterDashboard.meetingCreateFailed')
      case 'unavailable':
        return t('user.screens.userDashboard.entryUnavailable')
      case 'ready':
        return offersMove(p) ? t('user.screens.practiceMove.lostTitle') : null
      case 'pending':
      case 'none':
        return null
    }
  }

  function openLive(practiceId: string): void {
    void router.push({ name: 'master-practice-live', params: { practiceId } })
  }

  const move = useMoveMeeting(
    (_entry, practiceId) => openLive(practiceId),
    () => void onMeetingChanged?.(),
  )

  /** The practice's call does not open, and there is a service to move it to. */
  function offersMove(p: PracticeResponse): boolean {
    if (p.meeting_can_move !== true) return false
    return p.entry_state === 'unavailable' || (p.entry_state === 'ready' && outage.isDown(p.id))
  }

  function askToMove(p: PracticeResponse): void {
    move.ask({ practiceId: p.id, generation: p.meeting_generation ?? 0 }, 'choice')
  }

  function enter(p: PracticeResponse): void {
    const state = stateFor(p)
    if (state === 'ready') openLive(p.id)
    else if (state === 'pending') {
      toast.info(t('masterScreens.masterDashboard.meeting.preparing'))
    }
  }

  async function refresh(): Promise<void> {
    await myPracticesChanged(queryCache)
    await onMeetingChanged?.()
  }

  /**
   * Ask for the meeting again (A4 V2, PROMPT №572). It is made in the
   * background: the answer says it is on its way, not that it is there.
   */
  async function retry(p: PracticeResponse): Promise<void> {
    if (retryingId.value) return
    retryingId.value = p.id
    try {
      await retryMeeting(p.id)
      toast.success(t('masterScreens.masterDashboard.toast.meetingAsked'))
      await refresh()
    } catch (e) {
      if (e instanceof ApiResponseError && e.code === 'meeting_not_failed') {
        // It was made meanwhile -- refresh, no error tone.
        toast.info(t('masterScreens.masterDashboard.toast.meetingAlreadyUpdated'))
        await refresh()
      } else {
        toast.error(t('masterScreens.masterDashboard.toast.retryFailed'))
      }
    } finally {
      retryingId.value = null
    }
  }

  return { retryingId, stateFor, noteFor, enter, retry, offersMove, askToMove, move }
}
