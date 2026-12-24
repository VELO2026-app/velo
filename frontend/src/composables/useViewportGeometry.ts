import { host } from '@/platform/host'
import {
  activeHTMLElement,
  addRootClass,
  elementFromPoint,
  isTextEntryElement,
  removeRootClass,
  setRootStyleProperty,
  toggleRootClass,
} from '@/platform/dom'
import { onMounted, onBeforeUnmount, ref, readonly, watch } from 'vue'
import { platform } from '@/platform'
import { isMouseBrowser } from '@/utils/masterWeb'
import { getTmaViewport } from '@/platform/tma-viewport'
import { onRouteChange } from '@/router/routeEvents'
import { KEYBOARD_VIEWPORT_THRESHOLD } from '@/utils/constants'
import { resetKeyboardViewportState } from '@/utils/keyboardViewportState'

/**
 * VELO Frontend -- the ONE canonical live-viewport/keyboard reader (PROMPT
 * №657, rebuild).
 *
 * BEFORE this file, four independent places each read the viewport on their
 * own: useBackgroundStabilizer's setShift() (--velo-vvh / is-keyboard-open),
 * utils/keyboardDetection.ts (the native/browser delta pair), useKeyboardOpen
 * (the tab bar, its own visualViewport listener), and DiaryComposer's own
 * autogrow() (a bare `window.visualViewport?.height` read for its grow cap).
 * NONE of the four ever read `visualViewport.offsetTop` -- confirmed by a
 * repo-wide grep before this file existed, zero hits outside the debug
 * panel's own (read-only) display. Chromium's own visual-viewport explainer
 * says positioning an element relative to the keyboard "should be translated
 * into visual-viewport space... by subtracting visualViewport.offsetTop" --
 * this file is the one place that now does that, and the one place every
 * consumer reads from instead of touching window.visualViewport / the tma.js
 * viewport SDK itself.
 *
 * Does NOT touch freezeAppHeight() / scheduleInitialFreeze() -- that one-shot
 * mount+orientationchange capture stays in useBackgroundStabilizer.ts,
 * untouched, per the standing guardrail (wiring it to a live viewport signal
 * defeats the whole point of freezing). This file owns everything ELSE that
 * useBackgroundStabilizer used to also do: the ongoing visualViewport
 * listener, is-keyboard-open / --velo-vvh publishing, and the K3f
 * route-change suppression window -- all moved here verbatim, not
 * reinvented.
 *
 * CSS contract kept IDENTICAL to before (`--velo-vvh`, `html.is-keyboard-open`)
 * so every existing consumer outside the diary (`.velo-kbd-scroll`, modal
 * sheets) needs zero changes. `--velo-vv-offset` (px, visualViewport.offsetTop)
 * is read by the debug panel only as of PROMPT №663 -- the diary's own
 * composer/header rules that used to consume it were removed (ruling 4's
 * normal-flow rebuild made them unnecessary; see DiaryFeedView.vue).
 *
 * [VV-PAN 2026-09-07] `--velo-vv-offset` is a LAYOUT input again: global.css
 * translates #app, #app-bg and the teleported modal/sheet/toast layers by it
 * while the keyboard is open -- compensating the iOS visual-viewport pan that
 * scrollTo(0,0) no longer undoes on current WKWebView (WebKit 311821: the pan
 * leaves scrollY === 0, so keepRootUnpanned is a no-op exactly where it was
 * needed). A double-rAF re-read heals WebKit 237851's "offsetTop arrives as 0
 * first". Every VV-PAN addition is marked -- the unit reverts by deleting the
 * marked blocks here plus the [VV-PAN] block in global.css; nothing else reads
 * --velo-vv-offset.
 *
 * [FE-339] is NOT part of that revert. The keyboard decision, the rest baseline,
 * the pan bound and the "height is rising" close check all read heights in
 * SCREEN px (`vv.height * scale`, `scaleOf`), so a pinch or an iOS auto-scaling is
 * not mistaken for a keyboard and a keyboard on a scaled page is still seen.
 * Reverting VV-PAN must leave `scaleOf` and every screen-px line in place; they
 * stay correct at scale 1 and without any pan compensation.
 *
 * PROMPT №663: `keyboardOpen`'s decision input changed from
 * `nativeKeyboardDelta()` (Telegram's stableHeight vs height) to
 * `restBaselineDelta()`, a self-captured rest-height baseline -- a DEVICE
 * measurement showed both the native AND browser deltas collapse to ~0 on
 * (at least) one real Android/Telegram combination, so `is-keyboard-open`
 * had never matched there at all. This is APP-WIDE, not diary-only: every
 * `.velo-kbd-scroll` consumer (global.css) and the tab bar (`useKeyboardOpen`)
 * read the SAME `keyboardOpen` ref and were equally silently inert on that
 * device class. See restBaselineDelta's own docstring for the full mechanism.
 */

