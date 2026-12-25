// =============================================================================
// VELO Frontend -- asking before an action that ends in leaving (FE-535)
// =============================================================================
//
// A route's leave guard runs only once the navigation starts. An action that
// changes something first (a role switch) asks the screen here before it does.
// =============================================================================

import { onUnmounted } from 'vue'

/** True when the screen holds the action back: it asks, and runs `proceed` on a yes. */
type LeaveGate = (proceed: () => void) => boolean

let current: LeaveGate | null = null

/**
 * Register the screen's gate for as long as it lives. Call it in a component's setup.
 *
 * @param gate - Asks about what leaving would drop; see `LeaveGate`.
 */
export function useLeaveGate(gate: LeaveGate): void {
  current = gate
  onUnmounted(() => {
    if (current === gate) current = null
  })
}

/**
 * Whether the screen on show holds an action back before it starts.
 *
 * @param proceed - Runs the action again once the person agrees to leave.
 * @returns True when the screen asks first: the caller stops here.
 */
export function heldByLeaveGate(proceed: () => void): boolean {
  return current?.(proceed) ?? false
}
