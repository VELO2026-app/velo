// =============================================================================
// VELO Frontend -- Composer capsule band (FE-249)
// =============================================================================
// The single-line field is a capsule whose textarea fills the 44px band (the
// tap target). autogrow() decides capsule or card from the textarea's
// scrollHeight: a one-line band is 44px, a second line ~58px, and the cut
// sits between them. happy-dom has no layout, so the test gives the textarea
// a fixed scrollHeight; the pixel geometry itself is proven in the browser by
// the layout sweep (docs/agents/e2e.md, `small-target`).
//
// Mount pattern: createApp + happy-dom (see DiaryComposer.test.ts).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp, nextTick, type App } from 'vue'
import Composer from './Composer.vue'

let app: App | null = null
let host: HTMLElement | null = null

/** Mount the composer, give its textarea a scrollHeight, and type one line. */
async function typeAtHeight(scrollHeight: number): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(Composer, {
    placeholder: 'Message',
    send: async () => ({ ok: true }),
  }).use(createTestI18n())
  app.mount(host)
  const el = host.querySelector('textarea')
  if (!el) throw new Error('textarea did not render')
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  el.value = 'a line'
  el.dispatchEvent(new Event('input'))
  await nextTick()
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('Composer capsule band (FE-249: the textarea is a 44px tap target)', () => {
  it('stays the capsule while the text fits the 44px band, with room to spare', async () => {
    await typeAtHeight(50)
    expect(host?.querySelector('.composer--single')).not.toBeNull()
  })

  it('gives way to the card once the text takes a second line', async () => {
    await typeAtHeight(58)
    expect(host?.querySelector('.composer--single')).toBeNull()
  })
})

describe('Composer inlineMic (FE-303: the mic nests in the pill of the alt diary)', () => {
  async function mountWith(props: Record<string, unknown>): Promise<void> {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(Composer, {
      placeholder: 'Message',
      send: async () => ({ ok: true }),
      voiceInput: true,
      ...props,
    }).use(createTestI18n())
    app.mount(host)
    await nextTick()
  }

  it('the pill carries the modifier only when asked; the mic stays a sibling of the field', async () => {
    await mountWith({ inlineMic: true })
    expect(host?.querySelector('.composer--inline-mic')).not.toBeNull()
    expect(host?.querySelector('.composer > .composer__btn--side')).not.toBeNull()
  })

  it('off by default: the mic is outside, as in the chat', async () => {
    await mountWith({})
    expect(host?.querySelector('.composer--inline-mic')).toBeNull()
    expect(host?.querySelector('.composer__btn--side')).not.toBeNull()
  })
})

// -- The alt pill's tap target (FE-310) -----------------------------------------
// The geometry of the alt pill is CSS, and happy-dom has none, so these checks read
// the rules of Composer.vue and the core tokens (the raw-source reading of
// field-rim-contrast.test.ts) and do the pixel arithmetic. The pixels themselves are
// the layout sweep's: `small-target` on /user/diary, on the Goodo build (docs/agents/e2e.md).

const composerSource = readFileSync(
  resolve(process.cwd(), 'src/components/shared/Composer.vue'),
  'utf8',
)
const variablesCss = readFileSync(resolve(process.cwd(), 'src/styles/variables.css'), 'utf8')

/** Drop CSS comments so a value cited in prose cannot satisfy a check. */
function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

const composerCss = stripCssComments(
  composerSource.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? '',
)

/**
 * One declaration of the rule that starts with exactly `selector` (throws when absent).
 * Spaces in the selector match any run of whitespace, so a selector list is written on one line.
 */
function declaration(selector: string, property: string): string {
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const spaced = escape(selector).replace(/ /g, '\\s+')
  const rule = composerCss.match(new RegExp(`(?:^|\\})\\s*${spaced}\\s*\\{([^}]*)\\}`))
  const value = rule?.[1]?.match(new RegExp(`(?:^|[\\s;])${escape(property)}:\\s*([^;]+);`))?.[1]
  if (value === undefined) throw new Error(`no ${property} in the rule of ${selector}`)
  return value.replace(/\s+/g, ' ').trim()
}

