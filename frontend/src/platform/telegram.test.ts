// =============================================================================
// VELO Frontend -- Telegram Platform Chrome Tests (T8, PROMPT №437)
// =============================================================================
//
// Covers the chrome tokenisation: #334D6E / #F8FAFC used to be bare literals in
// telegram.ts and existed in NO token, so the header and background around every
// screen sat outside the design system. They are now --velo-tg-header /
// --velo-tg-bg in variables.css, read BY NAME because the Telegram SDK takes a
// colour string and cannot consume a var().
//
// WHY THIS FILE EXISTS: the read has a fallback, and these tests pin which
// branch wins when.
//
// HONESTY NOTE (PROMPT №437). The previous commit claimed this file guards the
// fallback literals against drifting from variables.css. IT DOES NOT, and the
// first version of that test proved the point by passing while --velo-tg-bg was
// changed from #f8fafc to #ffffff and the fallback still said #F8FAFC -- it set
// the token itself and never read the real file. Reading variables.css here
// needs node:fs (no @types/node in this repo), ?raw (empty under vitest), or
// css:true globally -- none justified. The pair is kept in sync by comments on
// both sides instead, and the precedence test below shows why a drift would be
// invisible anyway: the token always wins.
//
// The stylesheet is NOT loaded in happy-dom (vitest imports no CSS), so the
// token is injected onto :root per test -- which is also what makes the
// fallback branch honest to test.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { telegramPlatform } from '@/platform/telegram'
import { standalonePlatform } from '@/platform/standalone'

// The fallback literals telegram.ts ships. They MUST mirror --velo-tg-header /
// --velo-tg-bg in variables.css. See the honesty note in the
// banner above: this set is held in sync by a comment, not by a machine.
const FALLBACK_HEADER = '#4c4c4c'
const FALLBACK_BG = '#f2f2f2'

const setHeaderColor = vi.fn()
const setBackgroundColor = vi.fn()
const ready = vi.fn()
const expand = vi.fn()

function installWebApp(): void {
  ;(window as unknown as { Telegram: unknown }).Telegram = {
    WebApp: { ready, expand, setHeaderColor, setBackgroundColor },
  }
}

function setToken(name: string, value: string): void {
  document.documentElement.style.setProperty(name, value)
}

beforeEach(() => {
  installWebApp()
  vi.clearAllMocks()
})

afterEach(() => {
  document.documentElement.style.removeProperty('--velo-tg-header')
  document.documentElement.style.removeProperty('--velo-tg-bg')
  document.documentElement.style.removeProperty('--velo-tg-bg-keyboard')
  delete (window as unknown as { Telegram?: unknown }).Telegram
})