// K3f suppression window (ms): a soft keyboard animates shut over ~250ms; hold
// at-rest geometry a touch longer so no closing-keyboard frame re-caps the
// freshly navigated screen. Unchanged value, moved verbatim from
// useBackgroundStabilizer.ts.
const NAV_SUPPRESS_MS = 350

// [FE-44] CLOSE-SETTLE window (ms): how long the close-time hold lasts --
// the root freeze (html.is-keyboard-closing -> body position:fixed,
// global.css), the publish suppression and the final truth re-check all key
// off this ONE timer. Must outlast BOTH the fold animation (~250-300ms) AND
// iOS's late focus-scroll restore, which can land well after the keyboard is
// visually gone (the "old above-keyboard view flashes back" report).
const KEYBOARD_CLOSE_SETTLE_MS = 700

// [FE-346] How long the keyboard colour stays on the host's surface after the keyboard is
// reported shut: `keyboardOpen` drops at the START of the fold, with the keyboard still on
// screen. Longer than the close hold, so the hold's own re-check (a keyboard that only
// changed its height) cancels the restore before it runs.
const SURFACE_RESTORE_MS = KEYBOARD_CLOSE_SETTLE_MS + 100

// PROMPT №663: settle window (ms) before trusting a post-rotation reading as
// the new rest baseline -- same VALUE and REASON as
// useBackgroundStabilizer's own ORIENTATION_SETTLE_MS (rotation dimensions
// aren't always final the instant `orientationchange` fires), duplicated
// here deliberately rather than imported, so this file's rest-height capture
// stays fully independent of that other mechanism (see restBaselineDelta's
// own docstring for why that independence matters).
const ORIENTATION_SETTLE_MS = 300

/**
 * Telegram's own (stableHeight - height). Pure, exported for unit tests --
 * unchanged from the retired utils/keyboardDetection.ts. KEPT as a diagnostic
 * cross-check (the debug panel still reads it) but NO LONGER the decision
 * input -- see restBaselineDelta below for why, and the PROMPT №663 comment
 * on `publish()`.
 *
 * @returns Null when there's no native signal to use (standalone/browser, or
 *   the `@tma.js/sdk-vue` viewport never mounted).
 */
export function nativeKeyboardDelta(): number | null {
  const viewport = getTmaViewport()
  if (!viewport?.isMounted()) return null
  return viewport.stableHeight() - viewport.height()
}

/**
 * Delta (px) between a first-observed "rest" visual-viewport height and the
 * current one, or null while no baseline is established yet.
 *
 * @returns Null while no baseline is established yet (`restHeight <= 0` --
 *   the very first reading seeds it and cannot judge itself against it).
 *
 * PROMPT №663, added after a DEVICE measurement (five screenshots, the
 * owner's Android, prod `2d4fb6ce`): with the keyboard visibly open,
 * `viewport.stableHeight()` reported the SAME shrunken value as
 * `viewport.height()` (523.7 == 523.7), so `nativeKeyboardDelta()` returned
 * ~0 -- Telegram itself considers the shrunken height "stable" on this
 * device. `window.innerHeight` moved in lockstep with `visualViewport.height`
 * too (523 vs 523.7), so the browser fallback (`layoutHeight - visualHeight`)
 * failed identically -- the WebView's own rendering surface shrinks before
 * the CSS engine ever sees it, so neither existing signal has a FIXED point
 * to measure from. `is-keyboard-open` had therefore never matched on this
 * device; every consumer of `keyboardOpen` was silently inert.
 *
 * This baseline is captured HERE, independently -- deliberately NOT reusing
 * useBackgroundStabilizer's `--velo-frozen-vh`, which is a DIFFERENT
 * mechanism with its own unresolved mount-timing race (B29). Reaching into
 * it would inherit that race; this capture is self-contained and self-heals
 * from an early undersized reading the same way `updateRestHeight` does
 * below (a later, taller reading raises the baseline, never the reverse).
 */
