// =============================================================================
// VELO Frontend -- test helpers for the device the app runs on
// =============================================================================
//
// happy-dom's window is a computer: a mouse, and large enough (utils/masterWeb,
// FE-411). A test of what a phone sees has to say that it is one.
// =============================================================================

import { vi } from 'vitest'

/**
 * Make this window a phone's: no media query matches. Undone by
 * `vi.unstubAllGlobals()`, which the caller's afterEach owes.
 */
export function phoneWindow(): void {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}
