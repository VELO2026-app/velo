// =============================================================================
// VELO Frontend -- platform/boot-screen.ts tests (FE-474)
// =============================================================================
//
// The module switches markup that lives in index.html, so the tests run it over
// the REAL index.html: a renamed hook or a missing sentence in one of the
// languages fails here, not on somebody's phone without network.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import indexHtml from '../../index.html?raw'
import {
  BOOT_SCREEN_ID,
  LOCALE_HINT_KEY,
  createBootScreen,
  type BootProblem,
  type BootScreen,
} from '@/platform/boot-screen'
import { SUPPORTED_LOCALES, type Locale } from '@/platform/instance'
import { readLocaleHint } from '@/locales'

const page = new DOMParser().parseFromString(indexHtml, 'text/html')
const PROBLEMS: readonly BootProblem[] = ['network', 'slow', 'telegram']

function fromPage(): HTMLElement {
  const el = page.getElementById(BOOT_SCREEN_ID)
  if (!el) throw new Error(`index.html has no #${BOOT_SCREEN_ID}`)
  return document.importNode(el, true)
}

/** The styles that pick the sentence, as index.html ships them. */
function stylesFromPage(): HTMLElement {
  const el = [...page.querySelectorAll('style')].find((style) =>
    style.textContent?.includes(`#${BOOT_SCREEN_ID}`),
  )
  if (!el) throw new Error('index.html has no styles for the start screen')
  return document.importNode(el, true)
}

function root(): HTMLElement {
  const el = document.getElementById(BOOT_SCREEN_ID)
  if (!el) throw new Error('the start screen is not in the document')
  return el
}

function part(name: string): HTMLElement {
  const el = root().querySelector<HTMLElement>(`[data-boot="${name}"]`)
  if (!el) throw new Error(`no [data-boot="${name}"]`)
  return el
}

/** What a part is written to say in `locale` (for `problem`, where it depends on one). */
function written(name: string, locale: Locale, problem?: BootProblem): string {
  const within = problem ? `[data-for="${problem}"] ` : ''
  return part(name).querySelector(`${within}[lang="${locale}"]`)?.textContent?.trim() ?? ''
}

/** What a part actually says: its sentences the styles leave on screen. */
function shown(name: string): string[] {
  const hidden = (el: Element | null): boolean =>
    el !== null && getComputedStyle(el).display === 'none'
  return [...part(name).querySelectorAll('[lang]')]
    .filter((el) => !hidden(el) && !hidden(el.closest('[data-for]')))
    .map((el) => el.textContent?.trim() ?? '')
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU'])
  document.head.append(stylesFromPage())
  document.body.replaceChildren(fromPage())
})

afterEach(() => {
  vi.restoreAllMocks()
  document.head.replaceChildren()
  document.body.replaceChildren()
  delete (window as { Telegram?: unknown }).Telegram
})

describe('the markup of index.html', () => {
  it('starts as the spinner, outside #app (e2e settle() reads #app as "mounted")', () => {
    const el = page.getElementById(BOOT_SCREEN_ID)
    expect(el?.getAttribute('data-state')).toBe('waiting')
    expect(page.getElementById('app')?.contains(el ?? null)).toBe(false)
  })

  it.each(SUPPORTED_LOCALES)('%s has every sentence the screen can say', (locale) => {
    const sentences = [
      ...PROBLEMS.flatMap((problem) => [
        written('title', locale, problem),
        written('text', locale, problem),
      ]),
      written('retry', locale),
      written('bot', locale),
    ]
    expect(sentences.filter((sentence) => sentence === '')).toEqual([])
  })
})

describe('the language of the screen', () => {
  it.each<[string, string | null, string[], Locale]>([
    ['the remembered language first', 'uk', ['ru-RU'], 'uk'],
    ['else the browser language, by its base tag', null, ['UK-ua'], 'uk'],
    ['a language there is no wording for is skipped', null, ['de-DE', 'ru'], 'ru'],
    ['nothing fits: English', null, ['de-DE', ''], 'en'],
  ])('%s', (_name, saved, languages, locale) => {
    if (saved) localStorage.setItem(LOCALE_HINT_KEY, saved)
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)

    void createBootScreen().ask('network')

    expect(shown('retry')).toEqual([written('retry', locale)])
  })
})