export function restBaselineDelta(restHeight: number, currentHeight: number): number | null {
  if (restHeight <= 0) return null
  return restHeight - currentHeight
}

/**
 * True if the on-screen keyboard should be treated as open. Pure, exported
 * for unit tests -- the threshold test (`delta > threshold`) is the retired
 * utils/keyboardDetection.ts one; the browser fallback delta is measured in
 * screen px since FE-339 (below).
 *
 * FE-339: `visualHeight` is the visual viewport's own height, in css px OF THE
 * SCALED PAGE, so a scaled viewport shrinks it by the scale factor exactly as
 * the keyboard shrinks it by its own height. The two are told apart in screen
 * px: `visualHeight * scale` is what the screen really shows, and only the
 * keyboard takes it below the layout height. The detector used to answer
 * "no keyboard" for any scale off 1 instead (the [VV-PAN] guard), so on a
 * scaled page (iOS auto-scaling on focus, a pinch, a double tap) the keyboard
 * was never seen: `html.is-keyboard-open` stayed off, the app column kept
 * its full height, and the composer sat under the keyboard.
 *
 * @param scale - Optional, default 1: the visual viewport's pinch scale.
 */
export function isKeyboardOpenFrom(
  nativeDelta: number | null,
  layoutHeight: number,
  visualHeight: number,
  threshold: number,
  scale = 1,
): boolean {
  const delta = nativeDelta ?? layoutHeight - visualHeight * scale
  return delta > threshold
}

const _visibleHeight = ref(0)
/** FE-339: the last published visible height in SCREEN px (`vv.height * scale`);
 *  what the "height is rising" close check compares against. */
let _visibleScreenHeight = 0
const _offsetTop = ref(0)
const _keyboardOpen = ref(false)
const _signal = ref<'baseline' | 'native' | 'browser'>('browser')
const _restHeight = ref(0)

/** Live visual-viewport height (px). Same meaning as the old --velo-vvh. */
export const visibleHeight = readonly(_visibleHeight)
/** Live visual-viewport pan from the layout viewport's top (px). NEW. */
export const viewportOffsetTop = readonly(_offsetTop)
/** True while the on-screen keyboard is open. */
export const keyboardOpen = readonly(_keyboardOpen)
/** Which signal decided the current `keyboardOpen` value -- for diagnostics. */
export const keyboardSignal = readonly(_signal)
/** The self-captured "rest" baseline restBaselineDelta measures against -- for diagnostics (PROMPT №663). */
export const keyboardRestHeight = readonly(_restHeight)

/** [FE-465] How many owners hold the keyboard layout off (holdKeyboardLayout). */
const _layoutHolds = ref(0)

/**
 * [FE-465] Stop laying the app out for the keyboard until the returned release is called.
 *
 * For a dialog whose fields live in a cross-origin iframe (the payment window). The app cannot
 * see a move from one such field to the next, and their keyboards differ in height, so a shorter
 * one reads as a close: the dialog jumps up on the first field and back down on the second,
 * under the finger. While held there is no `is-keyboard-open`, no close hold and no root-pan
 * undo (that pan is the browser bringing the focused field into view). `keyboardOpen` keeps
 * following the keyboard.
 *
 * @returns The release. A second call does nothing.
 */
