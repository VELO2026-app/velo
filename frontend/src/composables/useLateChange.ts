// =============================================================================
// VELO Frontend -- a late cancellation or move of a booked practice (FE-385)
// =============================================================================
//
// Where the instance asks for it (late_master_change_requires_reason, BE-319),
// a booked practice closer to its start than cancellation_deadline_hours is
// cancelled or moved by its master, or by the curator of its school, only with
// "agreed with the client" and a reason. Nothing is forbidden.
//
// The screens warn by the settings and by the participants they know of; the
// server decides. It counts more than the screen can see -- a booking made a
// moment ago, a pending one, the later dates of a series -- so its refusal
// (409 late_change_needs_reason) opens the same question as the forecast.
// =============================================================================

import { computed, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import { ApiResponseError } from '@/api/client'
import type { LateChangeConfirmation } from '@/api/types'
import { useAppSettings } from '@/composables/queries/appSettings'

/** The server's bound on the reason (practices/late_changes.py REASON_MAX_LENGTH). */
export const LATE_REASON_MAX_LENGTH = 500

const HOUR_MS = 3_600_000

/** The question as the dialogs and their screens see it. */
export interface LateChange {
  /** The deadline in hours while the word is asked for, else null. */
  hours: Readonly<Ref<number | null>>
  agreed: Readonly<Ref<boolean>>
  reason: Readonly<Ref<string>>
  /** Nothing is asked, or everything is answered. */
  ready: ComputedRef<boolean>
  /** What the request carries; undefined when nothing is asked or answered. */
  confirmation: ComputedRef<LateChangeConfirmation | undefined>
  setAgreed: (value: boolean) => void
  setReason: (value: string) => void
  /**
   * Start anew for one action.
   *
   * @param participants - how many the screen knows to be booked
   * @param starts - the instants the lateness is told by: the start, and for a
   *  move the new one too
   * @returns whether the word is asked for
   */
  ask: (participants: number, starts: readonly string[]) => boolean
  /**
   * Whether the server refused for want of the word; it is asked for from now on.
   *
   * @remarks False once the screen is left: nobody is there to be asked, and
   * the caller tells of the refusal as of any other failure.
   */
  demanded: (e: unknown) => boolean
}

/** The master's word for one late action: one per dialog. */
export function useLateChange(): LateChange {
  const settings = useAppSettings()
  const hours = ref<number | null>(null)
  const agreed = ref(false)
  const reason = ref('')
  let left = false
  onScopeDispose(() => {
    left = true
  }, true)

  const confirmation = computed<LateChangeConfirmation | undefined>(() => {
    const words = reason.value.trim()
    if (hours.value === null || !agreed.value || !words) return undefined
    return { agreed_with_client: true, reason: words }
  })

  function ask(participants: number, starts: readonly string[]): boolean {
    const deadline = settings.value.cancellation_deadline_hours
    const lateFrom = Date.now() + deadline * HOUR_MS
    const late =
      settings.value.late_master_change_requires_reason &&
      participants > 0 &&
      starts.some((start) => Date.parse(start) <= lateFrom)
    hours.value = late ? deadline : null
    agreed.value = false
    reason.value = ''
    return late
  }

  function demanded(e: unknown): boolean {
    if (left) return false
    if (!(e instanceof ApiResponseError) || e.code !== 'late_change_needs_reason') return false
    const deadline = e.extra.deadline_hours
    hours.value =
      typeof deadline === 'number' ? deadline : settings.value.cancellation_deadline_hours
    return true
  }

  return {
    hours,
    agreed,
    reason,
    ready: computed(() => hours.value === null || confirmation.value !== undefined),
    confirmation,
    setAgreed: (value) => {
      agreed.value = value
    },
    setReason: (value) => {
      reason.value = value
    },
    ask,
    demanded,
  }
}
