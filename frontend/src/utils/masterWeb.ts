// =============================================================================
// VELO Frontend -- the master's computer workplace (FE-411)
// =============================================================================
//
// The master zone is a computer workplace: a menu on the left instead of the
// tab bar, the same screens in a wider column. It opens where the web console
// does (utils/console/access.ts): a browser, not Telegram, in a window large
// enough. Every build has it (FE-425); VITE_MASTER_WEB=false builds without
// (the __MASTER_WEB__ literal). docs/tz-master-web.md is the decision.
//
// What the rest of the app needs to know about it lives here: App.vue widens
// the frame, views/auth/webStub.ts lets a guest at a computer sign in,
// composables/useViewportGeometry.ts stops taking a resize for a keyboard.
// Who gets the app there at all is composables/useMastersOnlyStub.ts.
// =============================================================================

import { ref } from 'vue'
import { platform } from '@/platform'
import { host } from '@/platform/host'
import { CONSOLE_WIDE_QUERY } from '@/utils/console/access'

const MOUSE_QUERY = '(hover: hover) and (pointer: fine)'

/** True while the workplace is on screen (MasterWorkplace sets it). */
export const masterWebFrame = /* @__PURE__ */ ref(false)

/**
 * Whether the app frame must span the window for the workplace.
 *
 * @returns always false in a build with VITE_MASTER_WEB=false
 */
export function masterWebWide(): boolean {
  return __MASTER_WEB__ && masterWebFrame.value
}

/**
 * Whether this window is large enough to be a computer or a tablet. Read once
 * by its callers, not kept live.
 *
 * @returns false without matchMedia
 */
export function isComputerWindow(): boolean {
  return matches(CONSOLE_WIDE_QUERY)
}

/**
 * Whether this is a browser driven by a mouse: a computer whatever the size of
 * its window, with no on-screen keyboard that takes height from the page.
 *
 * @returns always false in a build with VITE_MASTER_WEB=false, and in Telegram
 */
export function isMouseBrowser(): boolean {
  return __MASTER_WEB__ && platform.name !== 'telegram' && matches(MOUSE_QUERY)
}

/**
 * Whether this is a computer: a browser, not Telegram, with a mouse or a window
 * large enough. Narrowing the window of a mouse computer does not change it.
 *
 * @returns always false in Telegram
 */
export function isComputer(): boolean {
  return platform.name !== 'telegram' && (matches(MOUSE_QUERY) || matches(CONSOLE_WIDE_QUERY))
}

/**
 * Owner 11.12: at a computer there is no user zone and no user mode, only the
 * master's workplace and the admin console.
 *
 * @returns always false in a build with VITE_MASTER_WEB=false
 */
export function userZoneClosed(): boolean {
  return __MASTER_WEB__ && isComputer()
}

function matches(query: string): boolean {
  return typeof host.matchMedia === 'function' && host.matchMedia(query).matches
}
