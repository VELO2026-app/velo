// =============================================================================
// VELO Frontend -- a practice's master moves it to the next service (FE-505,
// BE-422)
// =============================================================================
//
// One question, one request and its refusals for every place that offers the
// move: the call, the practice screen, the master's cards. Each of them draws
// components/shared/MoveMeetingDialog.vue over this and decides in `onMoved`
// where the master goes next.
//
// There is no way back and everybody booked is told at once, so the move is
// always confirmed. It names the meeting it was asked on (its generation), so
// asking again is safe: a practice already moved from there answers the same
// and goes no further.
// =============================================================================

import { onScopeDispose, ref, type Ref } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { ApiResponseError, isGoneError } from '@/api/client'
import { moveMeeting } from '@/api/practices'
import type { EntryResolveResponse } from '@/api/types'
import { myPracticesChanged } from '@/composables/queries/master'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { useCallOutageStore } from '@/stores/callOutage'

/** Why the question is on screen: the call is gone, or the master chose to move. */
export type MoveReason = 'lost' | 'choice'

/** The meeting to move: the practice and the generation the person sees. */
export interface MovedFrom {
  practiceId: string
  generation: number
}

/** The move as MoveMeetingDialog.vue and its screen see it. */
export interface MeetingMove {
  /** Null while nothing is asked. */
  reason: Readonly<Ref<MoveReason | null>>
  moving: Readonly<Ref<boolean>>
  /** Why the last attempt did not work; another one may. */
  problem: Readonly<Ref<string | null>>
  ask: (from: MovedFrom, reason: MoveReason) => void
  /**
   * There is nothing to ask any more. A request already sent is not taken back:
   * if it works the practice is moved, if it fails nobody is told.
   */
  cancel: () => void
  confirm: () => Promise<void>
}

/** Refusals another attempt cannot change. */
const FINAL = new Set(['practice_over', 'practice_cancelled', 'no_next_service', 'no_meeting'])

/**
 * The question and the request of moving a practice to the next service.
 *
 * @param onMoved - The practice is moved; `entry` is the master's own way in.
 *  Not called once the screen that asked is gone.
 * @param onRefused - It cannot be moved any more: what the screen shows is old.
 */
export function useMoveMeeting(
  onMoved: (entry: EntryResolveResponse, practiceId: string) => void,
  onRefused?: () => void,
): MeetingMove {
  const toast = useToast()
  const queryCache = useQueryCache()
  const outage = useCallOutageStore()

  const reason = ref<MoveReason | null>(null)
  const moving = ref(false)
  const problem = ref<string | null>(null)
  let from: MovedFrom = { practiceId: '', generation: 0 }
  let gone = false
  /** Cancelled while the request was on its way. */
  let withdrawn = false

  onScopeDispose(() => {
    gone = true
  })

  function ask(meeting: MovedFrom, why: MoveReason): void {
    if (moving.value) return
    from = meeting
    problem.value = null
    reason.value = why
  }

  function cancel(): void {
    if (moving.value) withdrawn = true
    else reason.value = null
  }

  function onFailed(error: unknown): void {
    if (withdrawn) {
      reason.value = null
      return
    }
    const code = error instanceof ApiResponseError ? error.code : null
    if (isGoneError(error) || (code !== null && FINAL.has(code))) {
      reason.value = null
      toast.error(t('user.screens.practiceMove.refused'))
      void myPracticesChanged(queryCache)
      onRefused?.()
      return
    }
    if (code === 'service_busy') problem.value = t('user.screens.practiceMove.busy')
    else if (code === 'move_in_progress') {
      problem.value = t('user.screens.practiceMove.inProgress')
    } else problem.value = t('user.screens.practiceMove.failed')
  }

  async function confirm(): Promise<void> {
    if (moving.value || reason.value === null) return
    const { practiceId, generation } = from
    moving.value = true
    withdrawn = false
    problem.value = null
    try {
      const entry = await moveMeeting(practiceId, generation)
      outage.forget(practiceId)
      void myPracticesChanged(queryCache)
      if (gone) return
      reason.value = null
      onMoved(entry, practiceId)
    } catch (e) {
      if (!gone) onFailed(e)
    } finally {
      moving.value = false
    }
  }

  return { reason, moving, problem, ask, cancel, confirm }
}
