// =============================================================================
// VELO Frontend -- Platform Interface (Phase F1.1, updated TD-F01)
// =============================================================================
//
// Contract that both Telegram and Standalone implementations follow.
// Components use `platform.*` without knowing which environment they're in.
//
// Telegram: real SDK calls (initData, haptic, back button, etc.)
// Standalone: safe no-ops (browser, PWA from Home Screen)
//
// TD-F01: added getStartParam() for deep link handling.
// =============================================================================

/** The host seam both environments implement; consumers call it without knowing which one is live. */
export interface Platform {
  /** Which environment we're running in. */
  readonly name: 'telegram' | 'standalone'

  /**
   * Initialize the platform.
   * Telegram: calls WebApp.ready(), expand(), sets header color.
   * Standalone: no-op.
   */
  init(): Promise<void>

  /**
   * Get Telegram initData for authentication.
   * Telegram: signed query string from WebApp.initData.
   * Standalone: null (no Telegram auth available).
   */
  getInitData(): string | null

  /**
   * The saved session token, or null. Where it is kept is the platform's
   * call (session-token.ts): standalone -- localStorage, so the installed
   * app keeps the sign-in between launches; telegram -- sessionStorage, one
   * run of the Mini App, so initData decides on every open.
   */
  readSessionToken(): string | null

  /** Save the session token, or remove it (null). */
  writeSessionToken(token: string | null): void

  /**
   * Get the startapp parameter from the deep link.
   * Telegram: WebApp.initDataUnsafe.start_param (set when bot link has startapp=...).
   * Standalone: null.
   *
   * TD-F01: used to handle `open_practice__{uuid}` deep links.
   */
  getStartParam(): string | null

  /**
   * Get current color scheme.
   * Telegram: reads WebApp.colorScheme.
   * Standalone: always 'light' (dark theme is out of MVP scope).
   */
  getTheme(): 'light' | 'dark'

  /**
   * [TG-SURFACE 2026-09-07] Repaint Telegram's NATIVE under-webview surface.
   *
   * When the keyboard opens, Telegram resizes/moves the WKWebView itself, so
   * the strips under the keyboard's rounded top corners fall OUTSIDE the
   * WebView -- no in-page layer can paint there (device-confirmed); only this
   * native surface shows. `true` switches it to the keyboard variant token
   * (--velo-tg-bg-keyboard), `false` restores the rest token (--velo-tg-bg).
   * Called by useViewportGeometry as the keyboard opens and shuts (FE-346).
   *
   * Telegram: WebApp.setBackgroundColor(token).
   * Standalone: no-op (a browser tab owns its whole surface).
   */
  setKeyboardSurface(open: boolean): void

  /**
   * Trigger haptic feedback.
   * Telegram: WebApp.HapticFeedback.impactOccurred(style).
   * Standalone: no-op (browser has no haptics).
   */
  hapticFeedback(style: 'light' | 'medium' | 'heavy'): void

  /**
   * Trigger a result haptic (voice input uses success/error on transcription
   * outcomes).
   * Telegram: WebApp.HapticFeedback.notificationOccurred(type).
   * Standalone: no-op (browser has no haptics).
   */
  hapticNotification(type: 'error' | 'success' | 'warning'): void

  /**
   * Open an external URL (e.g. a meeting's recording link). Not used to
   * enter Zoom: since Standalone F4 Zoom runs inside VELO (Meeting SDK).
   * Telegram: WebApp.openLink(url) -- opens in the external browser.
   * Standalone: window.open(url) in a new tab.
   *
   * Callers must validate the URL (https only) before calling.
   */
  openLink(url: string): void

  /**
   * Whether share() can offer a link to another chat or app.
   * Telegram: always (the chat picker).
   * Standalone: the browser has the Web Share API.
   */
  canShare(): boolean

  /**
   * Offer a link to another chat or app; the person picks where it goes.
   * Telegram: the chat picker (t.me/share/url via WebApp.openTelegramLink).
   * Standalone: the system share sheet (navigator.share). Closing the sheet
   * is no error.
   *
   * @param url - the link to send
   * @param text - the words that go with it
   * @throws when the sheet could not be opened
   */
  share(url: string, text: string): Promise<void>

  /**
   * True where the host app is known to give the page a black camera
   * stream, so a camera-needing screen should say so up front.
   * Telegram: true on Telegram for iOS -- its webview delivers no video from
   * getUserMedia (Telegram's bug, owner decision 11, Standalone F4). The
   * person can still see and hear; the camera works when VELO is opened
   * from the home screen.
   * Standalone: false.
   */
  cameraBlockedByHost(): boolean

  /**
   * Show the native back button (top-left in Telegram).
   * Telegram: WebApp.BackButton.show() + onClick handler.
   * Standalone: no-op (browser has its own back).
   */
  showBackButton(callback: () => void): void

  /**
   * Hide the native back button.
   * Telegram: WebApp.BackButton.hide() + remove handler.
   * Standalone: no-op.
   */
  hideBackButton(): void

  /**
   * Close the WebApp.
   * Telegram: WebApp.close() -- returns user to chat.
   * Standalone: no-op (can't close a browser tab programmatically).
   */
  close(): void
}
