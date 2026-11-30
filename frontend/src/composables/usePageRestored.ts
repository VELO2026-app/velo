// =============================================================================
// VELO Frontend -- A page brought back from the browser's cache (FE-281)
// =============================================================================
//
// A screen that LEAVES the page -- a button that sends the browser to
// Telegram's page and waits for the page to go -- is restored by the
// browser's back/forward cache with its state as it was left, the button
// still waiting, when the person presses Back. The cache fires `pageshow`
// with `persisted` set; nothing else tells the screen it is on screen again.
// =============================================================================

import { onBeforeUnmount, onMounted } from 'vue'
import { offWindowEvent, onWindowEvent } from '@/platform/dom'

/**
 * Run `handler` each time the browser restores this page from its
 * back/forward cache (`pageshow` with `persisted`), not on the first load.
 * Registered on mount, removed on unmount.
 *
 * @param handler - What to undo: the "leaving" state the screen set before
 *   the page went away.
 */
export function usePageRestored(handler: () => void): void {
  function onPageShow(event: PageTransitionEvent): void {
    if (event.persisted) handler()
  }
  onMounted(() => onWindowEvent('pageshow', onPageShow))
  onBeforeUnmount(() => offWindowEvent('pageshow', onPageShow))
}
