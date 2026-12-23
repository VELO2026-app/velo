// =============================================================================
// VELO Frontend -- a practice's master moves it from meet to Zoom (FE-505)
// =============================================================================
//
// One question, one request and its refusals for every place that offers the
// move: the call, the practice screen, the master's cards. Each of them draws
// components/shared/MoveToZoomDialog.vue over this and decides in `onMoved`
// where the master goes next.
//
// There is no way back and everybody booked is told at once, so the move is
// always confirmed. Asking again is safe: a practice already on Zoom answers
// the same and nothing new is made (BE-407).
// =============================================================================

import { onScopeDispose, ref, type Ref } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { ApiResponseError, isGoneError } from '@/api/client'
import { moveToZoom } from '@/api/practices'
import type { EntryResolveResponse } from '@/api/types'
import { myPracticesChanged } from '@/composables/queries/master'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { useMeetOutageStore } from '@/stores/meetOutage'

/** Why the question is on screen: the call is gone, or the master chose to move. */
export type MoveReason = 'lost' | 'choice'

/** The move as MoveToZoomDialog.vue and its screen see it. */
export interface MoveToZoom {
  /** Null while nothing is asked. */
  reason: Readonly<Ref<MoveReason | null>>
  moving: Readonly<Ref<boolean>>
  /** Why the last attempt did not work; another one may. */
  problem: Readonly<Ref<string | null>>
  ask: (practiceId: string, reason: MoveReason) => void
  /**
   * There is nothing to ask any more. A request already sent is not taken back:
   * if it works the practice is on Zoom, if it fails nobody is told.
   */
  cancel: () => void
  confirm: () => Promise<void>
}

/** Refusals another attempt cannot change. */
const FINAL = new Set(['practice_over', 'practice_cancelled', 'zoom_unavailable'])

/**
 * The question and the request of moving a practice to Zoom.
 *
 * @param onMoved - The practice is on Zoom; `entry` is the master's own way in.
 *  Not called once the screen that asked is gone.
 * @param onRefused - It cannot be moved any more: what the screen shows is old.
 */
export function useMoveToZoom(
  onMoved: (entry: EntryResolveResponse, practiceId: string) => void,
  onRefused?: () => void,
): MoveToZoom {
  const toast = useToast()
  const queryCache = useQueryCache()
  const outage = useMeetOutageStore()

  const reason = ref<MoveReason | null>(null)
  const moving = ref(false)
  const problem = ref<string | null>(null)
  let practiceId = ''
  let gone = false
  /** Cancelled while the request was on its way. */
  let withdrawn = false

  onScopeDispose(() => {
    gone = true
  })

  function ask(id: string, why: MoveReason): void {
    if (moving.value) return
    practiceId = id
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
      toast.error(t('user.screens.meetCall.move.refused'))
      void myPracticesChanged(queryCache)
      onRefused?.()
      return
    }
    if (code === 'zoom_busy') problem.value = t('user.screens.meetCall.move.zoomBusy')
    else if (code === 'move_in_progress') {
      problem.value = t('user.screens.meetCall.move.inProgress')
    } else problem.value = t('user.screens.meetCall.move.failed')
  }

  async function confirm(): Promise<void> {
    if (moving.value || reason.value === null) return
    const id = practiceId
    moving.value = true
    withdrawn = false
    problem.value = null
    try {
      const entry = await moveToZoom(id)
      outage.forget(id)
      void myPracticesChanged(queryCache)
      if (gone) return
      reason.value = null
      onMoved(entry, id)
    } catch (e) {
      if (!gone) onFailed(e)
    } finally {
      moving.value = false
    }
  }

  return { reason, moving, problem, ask, cancel, confirm }
}
