// =============================================================================
// VELO Frontend -- Telegram Platform (Phase F1.1, fixed 10.1, updated TD-F01)
// =============================================================================
//
// FIX 10.1: WebApp accessed lazily via getter, not at module level.
// If CDN is blocked (VPN, proxy, downtime), standalone mode still works.
//
// TD-F01: added getStartParam() -- reads WebApp.initDataUnsafe.start_param
// for deep link handling (open_practice__{uuid}, meeting__{code}).
// =============================================================================

import type { Platform } from './types'
import { host } from './host'
import { sessionTokenStore } from './session-token'

/** Session token carrier: sessionStorage (session-token.ts). */
const _tokens = sessionTokenStore(() => host.sessionStorage)

/** Lazy accessor -- avoids crash if SDK didn't load. */
function getWebApp(): TelegramWebApp {
  const wa = window.Telegram?.WebApp
  if (!wa) {
    throw new Error('Telegram WebApp SDK not available')
  }
  return wa
}

/** Active BackButton callback reference (for cleanup on hide). */
let _backButtonCallback: (() => void) | null = null

/**
 * Read a design token by NAME (PROMPT №437).
 *
 * The Telegram SDK takes a colour STRING, not a CSS variable, so the app chrome
 * cannot use var() like everything else does. Before this, that meant two bare
 * hex literals lived here and in no token at all -- the chrome around every
 * screen sat outside the design system, and a re-theme would silently miss it.
 *
 * Same by-name idiom as the fog tokens in MobileLayout.vue:151-154. The fallback
 * is mandatory, not defensive dressing: getPropertyValue returns '' if the
 * stylesheet has not applied yet, and handing '' to setHeaderColor would throw
 * away the colour. main.ts imports variables.css (:29) before init runs, so the
 * fallback should never fire -- it exists so that if it ever does, the chrome
 * looks exactly as it does today rather than breaking.
 */
function tokenColor(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

/** The platform as it behaves inside the Telegram Mini App. */
export const telegramPlatform: Platform = {
  name: 'telegram',

  init(): Promise<void> {
    const webApp = getWebApp()
    webApp.ready()
    webApp.expand()
    // A vertical drag inside the app (list overscroll, sheet swipe-to-close)
    // must stay the app's gesture: without this Telegram treats it as «pull
    // the Mini App down» and minimizes the window mid-scroll. Bot API 7.7+;
    // older clients simply keep the host gesture.
    if (webApp.isVersionAtLeast?.('7.7')) webApp.disableVerticalSwipes?.()
    // Fallbacks mirror variables.css by hand: no test reads that file (see
    // telegram.test.ts). The token wins whenever the stylesheet is present, so
    // a drift only shows if variables.css failed to load.
    webApp.setHeaderColor(tokenColor('--velo-tg-header', '#4c4c4c'))
    webApp.setBackgroundColor(tokenColor('--velo-tg-bg', '#f2f2f2'))
    return Promise.resolve()
  },

  getInitData(): string | null {
    return getWebApp().initData || null
  },

  getStartParam(): string | null {
    // start_param is set when the bot link contains startapp=... query.
    // Example: https://t.me/bot?startapp=open_practice__<uuid>
    return getWebApp().initDataUnsafe?.start_param ?? null
  },

  // One run of the Mini App (session-token.ts): initData decides on every open.
  readSessionToken: () => _tokens.read(),
  writeSessionToken: (token: string | null) => _tokens.write(token),

  getTheme(): 'light' | 'dark' {
    return getWebApp().colorScheme || 'light'
  },

  /**
   * [TG-SURFACE 2026-09-07] The keyboard's rounded corners expose Telegram's
   * NATIVE backdrop (outside the shrunk WebView -- device-confirmed; no
   * in-page layer paints there). This repaints it via the same by-name token
   * idiom as init(): keyboard up = --velo-tg-bg-keyboard (the colour of the
   * page at the keyboard's top edge, FE-346), otherwise --velo-tg-bg.
   * Guarded like hapticFeedback -- a repaint failure on an older client must
   * never break the flow that called it.
   */
  setKeyboardSurface(open: boolean): void {
    try {
      const token = open ? '--velo-tg-bg-keyboard' : '--velo-tg-bg'
      getWebApp().setBackgroundColor(tokenColor(token, '#f2f2f2'))
    } catch {
      // Silently ignore -- older clients or missing SDK.
    }
  },

  hapticFeedback(style: 'light' | 'medium' | 'heavy'): void {
    try {
      getWebApp().HapticFeedback.impactOccurred(style)
    } catch {
      // Silently ignore -- older clients or missing SDK.
    }
  },

  hapticNotification(type: 'error' | 'success' | 'warning'): void {
    try {
      getWebApp().HapticFeedback.notificationOccurred(type)
    } catch {
      // Silently ignore -- older clients or missing SDK.
    }
  },

  cameraBlockedByHost(): boolean {
    // Owner decision 11: Telegram for iOS gives a black camera stream.
    return getWebApp().platform === 'ios'
  },

  openLink(url: string): void {
    // Telegram opens external links in the system browser.
    getWebApp().openLink(url)
  },

  canShare(): boolean {
    return true
  },

  share(url: string, text: string): Promise<void> {
    const query = `url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`
    // A rejected promise, not a throw: the SDK can be missing here too.
    return new Promise((resolve) => {
      getWebApp().openTelegramLink(`https://t.me/share/url?${query}`)
      resolve()
    })
  },

  showBackButton(callback: () => void): void {
    const webApp = getWebApp()
    _backButtonCallback = callback
    webApp.BackButton.onClick(callback)
    webApp.BackButton.show()
  },

  hideBackButton(): void {
    if (_backButtonCallback) {
      getWebApp().BackButton.offClick(_backButtonCallback)
      _backButtonCallback = null
    }
    getWebApp().BackButton.hide()
  },

  close(): void {
    getWebApp().close()
  },
}
