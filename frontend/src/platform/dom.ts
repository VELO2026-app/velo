// =============================================================================
// VELO Frontend -- Document seam
// =============================================================================
//
// The access point to `document` for application code (the
// no-restricted-globals law: window/document only inside platform/**);
// saving a file has a seam of its own, download.ts.
// Covers the app's actual operations: document listeners,
// visibility, activeElement, root CSS variables and classes, point
// querySelector.
// =============================================================================

/** document.addEventListener with typing from the document event map. */
export function onDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  listener: (this: Document, ev: DocumentEventMap[K]) => unknown,
  options?: AddEventListenerOptions | boolean,
): void {
  document.addEventListener(type, listener as EventListener, options)
}

/** document.removeEventListener with typing from the document event map. */
export function offDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  listener: (this: Document, ev: DocumentEventMap[K]) => unknown,
  options?: EventListenerOptions | boolean,
): void {
  document.removeEventListener(type, listener as EventListener, options)
}

/**
 * window.addEventListener with typing from the window event map. The window
 * target is needed by gestures that must not break off when the pointer
 * leaves the component (drag outside a strip): document does not fit here —
 * a pointerup over an element outside the target document bubbles up
 * exactly to window.
 */
export function onWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  listener: (this: Window, ev: WindowEventMap[K]) => unknown,
  options?: AddEventListenerOptions | boolean,
): void {
  window.addEventListener(type, listener as EventListener, options)
}

/** window.removeEventListener, the counterpart of onWindowEvent. */
export function offWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  listener: (this: Window, ev: WindowEventMap[K]) => unknown,
  options?: EventListenerOptions | boolean,
): void {
  window.removeEventListener(type, listener as EventListener, options)
}

/** Whether there is a document at all -- false once a test environment has
 *  taken it away under a timer that outlived its test (FE-186). */
export function hasDocument(): boolean {
  return typeof document !== 'undefined'
}

/** document.hidden. */
export function isDocumentHidden(): boolean {
  return document.hidden
}

/** document.activeElement narrowed to HTMLElement (the app's typical case). */
export function activeHTMLElement(): HTMLElement | null {
  return document.activeElement as HTMLElement | null
}

/**
 * True when the element holds a soft-keyboard focus: an INPUT, a TEXTAREA or a
 * contenteditable host. A button, a link or a native select is NOT one: a
 * focus on those must survive every keyboard dismissal (a keyboard user who
 * tabbed to a button keeps it). The ONE predicate behind both dismissals
 * (the blank tap in useKeyboardDismiss, the route change in
 * useViewportGeometry): they cannot drift apart.
 */
export function isTextEntryElement(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

/** document.documentElement.style.setProperty. */
export function setRootStyleProperty(prop: string, value: string): void {
  document.documentElement.style.setProperty(prop, value)
}

/** document.documentElement.lang = value (the UI language, tz-i18n 0.3). */
export function setRootLang(lang: string): void {
  document.documentElement.lang = lang
}

/** document.documentElement.setAttribute (a `data-*` flag CSS can select on). */
export function setRootAttribute(name: string, value: string): void {
  document.documentElement.setAttribute(name, value)
}

/** document.documentElement.classList.add. */
export function addRootClass(cls: string): void {
  document.documentElement.classList.add(cls)
}

/** document.documentElement.classList.remove. */
export function removeRootClass(cls: string): void {
  document.documentElement.classList.remove(cls)
}

/** getComputedStyle(document.documentElement), for reading CSS variables. */
export function rootComputedStyle(): CSSStyleDeclaration {
  return getComputedStyle(document.documentElement)
}

/** The value of a CSS variable on documentElement (no fallback — the caller decides). */
export function rootStyleValue(prop: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(prop)
}

/** document.documentElement.classList.toggle. */
export function toggleRootClass(cls: string, force: boolean): void {
  document.documentElement.classList.toggle(cls, force)
}

/** document.querySelector with an element generic (the T | null contract). */
export function queryDocument<T extends Element = Element>(selector: string): T | null {
  return document.querySelector<T>(selector)
}

/** document.elementFromPoint. */
export function elementFromPoint(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y)
}

/** The part of a ViewTransition the app uses (lib.dom may lack the type on
 * the pinned TS version). */
export interface ViewTransitionHandle {
  readonly ready: Promise<void>
  readonly finished: Promise<void>
  readonly updateCallbackDone: Promise<void>
  skipTransition(): void
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => Promise<void>) => ViewTransitionHandle
}