export function holdKeyboardLayout(): () => void {
  _layoutHolds.value += 1
  let held = true
  return () => {
    if (!held) return
    held = false
    _layoutHolds.value -= 1
  }
}

function isLayoutHeld(): boolean {
  return _layoutHolds.value > 0
}

/**
 * FE-339: the visual viewport's pinch scale. Unit-test mocks (and any engine
 * exposing a vv object without `scale`) read as 1, so the screen-px math never
 * turns into NaN.
 */
function scaleOf(vv: VisualViewport): number {
  return typeof vv.scale === 'number' ? vv.scale : 1
}

// FE-339: `vv.height * scale` of the same screen height differs by ~1e-13 between two
// scale levels (floating point), which is no rise. Far below any real height change.
const SCREEN_PX_EPSILON = 0.01

/** A taller reading raises the baseline (covers a slow-finishing native
 *  expand()); it never lowers it here -- a genuine rest-state change
 *  (rotation) is handled by resetting it to 0 on orientationchange, below. */
function updateRestHeight(h: number): void {
  if (h > _restHeight.value) _restHeight.value = h
}

function publish(vv: VisualViewport): void {
  _visibleHeight.value = vv.height
  _offsetTop.value = vv.offsetTop
  const scale = scaleOf(vv)

  // PROMPT №663: restBaselineDelta first -- computed against the baseline AS
  // OF BEFORE this call updates it, so the very first-ever reading (baseline
  // still 0) correctly falls through to the old native/browser pair instead
  // of judging itself against itself. nativeKeyboardDelta() stays as a
  // diagnostic cross-check (the debug panel still shows it) but is no longer
  // the decision input -- see restBaselineDelta's own docstring for why.
  //
  // FE-339: the baseline lives in SCREEN px (`vv.height * scale`), so a scaling
  // moves neither the baseline nor the delta; only the keyboard does. At
  // scale 1 every number below is the one it was before.
  const visibleScreen = vv.height * scale
  _visibleScreenHeight = visibleScreen
  const baselineDelta = restBaselineDelta(_restHeight.value, visibleScreen)
  updateRestHeight(visibleScreen)

  const nativeDelta = nativeKeyboardDelta()
  const decidingDelta = baselineDelta ?? nativeDelta
  _signal.value = baselineDelta !== null ? 'baseline' : nativeDelta !== null ? 'native' : 'browser'
  // FE-411: with a mouse there is no on-screen keyboard to detect: a lower
  // window is a resize, and the screens must not lay out for a keyboard.
  _keyboardOpen.value =
    !isMouseBrowser() &&
    isKeyboardOpenFrom(
      decidingDelta,
      host.innerHeight,
      vv.height,
      KEYBOARD_VIEWPORT_THRESHOLD,
      scale,
    )
  // [FE-465] Everything below lays the app out for the keyboard.
  if (isLayoutHeld()) return

  // [VV-PAN] Clamp the pan to the physically-possible range while the
  // keyboard is open: the visual viewport can slide at most by the height
  // the keyboard covers (rest - visible; FE-339: in css px of the scaled page,
  // `_restHeight / scale - vv.height`, see `panBound`). A STALE pan surviving from a
  // previous keyboard session (device-observed: the pan can outlive the
  // close) would otherwise translate #app down further than the view is
  // really offset -- and the page's white canvas would show as a band above
  // the compensated app (the narrow top stripe under the Telegram header,
  // device report 2026-09-07). Skipped when the bound collapses to 0 (the
  // very first reading already being keyboard-open -- no rest baseline to
  // reason with) and while closed (no consumer then).
  const rawOffset = vv.offsetTop
  // FE-339: the pan is in css px of the (possibly scaled) page, the baseline in screen px.
  const panBound = Math.max(0, _restHeight.value / scale - vv.height)
  const offset = _keyboardOpen.value && panBound > 0 ? Math.min(rawOffset, panBound) : rawOffset
  _offsetTop.value = offset

  setRootStyleProperty('--velo-vvh', `${vv.height}px`)
  setRootStyleProperty('--velo-vv-offset', `${offset}px`)
  // [VV-PAN] Published for the debug panel / diagnostics; the compensation
  // itself only consumes --velo-vv-offset.
  setRootStyleProperty('--velo-vv-scale', String(scale))
  toggleRootClass('is-keyboard-open', _keyboardOpen.value)
  // [FE-7] root pan is undone by the scroll/touchend listeners inside
  // useViewportGeometry() (the pan always fires a window scroll event);
  // publish() itself stays pure geometry.
  // [VV-PAN] ...except one bounded heal: WebKit 237851 can report the pan as
  // 0 on the open transition and update it a frame or two later.
  if (_keyboardOpen.value && vv.offsetTop === 0) schedulePanRecheck(vv)
}

