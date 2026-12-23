// =============================================================================
// VELO Frontend -- useCountdown (FE-517)
// =============================================================================
//
// A countdown held on this device: start, pause, resume, stop. The time left is
// always read from the wall clock, so a tab the browser slowed down may be late
// with the end, never wrong about the time.
// =============================================================================

import { onScopeDispose, readonly, ref, type DeepReadonly, type Ref } from 'vue'
import { isDocumentHidden, offDocumentEvent, onDocumentEvent } from '@/platform/dom'

/** Where the countdown is; `done` stays until `stop`. */
export type CountdownState = 'idle' | 'running' | 'paused' | 'done'

/** The countdown's state and its controls. */
export interface Countdown {
  state: DeepReadonly<Ref<CountdownState>>
  /** What is left, ms: moves once a second while running. */
  leftMs: DeepReadonly<Ref<number>>
  start(ms: number): void
  pause(): void
  resume(): void
  /** Back to idle from anywhere. */
  stop(): void
}

/**
 * A countdown that belongs to the calling scope.
 *
 * @param onDone - called once, when a running countdown reaches zero.
 */
export function useCountdown(onDone: () => void): Countdown {
  const state = ref<CountdownState>('idle')
  const leftMs = ref(0)
  let endsAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  function clear(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function tick(): void {
    clear()
    leftMs.value = Math.max(0, endsAt - Date.now())
    if (leftMs.value === 0) {
      state.value = 'done'
      onDone()
      return
    }
    // Wake when the whole second on screen changes.
    timer = setTimeout(tick, leftMs.value % 1000 || 1000)
  }

  function run(ms: number): void {
    endsAt = Date.now() + ms
    state.value = 'running'
    tick()
  }

  function pause(): void {
    if (state.value !== 'running') return
    // The end may have passed while the timer was asleep.
    if (Date.now() >= endsAt) {
      tick()
      return
    }
    clear()
    leftMs.value = endsAt - Date.now()
    state.value = 'paused'
  }

  function resume(): void {
    if (state.value === 'paused') run(leftMs.value)
  }

  function stop(): void {
    clear()
    leftMs.value = 0
    state.value = 'idle'
  }

  function onVisibility(): void {
    if (state.value === 'running' && !isDocumentHidden()) tick()
  }
  onDocumentEvent('visibilitychange', onVisibility)
  onScopeDispose(() => {
    offDocumentEvent('visibilitychange', onVisibility)
    clear()
  })

  return {
    state: readonly(state),
    leftMs: readonly(leftMs),
    start: run,
    pause,
    resume,
    stop,
  }
}
