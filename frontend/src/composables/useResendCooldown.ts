// =============================================================================
// VELO Frontend -- the wait before a code can be sent again (FE-289)
// =============================================================================
//
// The email sign-up and the password reset send a code by letter, and the
// backend lets an address start four of them an hour (email_login.py,
// START_LIMIT_PER_ADDRESS). Its refusal, 429, names no wait the browser can
// read (CORS hides Retry-After: BE-279), so a person who sends the code again
// at once learns of the limit only when it is spent, and then waits up to an
// hour. The button that asks for a new code counts a short wait down instead:
// a letter is rarely slower than that, and four sends do not go in a minute.
//
// The count is read from the clock, not from the ticks: a tab in the
// background throttles its timers, and the number on return must still be
// right.
// =============================================================================

import { computed, onScopeDispose, readonly, ref, type ComputedRef, type Ref } from 'vue'

/** Seconds before a code can be asked for again. */
export const RESEND_AFTER_SECONDS = 60

/** What useResendCooldown gives: the seconds left and the way to restart the wait. */
export interface ResendCooldown {
  /** Whole seconds until the code can be sent again; 0 when it can be. */
  left: Readonly<Ref<number>>
  /** Whether the wait is on. */
  active: ComputedRef<boolean>
  /** Begin the wait (again): after a code was sent, or a send was refused for the limit. */
  start: () => void
}

/**
 * The wait before the next code, counted down in whole seconds.
 *
 * @remarks Call it in a component's setup (or another effect scope): the timer
 * is cleared when the scope ends.
 *
 * @param seconds - Length of the wait.
 */
export function useResendCooldown(seconds: number = RESEND_AFTER_SECONDS): ResendCooldown {
  const left = ref(0)
  let timer: ReturnType<typeof setInterval> | null = null
  let until = 0

  function stop(): void {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  function tick(): void {
    left.value = Math.max(0, Math.ceil((until - Date.now()) / 1000))
    if (left.value === 0) stop()
  }

  function start(): void {
    stop()
    until = Date.now() + seconds * 1000
    tick()
    timer = setInterval(tick, 1000)
  }

  onScopeDispose(stop)

  return { left: readonly(left), active: computed(() => left.value > 0), start }
}