// [VV-PAN] The WebKit 237851 shield: while the keyboard is open and the pan
// still reads 0, re-read after two rAFs and re-publish if the true pan has
// landed. Bounded by the value itself -- a non-zero offset stops the chain
// (the re-publish no longer schedules), and a genuine 0 pan costs one
// harmless extra pass per open.
let panRecheckRaf1 = 0
let panRecheckRaf2 = 0
function schedulePanRecheck(vv: VisualViewport): void {
  if (panRecheckRaf1 || panRecheckRaf2) return
  panRecheckRaf1 = host.requestAnimationFrame(() => {
    panRecheckRaf1 = 0
    panRecheckRaf2 = host.requestAnimationFrame(() => {
      panRecheckRaf2 = 0
      if (!_keyboardOpen.value || vv.offsetTop === 0) return
      publish(vv)
    })
  })
}

function resetState(): void {
  resetKeyboardViewportState()
  setRootStyleProperty('--velo-vv-offset', '')
  setRootStyleProperty('--velo-vv-scale', '')
  _keyboardOpen.value = false
  _offsetTop.value = 0
}

/**
 * [FE-346] The host's native surface follows the keyboard
 * (`platform.setKeyboardSurface`): the keyboard colour while it is up, the rest
 * colour once it has left the screen.
 */
function followKeyboardOnHostSurface(): void {
  let restoreTimer = 0
  watch(_keyboardOpen, (open) => {
    host.clearTimeout(restoreTimer)
    if (open) platform.setKeyboardSurface(true)
    else {
      restoreTimer = host.setTimeout(() => platform.setKeyboardSurface(false), SURFACE_RESTORE_MS)
    }
  })
  onBeforeUnmount(() => {
    host.clearTimeout(restoreTimer)
    platform.setKeyboardSurface(false)
  })
}

/**
 * Mount ONCE from App.vue (the always-mounted root) -- the single
 * visualViewport listener for live keyboard/viewport state. See the file
 * header for what this replaces.
 */
