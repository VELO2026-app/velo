// =============================================================================
// VELO Frontend -- the screen of a start that is not an app yet (FE-474)
// =============================================================================
//
// Until `import('./app')` has mounted the app there is no Vue, no catalog and
// no stylesheet of ours, yet the start can already need the person: the
// instance config or the Telegram script did not come, the app's code did not
// come. The markup, its styles and its wording therefore live in index.html
// (`#velo-boot`), and this module only switches what it shows:
//
//   waiting -- a spinner, drawn after a second (a fast start shows nothing);
//   asking  -- a title, a sentence and Retry; for Telegram also the way back
//              to the bot.
//
// The wording is in index.html, every sentence in every product locale: it has
// to be there before any request succeeds. Its styles show one of them by the
// root's `data-problem` and `data-lang`; this module sets the two, so none of
// the wording costs startup JavaScript. The language is the last one the person
// chose, else the browser's, else the document's.
// =============================================================================

import { host } from './host'
import { isSupportedLocale, type Locale } from './instance'

/** What the person is told: the `data-for` of a sentence in index.html. */
export type BootProblem = 'network' | 'slow' | 'telegram'

/**
 * Whether an answer to the screen still holds: false once wait(), done() or
 * another question has taken the screen since. A retry waits for the server,
 * and what was missing can arrive meanwhile.
 */
export type StillWanted = () => boolean

/** The start's own screen. */
export interface BootScreen {
  /**
   * Say what is wrong and wait for the person.
   *
   * @param problem - which sentence to show
   * @param botUrl - the bot to go back to; none = no such link
   * @returns resolves when the person asks to retry, or when the browser says
   *   the network is back; never, if wait() or done() takes the screen first,
   *   or after done()
   */
  ask(problem: BootProblem, botUrl?: string | null): Promise<StillWanted>
  /** Back to the spinner: whatever was asked is withdrawn. */
  wait(): void
  /** The app is on screen: remove this one. */
  done(): void
}

/** The id of the screen's root element in index.html. */
export const BOOT_SCREEN_ID = 'velo-boot'

/**
 * The key the app remembers the chosen language under (locales/index.ts). Read
 * here by value: importing the catalog module would put i18n ahead of the app.
 */
export const LOCALE_HINT_KEY = 'velo.locale'

/** The language of the screen: the first one the device prefers that it speaks. */
function pickLocale(win: Window): Locale {
  let saved: string | null = null
  try {
    saved = win.localStorage.getItem(LOCALE_HINT_KEY)
  } catch {
    // Blocked storage: the browser's language decides.
  }
  const tags = [saved, ...(win.navigator.languages ?? []), win.document.documentElement.lang]
  for (const tag of tags) {
    const locale = tag?.toLowerCase().split('-', 1)[0]
    if (isSupportedLocale(locale)) return locale
  }
  return 'en'
}

/**
 * Tell Telegram the page has something to show. Its clients keep a placeholder
 * over a Mini App until `ready()`, which the app calls only once it starts.
 */
function revealInTelegram(win: Window): void {
  try {
    ;(
      win as Window & { Telegram?: { WebApp?: { ready?: () => void } } }
    ).Telegram?.WebApp?.ready?.()
  } catch {
    // A half-loaded script: the screen is drawn either way.
  }
}

/**
 * The start's screen over `#velo-boot` of `win`'s document. Without that
 * element (a page that does not carry it) asking still resolves on the
 * network's return, it just shows nothing.
 */
export function createBootScreen(win: Window = host): BootScreen {
  const root = win.document.getElementById(BOOT_SCREEN_ID)
  const part = (name: string): HTMLElement | null =>
    root?.querySelector<HTMLElement>(`[data-boot="${name}"]`) ?? null

  let withdraw = (): void => undefined
  // Moves with everything done to the screen: an answer holds until it does.
  let turn = 0
  let removed = false

  function wait(): void {
    turn += 1
    withdraw()
    root?.setAttribute('data-state', 'waiting')
    part('card')?.removeAttribute('data-testid')
  }

  function ask(problem: BootProblem, botUrl: string | null = null): Promise<StillWanted> {
    // The app is on screen: nothing is asked over it, and nothing listens.
    if (removed) return new Promise(() => undefined)
    wait()
    const bot = part('bot')
    if (bot) {
      bot.hidden = !botUrl
      if (botUrl) bot.setAttribute('href', botUrl)
    }
    if (root) Object.assign(root.dataset, { problem, lang: pickLocale(win), state: 'asking' })
    // The marker the e2e crash detector knows an error state by, only while there is one.
    part('card')?.setAttribute('data-testid', 'screen-error')
    revealInTelegram(win)

    return new Promise<StillWanted>((resolve) => {
      const retry = part('retry')
      const answer = (): void => {
        wait()
        const answered = turn
        resolve(() => turn === answered)
      }
      retry?.addEventListener('click', answer)
      win.addEventListener('online', answer)
      withdraw = () => {
        retry?.removeEventListener('click', answer)
        win.removeEventListener('online', answer)
      }
    })
  }

  function done(): void {
    removed = true
    turn += 1
    withdraw()
    root?.remove()
  }

  return { ask, wait, done }
}