describe('telegramPlatform.init -- app chrome', () => {
  it('a re-theme of the token re-themes the chrome -- the token is really the source', async () => {
    // The whole point of the change: change the value in variables.css and the
    // Telegram header follows. If someone reverts to a literal, this goes red.
    setToken('--velo-tg-header', '#123456')
    setToken('--velo-tg-bg', '#abcdef')

    await telegramPlatform.init()

    expect(setHeaderColor).toHaveBeenCalledWith('#123456')
    expect(setBackgroundColor).toHaveBeenCalledWith('#abcdef')
  })

  it('falls back to the shipped literals when the stylesheet has not applied', async () => {
    // getPropertyValue returns '' before the CSS lands. Passing '' to the SDK
    // would throw the colour away; the fallback keeps the chrome as it shipped.
    await telegramPlatform.init()

    expect(setHeaderColor).toHaveBeenCalledWith(FALLBACK_HEADER)
    expect(setBackgroundColor).toHaveBeenCalledWith(FALLBACK_BG)
  })

  it('the token WINS over the fallback -- so drift in the fallback cannot show', async () => {
    // Why there is no test comparing the fallback to variables.css, despite the
    // previous commit message claiming one (wrong, corrected PROMPT №437):
    //
    // Reading variables.css from a test needs node:fs (vue-tsc rejects it -- this
    // repo carries no @types/node), or Vite's ?raw (returns '' because vitest
    // disables the CSS pipeline), or css:true in vitest.config (would newly
    // process CSS for all 500 tests). None is worth it for this.
    //
    // It also matters less than it looks: whenever the stylesheet is present --
    // i.e. always, main.ts:29 imports it before init runs -- the TOKEN wins and
    // the fallback is dead code. If the two ever drift, nothing changes for a
    // user; the fallback would only surface in a world where variables.css
    // failed to load entirely, and there the whole app is unstyled anyway.
    // So: the fallback is insurance that should never pay out, the pair is kept
    // in sync by comments on both sides, and this test pins the precedence that
    // makes drift harmless.
    setToken('--velo-tg-header', '#0a0b0c')
    setToken('--velo-tg-bg', '#0d0e0f')

    await telegramPlatform.init()

    expect(setHeaderColor).toHaveBeenCalledWith('#0a0b0c')
    expect(setHeaderColor).not.toHaveBeenCalledWith(FALLBACK_HEADER)
    expect(setBackgroundColor).toHaveBeenCalledWith('#0d0e0f')
    expect(setBackgroundColor).not.toHaveBeenCalledWith(FALLBACK_BG)
  })

  it('still readies and expands the WebApp', async () => {
    await telegramPlatform.init()

    expect(ready).toHaveBeenCalled()
    expect(expand).toHaveBeenCalled()
  })

  it('keeps vertical drags inside the app on Bot API 7.7+', async () => {
    const disableVerticalSwipes = vi.fn()
    const isVersionAtLeast = vi.fn((v: string) => v === '7.7')
    ;(window as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp = {
      ready,
      expand,
      setHeaderColor,
      setBackgroundColor,
      isVersionAtLeast,
      disableVerticalSwipes,
    }

    await telegramPlatform.init()

    expect(isVersionAtLeast).toHaveBeenCalledWith('7.7')
    expect(disableVerticalSwipes).toHaveBeenCalledTimes(1)
  })

  it('leaves the host gesture alone on clients older than 7.7', async () => {
    const disableVerticalSwipes = vi.fn()
    ;(window as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp = {
      ready,
      expand,
      setHeaderColor,
      setBackgroundColor,
      isVersionAtLeast: () => false,
      disableVerticalSwipes,
    }

    await telegramPlatform.init()

    expect(disableVerticalSwipes).not.toHaveBeenCalled()
  })
})

describe('setKeyboardSurface -- [TG-SURFACE]', () => {
  it('open reads the KEYBOARD token; closed restores the REST token', () => {
    setToken('--velo-tg-bg', '#ffffff')
    setToken('--velo-tg-bg-keyboard', '#bfcfe7')

    telegramPlatform.setKeyboardSurface(true)
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#bfcfe7')

    telegramPlatform.setKeyboardSurface(false)
    expect(setBackgroundColor).toHaveBeenLastCalledWith('#ffffff')
  })

  it('falls back to the literals (mirroring variables.css) when tokens are unset', () => {
    telegramPlatform.setKeyboardSurface(true)
    expect(setBackgroundColor).toHaveBeenLastCalledWith(FALLBACK_BG)

    telegramPlatform.setKeyboardSurface(false)
    expect(setBackgroundColor).toHaveBeenLastCalledWith(FALLBACK_BG)
  })
})

// Standalone F4, owner decision 11: Telegram for iOS gives the page a black
// camera stream -- the practice screen says so up front. Every other Telegram
// client (Android, desktop, web) and an unknown one are not flagged.
describe('cameraBlockedByHost -- Telegram for iOS only', () => {
  function onPlatform(name: string | undefined): void {
    ;(
      window as unknown as { Telegram: { WebApp: Record<string, unknown> } }
    ).Telegram.WebApp.platform = name
  }

  it('is true on Telegram for iOS', () => {
    onPlatform('ios')
    expect(telegramPlatform.cameraBlockedByHost()).toBe(true)
  })

  it('is false on every other Telegram client, and when Telegram cannot tell', () => {
    for (const name of [
      'android',
      'android_x',
      'tdesktop',
      'macos',
      'web',
      'weba',
      'unknown',
      undefined,
    ]) {
      onPlatform(name)
      expect(telegramPlatform.cameraBlockedByHost()).toBe(false)
    }
  })

  // Pair: outside Telegram the camera is the browser's to give -- the hint
  // never shows in the installed app, which is where it sends people.
  it('standalone (browser / home-screen app): never', () => {
    expect(standalonePlatform.cameraBlockedByHost()).toBe(false)
  })
})

// FE-233: the first caller of the native Back button is the overlay layer
// (composables/useOverlayBackButton.ts). Hiding must take down the very
// handler that showing put up, or the next overlay's tap would fire twice.
describe('telegramPlatform.showBackButton / hideBackButton (FE-233)', () => {
  const onClick = vi.fn()
  const offClick = vi.fn()
  const show = vi.fn()
  const hide = vi.fn()

  beforeEach(() => {
    ;(window as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp = {
      BackButton: { onClick, offClick, show, hide },
    }
  })

  it('shows the button with its handler, and hiding removes that same handler', () => {
    const handler = vi.fn()

    telegramPlatform.showBackButton(handler)
    expect(onClick).toHaveBeenCalledWith(handler)
    expect(show).toHaveBeenCalledTimes(1)

    telegramPlatform.hideBackButton()
    expect(offClick).toHaveBeenCalledWith(handler)
    expect(hide).toHaveBeenCalledTimes(1)

    // A second hide has no handler left to remove.
    telegramPlatform.hideBackButton()
    expect(offClick).toHaveBeenCalledTimes(1)
  })
})

describe('telegramPlatform.share (FE-450)', () => {
  it('opens the chat picker with the link and the words', async () => {
    const openTelegramLink = vi.fn()
    ;(window as unknown as { Telegram: unknown }).Telegram = { WebApp: { openTelegramLink } }

    expect(telegramPlatform.canShare()).toBe(true)
    await telegramPlatform.share('https://t.me/bot?startapp=a__b', 'Come in')

    expect(openTelegramLink).toHaveBeenCalledWith(
      'https://t.me/share/url?url=https%3A%2F%2Ft.me%2Fbot%3Fstartapp%3Da__b&text=Come%20in',
    )
  })

  it('rejects when the SDK is missing', async () => {
    delete (window as unknown as { Telegram?: unknown }).Telegram

    await expect(telegramPlatform.share('https://t.me/bot', 'x')).rejects.toThrow()
  })
})

describe('standalonePlatform.share (FE-450)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is offered where the browser has the Web Share API', async () => {
    const share = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { share })

    expect(standalonePlatform.canShare()).toBe(true)
    await standalonePlatform.share('https://example.test/i', 'Come in')

    expect(share).toHaveBeenCalledWith({ url: 'https://example.test/i', text: 'Come in' })
  })

  it('is not offered without it', () => {
    vi.stubGlobal('navigator', {})

    expect(standalonePlatform.canShare()).toBe(false)
  })

  it('takes a closed share sheet as no error, and passes on any other failure', async () => {
    const closed = Object.assign(new Error('closed'), { name: 'AbortError' })
    vi.stubGlobal('navigator', { share: () => Promise.reject(closed) })
    await expect(standalonePlatform.share('https://example.test/i', 'x')).resolves.toBeUndefined()

    vi.stubGlobal('navigator', { share: () => Promise.reject(new Error('denied')) })
    await expect(standalonePlatform.share('https://example.test/i', 'x')).rejects.toThrow('denied')
  })
})