export function useViewportGeometry(): void {
  followKeyboardOnHostSurface()
  const vv = typeof host !== 'undefined' ? host.visualViewport : null
  let rafId = 0
  let stopAfterEach: (() => void) | null = null
  let suppressUntil = 0
  let orientationResetId = 0

  function setShift(): void {
    rafId = 0
    if (!vv) return
    // [FE-465] Held: read the keyboard and nothing else -- no cap, no close hold.
    if (isLayoutHeld()) {
      publish(vv)
      return
    }
    if (Date.now() < suppressUntil) {
      resetState()
      return
    }
    // [FE-44] A RISING height while the keyboard is open is the CLOSE (or
    // the native expand()) animating: intermediate resizes lag the visual
    // reveal, and every one of them used to re-assert the keyboard cap at a
    // stale smaller height -- the keyboard slid away faster than the events
    // arrived, exposing body-white, and only the FINAL resize restored the
    // full height (the owner's report: "a white background first, then a
    // stretch"). The iOS keyboard is an OVERLAY: an app already at
    // full height is simply progressively revealed -- nothing to track.
    // So: drop the cap on the FIRST rising frame and hold at-rest geometry
    // through the animation, exactly like the K3f navigation window above.
    // FE-339: "rising" is judged in SCREEN px. A pinch or an auto-scaling changes
    // `vv.height` in css px while the keyboard stays where it is, and that is no close.
    if (_keyboardOpen.value && vv.height * scaleOf(vv) > _visibleScreenHeight + SCREEN_PX_EPSILON) {
      beginCloseHold()
      return
    }
    publish(vv)
  }

  function schedule(): void {
    if (rafId) return
    rafId = host.requestAnimationFrame(setShift)
  }

  // PROMPT №663: a genuine rotation can make the true rest height SMALLER
  // than before (portrait -> landscape) -- updateRestHeight only ever raises
  // the baseline, so without this it would stay wrongly stuck at the old
  // orientation's height forever, and a landscape screen would misread as
  // "keyboard open" permanently. Mirrors useBackgroundStabilizer's own
  // orientationchange handling in shape only, not by importing it (see
  // restBaselineDelta's docstring).
  function onOrientationChange(): void {
    host.clearTimeout(orientationResetId)
    orientationResetId = host.setTimeout(() => {
      _restHeight.value = 0
      schedule()
    }, ORIENTATION_SETTLE_MS)
  }

  // [FE-44] Keyboard-close helpers. TWO tiers of close detection:
  //  - focus lands on ANOTHER editable (field-to-field move -- the keyboard
  //    stays): skip entirely.
  //  - focus left every editable (or the first RISING resize arrived, see
  //    setShift): the keyboard IS closing -> beginCloseHold(). A delayed-only
  //    heal left the app capped at the stale keyboard-open height for the
  //    whole close animation, painting body-white in the space the keyboard
  //    vacates (the FE-44 device report). Resetting early is safe in BOTH
  //    worlds: if close-resizes DO fire afterwards, the suppression window
  //    holds at-rest geometry while the keyboard itself still covers the area
  //    below -- nothing white is ever exposed; if they never fire, the app is
  //    already at rest when the keyboard finishes sliding.
  //    PLUS the root-pan undo: FE-7's own device HUD measured the focus pan
  //    SURVIVING the keyboard close (scrollY stayed 154 with no scroll event
  //    afterwards to trigger onRootScroll) -- the panned root displaces the
  //    whole app column and, on iOS, drags the position:fixed background
  //    layer along without repainting it: body-white bottom band that NO
  //    keyboard-state reset can cure. So the close path zeroes the pan too,
  //    rAF-deferred exactly like onTouchEnd (never synchronously inside the
  //    event pipeline).
  function unpanRootSoon(): void {
    host.requestAnimationFrame(() => keepRootUnpanned())
  }

  // [FE-44] The close-time end-jump (a visible blink): the app returns to FULL
  // height the moment the close starts, but the VISUAL viewport only grows
  // back over the ~250ms animation -- mid-flight the document is taller than
  // the visible area, a scroll range EXISTS, and iOS's own close-time
  // restore scrolls into it, then clamps back to 0 when the range collapses
  // at animation end: one visible jolt right after the keyboard leaves.
  // Pinning the root to 0 on EVERY frame of the close window (skipping
  // active touches -- FE-7's mid-gesture rule) leaves iOS nothing to clamp:
  // scrollY is already 0 when the range disappears.
  let closePinRaf = 0
  let closeSettleTimer = 0

  function pinRootDuringClose(): void {
    if (closePinRaf) host.cancelAnimationFrame(closePinRaf)
    const until = Date.now() + NAV_SUPPRESS_MS + 100 // past the animation
    const pin = (): void => {
      if (!touching) keepRootUnpanned()
      closePinRaf = Date.now() < until ? host.requestAnimationFrame(pin) : 0
    }
    closePinRaf = host.requestAnimationFrame(pin)
  }

  /** [FE-44] The ONE close path (focusout with no editable target, or the
   * first rising resize while open): drop the keyboard cap immediately,
   * suppress re-caps for the fold animation, freeze the root (body fixed --
   * see global.css) long enough to also swallow iOS's LATE focus-scroll
   * restore, and re-check truth after everything settles. */
  function beginCloseHold(): void {
    if (isLayoutHeld()) return
    suppressUntil = Date.now() + NAV_SUPPRESS_MS
    resetState()
    pinRootDuringClose()
    addRootClass('is-keyboard-closing')
    host.clearTimeout(closeSettleTimer)
    closeSettleTimer = host.setTimeout(() => {
      removeRootClass('is-keyboard-closing')
      unpanRootSoon()
      schedule()
    }, KEYBOARD_CLOSE_SETTLE_MS)
  }

  /** [FE-44] A genuine (re)open outranks any close hold: focus landing on
   * an editable cancels the suppression AND the root freeze so the cap
   * re-asserts from the very first falling resize, at full scroll physics. */
  function onFocusIn(e: FocusEvent): void {
    const t = e.target
    if (t instanceof HTMLElement && t.closest('input, textarea, select, [contenteditable]')) {
      suppressUntil = 0
      removeRootClass('is-keyboard-closing')
      host.clearTimeout(closeSettleTimer)
    }
  }

  function onFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget
    if (next instanceof HTMLElement && next.closest('input, textarea, select, [contenteditable]')) {
      return
    }
    // At rest (nothing keyboard-open to close) the hold is a no-op -- a
    // focused BUTTON blurring must not freeze the root for 700ms.
    if (!_keyboardOpen.value) return
    beginCloseHold()
  }

  // [FE-7] iOS keyboard PAN undo (device-measured 2026-08-24, iPhone/Telegram):
  // WebKit does not honour index.html's `interactive-widget=resizes-visual`
  // (Chromium-only), so on focus it BOTH shrinks the visual viewport AND pans
  // the ROOT document up to "reveal" the caret -- a pan that bypasses the
  // ROOT-LOCK's overflow:hidden (global.css rule 0 documents the same escape
  // on Android). The app column is already sized to the live visible height
  // (the composer sits exactly on the keyboard's top edge), so the pan is
  // pure damage: the whole screen rides up (device HUD: scrollY 154, diary
  // top -154, composer 175px above the keyboard) and the pan also STAYS after
  // the keyboard closes. ROOT-LOCK already guarantees the root can never
  // scroll legitimately -- any scrollY != 0 is this escape, so we zero it.
  //
  // NEVER during an active touch (device finding, same session): a
  // programmatic scrollTo(0,0) fired mid-gesture CANCELS the native inner
  // scroll outright (the feed refused to scroll at all). So the undo runs on
  // touchend (after the gesture released) and on viewport publishes that land
  // outside a gesture; during the gesture itself the pan may ride up and is
  // snapped back the instant the finger lifts. `overscroll-behavior` (CSS,
  // global.css + the diary feed) keeps the gesture from chaining to the root
  // in the first place, so normally there is nothing to snap.
  let touching = false

  function keepRootUnpanned(): void {
    if (isLayoutHeld()) return
    if (host.scrollY !== 0) {
      host.scrollTo(0, 0)
      // [VV-PAN] When the undo DOES work (pre-311821 iOS), the visual
      // viewport returns to 0 -- re-publish so --velo-vv-offset cannot keep
      // the pre-unpan value and over-translate #app (the top white band).
      schedule()
    }
  }

  // [FE-465] sync: the dialog's first frame must already be free of the keyboard cap.
  watch(
    () => isLayoutHeld(),
    (held) => {
      if (held) {
        // A field of the screen underneath may still hold the keyboard up: drop its cap and
        // its pan now, nothing will do it later.
        removeRootClass('is-keyboard-closing')
        resetKeyboardViewportState()
        setRootStyleProperty('--velo-vv-offset', '')
        if (host.scrollY !== 0) host.scrollTo(0, 0)
        return
      }
      // The dialog leaves with its fields, so a keyboard that is up is about to fold.
      if (_keyboardOpen.value) beginCloseHold()
      else keepRootUnpanned()
    },
    { flush: 'sync' },
  )

  function onRootScroll(): void {
    if (!touching) keepRootUnpanned()
  }

  function onTouchStart(): void {
    touching = true
  }

  function onTouchEnd(e: TouchEvent): void {
    touching = false
    // [FE-7] If this very tap is a FOCUS tap, do not scroll AT ALL this
    // frame: a programmatic scrollTo racing iOS's own tap-to-focus pipeline
    // CANCELS the keyboard activation outright. "Focus tap" includes the
    // composer PILL as a whole -- with unsent text the tap lands on the
    // preview SPAN while the textarea itself is still hidden, so matching
    // input/textarea alone misses it (the exact device bug: keyboard stopped
    // opening on the second tap once text existed).
    const t = e.changedTouches[0]
    const el = t ? elementFromPoint(t.clientX, t.clientY) : null
    if (el?.closest('input, textarea, select, [contenteditable], .composer__field')) return
    // Non-focus tap / scroll release: snap AFTER the gesture pipeline settles
    // (rAF), never synchronously inside the event.
    host.requestAnimationFrame(() => keepRootUnpanned())
  }

  onMounted(() => {
    if (!vv) return
    vv.addEventListener('resize', schedule)
    vv.addEventListener('scroll', schedule)
    host.addEventListener('orientationchange', onOrientationChange)
    // [FE-7] the pan itself fires a root scroll (NOT a visualViewport event on
    // iOS), so the undo needs its own listener to catch it the moment it starts.
    host.addEventListener('scroll', onRootScroll, { passive: true })
    // [FE-7] touch gating -- see keepRootUnpanned: no programmatic scroll
    // mid-gesture (it cancels the native inner scroll), snap back on release.
    host.addEventListener('touchstart', onTouchStart, { passive: true })
    host.addEventListener('touchend', onTouchEnd, { passive: true })
    // [FE-44] keyboard-close safety net -- see onFocusOut/onFocusIn.
    host.addEventListener('focusout', onFocusOut)
    host.addEventListener('focusin', onFocusIn)
    setShift()
    // K3f (moved verbatim from useBackgroundStabilizer.ts): clear stale
    // keyboard state the instant the route changes, dismiss the keyboard,
    // then suppress re-assertion while it animates shut so the next screen
    // never inherits keyboard-open geometry. Subscribes through
    // router/routeEvents.ts, not the router instance (see its header).
    // [FE-307] Only a field that holds the soft keyboard is blurred (the same
    // predicate as useKeyboardDismiss). A focused button or link keeps its
    // focus: a keyboard user who tabbed to one before the first navigation
    // ended would otherwise lose it, and the next Enter would go to <body>.
    stopAfterEach = onRouteChange(() => {
      const active = activeHTMLElement()
      if (isTextEntryElement(active)) active.blur()
      resetState()
      suppressUntil = Date.now() + NAV_SUPPRESS_MS
      host.setTimeout(schedule, NAV_SUPPRESS_MS)
    })
  })

  onBeforeUnmount(() => {
    if (rafId) {
      host.cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (closePinRaf) {
      host.cancelAnimationFrame(closePinRaf)
      closePinRaf = 0
    }
    // [VV-PAN] cancel any pending WebKit-237851 pan re-read.
    if (panRecheckRaf1) {
      host.cancelAnimationFrame(panRecheckRaf1)
      panRecheckRaf1 = 0
    }
    if (panRecheckRaf2) {
      host.cancelAnimationFrame(panRecheckRaf2)
      panRecheckRaf2 = 0
    }
    host.clearTimeout(closeSettleTimer)
    removeRootClass('is-keyboard-closing')
    host.clearTimeout(orientationResetId)
    vv?.removeEventListener('resize', schedule)
    vv?.removeEventListener('scroll', schedule)
    host.removeEventListener('orientationchange', onOrientationChange)
    host.removeEventListener('scroll', onRootScroll)
    host.removeEventListener('touchstart', onTouchStart)
    host.removeEventListener('touchend', onTouchEnd)
    host.removeEventListener('focusout', onFocusOut)
    host.removeEventListener('focusin', onFocusIn)
    stopAfterEach?.()
    stopAfterEach = null
    resetState()
  })
}