describe('createBootScreen', () => {
  it.each(PROBLEMS)('%s: its title, its sentence and Retry', (problem) => {
    void createBootScreen().ask(problem)

    expect(root().getAttribute('data-state')).toBe('asking')
    expect(shown('title')).toEqual([written('title', 'ru', problem)])
    expect(shown('text')).toEqual([written('text', 'ru', problem)])
    expect(shown('retry')).toEqual([written('retry', 'ru')])
    // The marker the e2e crash detector knows a visible error state by.
    expect(part('card').getAttribute('data-testid')).toBe('screen-error')
  })

  it('speaks the language the person last chose in the app', () => {
    localStorage.setItem(LOCALE_HINT_KEY, 'uk')

    void createBootScreen().ask('network')

    expect(shown('retry')).toEqual([written('retry', 'uk')])
  })

  it('the remembered language is the one the app remembers', () => {
    localStorage.setItem(LOCALE_HINT_KEY, 'en')

    expect(readLocaleHint()).toBe('en')
  })

  it('storage that throws: the browser language decides', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('SecurityError')
    })

    void createBootScreen().ask('network')

    expect(shown('retry')).toEqual([written('retry', 'ru')])
  })

  it('a bot to go back to: the link leads there', () => {
    void createBootScreen().ask('telegram', 'https://t.me/school_bot')

    expect(part('bot').hidden).toBe(false)
    expect(part('bot').getAttribute('href')).toBe('https://t.me/school_bot')
    expect(shown('bot')).toEqual([written('bot', 'ru')])
  })

  it('no bot: no link, also after a question that had one', () => {
    const screen = createBootScreen()
    void screen.ask('telegram', 'https://t.me/school_bot')

    void screen.ask('network')

    expect(part('bot').hidden).toBe(true)
  })

  it('Retry answers the question and brings the spinner back', async () => {
    const asked = createBootScreen().ask('network')

    part('retry').click()

    await expect(asked).resolves.toBeTypeOf('function')
    expect(root().getAttribute('data-state')).toBe('waiting')
    expect(part('card').hasAttribute('data-testid')).toBe(false)
  })

  it('the network coming back answers it too', async () => {
    const asked = createBootScreen().ask('network')

    window.dispatchEvent(new Event('online'))

    await expect(asked).resolves.toBeTypeOf('function')
  })

  it('a withdrawn question is answered by nothing, and leaves no listener behind', async () => {
    const off = vi.spyOn(window, 'removeEventListener')
    const screen = createBootScreen()
    let answered = false
    void screen.ask('network').then(() => {
      answered = true
    })

    screen.wait()
    part('retry').click()
    window.dispatchEvent(new Event('online'))
    await Promise.resolve()

    expect(root().getAttribute('data-state')).toBe('waiting')
    expect(off).toHaveBeenCalledWith('online', expect.any(Function))
    expect(answered).toBe(false)
  })

  it('a second question replaces the first: one Retry, one answer', async () => {
    const screen = createBootScreen()
    let first = false
    void screen.ask('slow').then(() => {
      first = true
    })
    const second = screen.ask('network')

    part('retry').click()

    await second
    expect(first).toBe(false)
  })

  it('done() takes the screen out of the page and drops the question', () => {
    const off = vi.spyOn(window, 'removeEventListener')
    const screen = createBootScreen()
    void screen.ask('slow')

    screen.done()

    expect(document.getElementById(BOOT_SCREEN_ID)).toBeNull()
    expect(off).toHaveBeenCalledWith('online', expect.any(Function))
  })

  it('after done() a question is not put: the network coming back answers nothing', async () => {
    const screen = createBootScreen()
    screen.done()
    let answered = false
    void screen.ask('network').then(() => {
      answered = true
    })

    window.dispatchEvent(new Event('online'))
    await Promise.resolve()

    expect(answered).toBe(false)
  })

  it.each([
    ['nothing happened since', () => undefined, true],
    ['wait() took the screen', (screen: BootScreen) => screen.wait(), false],
    ['done() took the screen', (screen: BootScreen) => screen.done(), false],
    ['another question took it', (screen: BootScreen) => void screen.ask('slow'), false],
  ])('an answer, then %s: still wanted = %s', async (_name, since, wanted) => {
    const screen = createBootScreen()
    const asked = screen.ask('network')
    part('retry').click()
    const stillWanted = await asked

    since(screen)

    expect(stillWanted()).toBe(wanted)
  })

  it('a question tells Telegram there is something to show', () => {
    const ready = vi.fn()
    Object.assign(window, { Telegram: { WebApp: { ready } } })

    void createBootScreen().ask('network')

    expect(ready).toHaveBeenCalledTimes(1)
  })

  it('a Telegram script that throws on ready() does not break the question', () => {
    Object.assign(window, {
      Telegram: {
        WebApp: {
          ready: () => {
            throw new Error('not ready')
          },
        },
      },
    })

    void createBootScreen().ask('network')

    expect(root().getAttribute('data-state')).toBe('asking')
  })

  it('a page without the markup: asking still resolves when the network is back', async () => {
    document.body.replaceChildren()
    const asked = createBootScreen().ask('network')

    window.dispatchEvent(new Event('online'))

    await expect(asked).resolves.toBeTypeOf('function')
  })
})