/** A length in px: numbers, `var()` of a core token, `calc()` with + - *, parentheses. */
function px(expression: string): number {
  const tokens = expression.match(/var\(--[\w-]+\)|calc|[()+*]|-(?=\s)|-?\d*\.?\d+(?:px)?/g) ?? []
  let at = 0
  const next = (): string | undefined => tokens[at++]
  const peek = (): string | undefined => tokens[at]

  function factor(): number {
    const token = next() ?? ''
    if (token === 'calc') return factor()
    if (token === '(') {
      const inner = sum()
      next() // the closing parenthesis
      return inner
    }
    const name = token.match(/^var\((--[\w-]+)\)$/)?.[1]
    if (name !== undefined) {
      const raw = variablesCss.match(new RegExp(`(?:^|[\\s;{])${name}:\\s*([^;]+);`))?.[1]
      if (raw === undefined) throw new Error(`token ${name} is not in variables.css`)
      return px(raw.replace(/\/\*[\s\S]*?\*\//g, ''))
    }
    return Number.parseFloat(token)
  }
  function product(): number {
    let value = factor()
    while (peek() === '*') {
      next()
      value *= factor()
    }
    return value
  }
  function sum(): number {
    let value = product()
    while (peek() === '+' || peek() === '-') value += (next() === '+' ? 1 : -1) * product()
    return value
  }
  return sum()
}

/** The two values of a `*-block` shorthand (one value serves both sides), in px. */
function blockPair(value: string): [number, number] {
  const parts = value.match(/calc\((?:[^()]|\([^()]*\))*\)|\S+/g) ?? []
  const start = px(parts[0] ?? '0')
  return [start, parts[1] === undefined ? start : px(parts[1])]
}

const ALT_INPUT = '.composer--inline-mic.composer--single .composer__input'

describe('Composer alt pill (FE-310: the textarea beside the in-field mic is a 44px tap target)', () => {
  it('the one-line textarea is at least 44px tall, the size of a tap target', () => {
    expect(px(declaration(ALT_INPUT, 'min-height'))).toBeGreaterThanOrEqual(44)
  })

  it('a line still measures under the 51px cut of autogrow(), so the pill stays a pill', () => {
    const cut = Number(composerSource.match(/singleLine\.value = el\.scrollHeight < (\d+)/)?.[1])
    expect(px(declaration(ALT_INPUT, 'min-height'))).toBeLessThan(cut)
  })

  it('its margin box is the disc band, so growing the tap target does not grow the pill', () => {
    const [above, below] = blockPair(declaration(ALT_INPUT, 'margin-block'))
    const band = px(
      declaration(
        '.composer--inline-mic.composer--single .composer__slot, .composer--inline-mic.composer--single .composer__btn',
        'height',
      ),
    )
    expect(px(declaration(ALT_INPUT, 'min-height')) + above + below).toBe(band)
  })

  it('its paddings keep the sum of the base alt rule, so autogrow() reads the same text height', () => {
    const sum = (pair: [number, number]): number => pair[0] + pair[1]
    expect(sum(blockPair(declaration(ALT_INPUT, 'padding-block')))).toBe(
      sum(blockPair(declaration('.composer--inline-mic .composer__input', 'padding-block'))),
    )
  })
})

// -- The alt pill's text size (FE-324) ------------------------------------------
// iOS scales into a focused field whose computed font size is below 16px. In the Telegram
// webview that scaling pans the page: the diary header scrolls away, the pill runs past the
// right edge and the screen jumps while it settles. The size is CSS, so this reads the rule
// (as FE-310 above); the scaling itself is an iOS behaviour no CI browser reproduces.

describe('Composer alt pill (FE-324: no iOS focus scaling into the field)', () => {
  const IOS_NO_SCALE_PX = 16

  it('the field text is at least 16px, the size below which iOS scales on focus', () => {
    expect(
      px(
        declaration(
          '.composer--inline-mic .composer__input, .composer--inline-mic .composer__preview',
          'font-size',
        ),
      ),
    ).toBeGreaterThanOrEqual(IOS_NO_SCALE_PX)
  })

  it('a line of that text still fits the band, so the pill stays a pill (autogrow() cut)', () => {
    const cut = Number(composerSource.match(/singleLine\.value = el\.scrollHeight < (\d+)/)?.[1])
    const lineHeight = Number(declaration('.composer__input', 'line-height').match(/^[\d.]+$/)?.[0])
    const [above, below] = blockPair(
      declaration('.composer--inline-mic .composer__input', 'padding-block'),
    )
    const oneLine = IOS_NO_SCALE_PX * lineHeight + above + below
    const twoLines = IOS_NO_SCALE_PX * lineHeight * 2 + above + below
    expect(oneLine).toBeLessThan(cut)
    expect(twoLines).toBeGreaterThan(cut)
  })
})
