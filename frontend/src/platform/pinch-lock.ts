// =============================================================================
// VELO Frontend -- Pinch / double-tap scale lock (FE-343)
// =============================================================================
//
// Owner decision 04.12.2026: the interface does not scale by gesture (pinch,
// double tap) in the Mini App. Why: on an iPhone the page once sat at about
// 1.14x (FE-339) -- the composer pill clipped, the keyboard over the field --
// and the cause was not found, so the whole class is closed. The decision is
// recorded in docs/agents/e2e.md (the section on the pinch lock), next to the axe exception it
// needs.
//
// THREE LAYERS, because no one of them holds on every host:
//
//   1. index.html: `maximum-scale=1.0, user-scalable=no`. Chromium and Android
//      WebViews honour it. iOS has ignored `user-scalable=no` since iOS 10
//      (a deliberate accessibility choice of WebKit), so it is not enough.
//   2. styles/global.css: `touch-action: manipulation` on every element, the
//      scroll containers included (the document itself does not scroll) -- pan
//      and pinch stay with the browser, the double-tap scaling goes. Declarative,
//      so a fast second tap on a button still produces its `click` (a JS
//      `touchend` preventDefault would swallow that click).
//   3. THIS FILE, the WebKit pinch the meta does not stop:
//        - `gesturestart` / `gesturechange` / `gestureend` (WebKit-only events,
//          not in lib.dom) with preventDefault: the iOS pinch starts here;
//        - `touchmove` with two or more touches with preventDefault (a
//          non-passive listener -- the only way a touchmove can be cancelled).
//
// WHAT IT LEAVES ALONE: a single-finger touchmove is never touched, so scroll,
// sheet swipes, text selection, long press and the field caret work as
// before. A multi-touch move is cancelled only while it is cancelable: once a
// scroll has started the browser marks the event non-cancelable, and calling
// preventDefault on it only logs an intervention warning.
//
// DESKTOP: the lock is installed only where the device has a touch screen. A
// desktop Safari fires `gesture*` events for a trackpad pinch; the web console
// (FE-262) is a desktop screen where that pinch is the user's own magnifier.
// =============================================================================

import { host } from './host'

/** The WebKit gesture events (iOS and macOS Safari); not in lib.dom's maps. */
export const GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const

/** Cancel the event when the browser still lets us. */
function cancel(event: Event): void {
  if (event.cancelable) event.preventDefault()
}

/** Cancel a touchmove that carries more than one finger (a pinch or a two-finger drag). */
function cancelMultiTouchMove(event: Event): void {
  const touches = (event as Partial<TouchEvent>).touches
  if (touches && touches.length > 1) cancel(event)
}

/**
 * Put the pinch lock on `target` (the document): cancel the WebKit gesture
 * events and every multi-touch `touchmove`.
 *
 * @returns The function that takes the lock off again.
 */
export function installPinchLock(target: EventTarget): () => void {
  for (const type of GESTURE_EVENTS) target.addEventListener(type, cancel, { passive: false })
  target.addEventListener('touchmove', cancelMultiTouchMove, { passive: false })
  return () => {
    for (const type of GESTURE_EVENTS) target.removeEventListener(type, cancel)
    target.removeEventListener('touchmove', cancelMultiTouchMove)
  }
}

/**
 * True when the device has a touch screen: it reports touch points (iPhone,
 * iPad, Android) or its window has touch events (`ontouchstart`; the signal an
 * emulated iPhone gives, and a touch laptop). A Mac or a PC without a touch
 * screen has neither.
 */
export function hasTouchScreen(nav: Pick<Navigator, 'maxTouchPoints'>, win: object): boolean {
  return nav.maxTouchPoints > 0 || 'ontouchstart' in win
}

/**
 * Wire the lock to the real document on a touch device (called from main.ts).
 *
 * @returns The function that takes the lock off; a no-op where none was put on.
 */
export function installHostPinchLock(): () => void {
  if (!hasTouchScreen(host.navigator, host)) return () => undefined
  return installPinchLock(host.document)
}
