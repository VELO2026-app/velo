// =============================================================================
// VELO Frontend -- practices whose call did not open (FE-505)
// =============================================================================
//
// No answer of the server says "the meeting does not open now": it is learnt
// only by trying to enter. The call screen remembers the practice here, and
// the master's cards and the practice screen offer to move it to Zoom beside
// the way in. Remembered for this page only: after a reload one press of the
// way in tells the same again.
// =============================================================================

import { defineStore } from 'pinia'
import { ref } from 'vue'

/** Practices this person tried to enter on meet and could not. */
export const useMeetOutageStore = defineStore('meetOutage', () => {
  const down = ref<string[]>([])

  function isDown(practiceId: string): boolean {
    return down.value.includes(practiceId)
  }

  /** The call did not open, or broke for good. */
  function remember(practiceId: string): void {
    if (!isDown(practiceId)) down.value.push(practiceId)
  }

  /** The call opened after all, or the practice went to Zoom. */
  function forget(practiceId: string): void {
    down.value = down.value.filter((id) => id !== practiceId)
  }

  function $reset(): void {
    down.value = []
  }

  return { down, isDown, remember, forget, $reset }
})