/** True when the host can run View Transitions (see startViewTransition). */
export function supportsViewTransitions(): boolean {
  return typeof (document as ViewTransitionDocument).startViewTransition === 'function'
}

/**
 * document.startViewTransition.
 *
 * @returns Null where the host has no View Transitions (iOS `< 18`, older
 *  Android WebView) -- the caller then applies the update directly. The
 *  promises are pre-handled: a skipped transition rejects `ready`/`finished`,
 *  which is a normal outcome here, not an error.
 */
export function startViewTransition(update: () => Promise<void>): ViewTransitionHandle | null {
  const doc = document as ViewTransitionDocument
  if (typeof doc.startViewTransition !== 'function') return null
  const vt = doc.startViewTransition(update)
  vt.ready.catch(() => undefined)
  vt.finished.catch(() => undefined)
  vt.updateCallbackDone.catch(() => undefined)
  return vt
}

/**
 * True on WebKit (every iOS browser and Telegram iOS, which is WKWebView;
 * desktop Safari). Its View Transitions (Safari 18+) cannot be trusted with
 * this app's layers: a named scroll container's live snapshot is not clipped
 * to its box, backdrop-filter is dropped while a transition runs, and the
 * snapshot geometry ignores the snapshot containing block -- see
 * router/viewTransition.ts. `GestureEvent` exists only in WebKit.
 */
export function isWebKitEngine(): boolean {
  if (typeof (window as { GestureEvent?: unknown }).GestureEvent !== 'undefined') return true
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
}

/**
 * The browser's languages, most preferred first: navigator.languages, or the
 * one navigator.language where the list is missing. Empty where there is no
 * navigator (plain node: utils/ tests import the locales module there).
 */
export function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return []
  const { languages, language } = navigator
  if (languages?.length) return languages
  return language ? [language] : []
}

/**
 * The language Telegram reports for the person (initDataUnsafe.user
 * .language_code), or null outside Telegram, before the SDK has the launch
 * data, and where there is no window (plain node).
 */
export function telegramLanguageCode(): string | null {
  if (typeof window === 'undefined') return null
  return window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code ?? null
}

/** A duration token on the root (`--velo-dur-*`) in ms.
 *
 * @returns `fallback` where the token is not set or not parseable
 *  (the unit-test DOM). */
export function rootDurationMs(prop: string, fallback: number): number {
  const raw = rootStyleValue(prop).trim()
  const value = parseFloat(raw)
  if (!Number.isFinite(value)) return fallback
  return raw.endsWith('ms') ? value : raw.endsWith('s') ? value * 1000 : value
}

/** The user asked the OS for less motion (smooth scrolls become instant). */
export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Forces a style flush on the root, so a class removed and re-added in the
 * same task restarts its CSS animation instead of being coalesced away. */
export function flushRootStyle(): void {
  void document.documentElement.offsetWidth
}

/** Resolves on the next animation frame (after style/layout of this one). */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

/** Run `task` when the main thread is idle (requestIdleCallback where it
 * exists -- not in iOS WebKit -- else a timeout). */
export function whenIdle(task: () => void, timeout = 2000): void {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => task(), { timeout })
    return
  }
  setTimeout(task, Math.min(timeout, 600))
}

type NetworkInformationLike = { saveData?: boolean; effectiveType?: string }

/** The user asked for less data (Data Saver) or the link is 2G-slow: no
 * speculative loading then. Unknown (iOS WebKit has no Network Information
 * API) = not constrained. */
export function isConstrainedNetwork(): boolean {
  const connection = (navigator as { connection?: NetworkInformationLike }).connection
  if (!connection) return false
  if (connection.saveData === true) return true
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g'
}

/**
 * Select the whole text of an element, as a triple-click would: the manual
 * copy when the clipboard refuses (FE-293, the web stub's bot name).
 */
export function selectElementText(element: Element): void {
  const selection = document.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

/** On <html> while a meet call holds the page (PostHog records nothing then). */
export const MEET_CALL_CLASS = 'velo-meet-call'

/**
 * Take the app off the screen while something that owns the whole window (a
 * meet call) stands in its place: not seen, not focusable, not read aloud,
 * and still mounted. `visibility` does all of it; `inert` would not last, the
 * kit's overlays take it off when they close. The page background is outside
 * #app and stays. <html> carries MEET_CALL_CLASS meanwhile.
 */
export function setAppHidden(hidden: boolean): void {
  document.documentElement.classList.toggle(MEET_CALL_CLASS, hidden)
  const app = document.getElementById('app')
  if (!app) return
  app.style.visibility = hidden ? 'hidden' : ''
}
