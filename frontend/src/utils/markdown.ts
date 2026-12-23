// =============================================================================
// VELO Frontend -- Markdown to DOM nodes (FE-194)
// =============================================================================
//
// The legal documents of a brand are Markdown (BE-225). This draws the part of
// it such a text is written with -- headings, paragraphs, lists (nested ones
// too), quotes, rules, bold, italic, links -- as real nodes, never v-html.
// What it does not know (a table, code) comes out as a paragraph with its
// marks: a legal text may look plain, it must not lose a word.
//
// Two rules of its own:
//   - an ordered item keeps the number it was written with. CommonMark counts
//     from the first one, and "see clause 7" would then point elsewhere;
//   - only https: and mailto: links open. Any other keeps its words, and an
//     http: or tel: one has its address printed after them.
//
// No lookbehind in the patterns: iOS before 16.4 fails to parse the module.
// =============================================================================

import { h, type VNode } from 'vue'

type Inline = VNode | string

/** What a document is drawn with. */
export interface MarkdownOptions {
  /** Open an https: address, the host's way. */
  openLink: (url: string) => void
  /** The title the page already shows: a first heading that repeats it is left out. */
  title?: string
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^( *)([-*+]|(\d{1,9})[.)])(?:[ \t]+(.*))?$/
const LINK =
  /\[((?:\\.|[^[\]\\])+)\]\([ \t]*([^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:[ \t]+"[^"]*")?[ \t]*\)/y
const PUNCTUATION = /[!-/:-@[-`{-~]/
const WORD = /[\p{L}\p{N}]/u
const DIGIT = /\p{N}/u
const SPACE = /\s/
const DASH = /\p{Pd}/u
const QUOTATION = /["'\u201c]/
const OPENING = /[\p{Ps}\p{Pi}]/u
const ENDING = /[\p{Pe}\p{Pf}.,:;!?/|]/u
const ALLOWED_URL = /^(?:https:\/\/|mailto:)/i
const PRINTED_URL = /^(?:http:\/\/|tel:)/i

const indentOf = (line: string): number => line.length - line.trimStart().length

/** Whether a line under a paragraph starts a block of its own instead of going on with it. */
function interrupts(line: string): boolean {
  if (HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true
  const item = ITEM.exec(line)
  // A wrapped sentence may begin with "14."; among the numbers only "1." opens a list here.
  return item !== null && Boolean(item[4]) && (item[3] === undefined || Number(item[3]) === 1)
}

/** A run of one emphasis character: its length, and whether it may open or close one. */
interface Marks {
  length: number
  opens: boolean
  closes: boolean
}

/**
 * Read the run of `*` or `_` at `at`.
 *
 * @remarks
 * CommonMark's rule of what stands beside the run, made stricter where a legal
 * text has the character for itself: a mark inside a word, a footnote star
 * ("price*, term*"), a blank to fill in ("__.__.20__") stay as written. A
 * doubtful mark shown is better than one lost.
 */
function marksAt(text: string, at: number): Marks {
  const char = text.charAt(at)
  let length = 1
  while (text[at + length] === char) length += 1
  const before = text[at - 1] ?? ' '
  const after = text[at + length] ?? ' '
  const opens = !WORD.test(before) && !SPACE.test(after) && !ENDING.test(after)
  const closes = !WORD.test(after) && !SPACE.test(before) && !OPENING.test(before)
  if (char === '*') return { length, opens, closes }
  const blank = length > 3
  const quoted = QUOTATION.test(after) && !SPACE.test(before)
  return {
    length,
    opens: opens && !blank && !quoted && !DASH.test(after),
    closes: closes && !blank && !DIGIT.test(before),
  }
}

/** Where the emphasis opened before `from` closes; -1 when it does not. */
function closing(text: string, from: number, mark: string): number {
  const char = mark.charAt(0)
  let at = from
  while (at < text.length) {
    if (text[at] === '\\') {
      at += 2
      continue
    }
    if (text[at] !== char) {
      at += 1
      continue
    }
    const { length, closes } = marksAt(text, at)
    // The inner mark of ***both*** closes first.
    const end = at + length - mark.length
    const fits = mark.length === 2 ? length >= 2 : length !== 2
    if (fits && closes && end > from) return end
    at += length
  }
  return -1
}

function inline(text: string, options: MarkdownOptions): Inline[] {
  const out: Inline[] = []
  let plain = ''
  // The marks nothing closes from here on: not looked for again.
  const unclosed = new Set<string>()
  const push = (node: VNode): void => {
    if (plain) out.push(plain)
    plain = ''
    out.push(node)
  }
  let at = 0
  while (at < text.length) {
    const char = text.charAt(at)
    const next = text.charAt(at + 1)
    if (char === '\\' && next === '\n') {
      push(h('br'))
      at += 2
    } else if (char === '\\' && PUNCTUATION.test(next)) {
      plain += next
      at += 2
    } else if (char === '\n') {
      if (plain.endsWith('  ')) {
        plain = plain.trimEnd()
        push(h('br'))
      } else plain = `${plain.trimEnd()} `
      at += 1
    } else if (char === '[') {
      LINK.lastIndex = at
      const [whole, label = '', url = ''] = LINK.exec(text) ?? []
      if (whole === undefined) {
        plain += char
        at += 1
        continue
      }
      const words = inline(label, options)
      push(
        ALLOWED_URL.test(url)
          ? link(url, words, options)
          : h('span', [...words, printed(url, label)]),
      )
      at += whole.length
    } else if (char === '*' || char === '_') {
      const { length, opens } = marksAt(text, at)
      if (!opens) {
        plain += char.repeat(length)
        at += length
        continue
      }
      const mark = length > 1 ? char + char : char
      const from = at + mark.length
      const end = unclosed.has(mark) ? -1 : closing(text, from, mark)
      if (end < 0) {
        unclosed.add(mark)
        plain += mark
        at = from
      } else {
        push(h(mark.length === 2 ? 'strong' : 'em', inline(text.slice(from, end), options)))
        at = end + mark.length
      }
    } else {
      plain += char
      at += 1
    }
  }
  if (plain) out.push(plain)
  return out
}

/** The address of a link that does not open, unless its words already say it. */
function printed(url: string, label: string): string {
  if (!PRINTED_URL.test(url)) return ''
  const address = url.replace(/^tel:/i, '')
  const bare = (value: string): string => value.replace(/^http:\/\/|\/$|[\s()-]/gi, '')
  return bare(label).includes(bare(address)) ? '' : ` (${address})`
}

function link(url: string, words: Inline[], { openLink }: MarkdownOptions): VNode {
  // mailto: is the browser's own: the host's door takes web addresses.
  if (/^mailto:/i.test(url)) return h('a', { href: url }, words)
  return h(
    'a',
    {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      onClick: (event: MouseEvent) => {
        event.preventDefault()
        openLink(url)
      },
    },
    words,
  )
}

/** The items of the list that starts at `lines[start]`, and the line after it. */
function list(lines: string[], start: number, options: MarkdownOptions): [VNode, number] {
  const first = ITEM.exec(lines[start] ?? '')
  const base = first?.[1]?.length ?? 0
  const ordered = first?.[3] !== undefined
  const items: VNode[] = []
  let at = start
  while (at < lines.length) {
    const item = ITEM.exec(lines[at] ?? '')
    if (!item || indentOf(lines[at] ?? '') >= base + 2) break
    if ((item[3] !== undefined) !== ordered || RULE.test(lines[at] ?? '')) break
    const own = [item[4] ?? '']
    at += 1
    while (at < lines.length) {
      const line = lines[at] ?? ''
      if (line.trim() === '') {
        // A gap belongs to the item only when the item goes on after it.
        const after = lines.slice(at).find((l) => l.trim() !== '')
        if (after === undefined || indentOf(after) < base + 2) break
        own.push('')
      } else if (indentOf(line) >= base + 2) {
        // The text of "10. " stands four in, a nested list often only two.
        own.push(line.slice(Math.min(indentOf(line), base + (item[2] ?? '').length + 1)))
      } else if (own[own.length - 1] !== '' && !ITEM.test(line) && !interrupts(line)) {
        own.push(line)
      } else break
      at += 1
    }
    const content = blocks(own, options)
    const paragraphs = content.filter((node) => node.type === 'p').length
    items.push(
      h(
        'li',
        ordered ? { value: Number(item[3]) } : null,
        // One paragraph is the item's own line, not a block inside it.
        paragraphs === 1
          ? content.flatMap((node) => (node.type === 'p' ? (node.children as Inline[]) : [node]))
          : content,
      ),
    )
    // The gap between two items of one list.
    let next = at
    while (next < lines.length && (lines[next] ?? '').trim() === '') next += 1
    if (next > at && ITEM.test(lines[next] ?? '')) at = next
  }
  return [h(ordered ? 'ol' : 'ul', items), at]
}

function blocks(lines: string[], options: MarkdownOptions): VNode[] {
  const out: VNode[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at] ?? ''
    const heading = HEADING.exec(line)
    if (line.trim() === '') {
      at += 1
    } else if (heading) {
      const [, marks = '', words = ''] = heading
      // The page's own title is the h1.
      out.push(h(`h${Math.max(2, marks.length)}`, inline(words, options)))
      at += 1
    } else if (RULE.test(line)) {
      out.push(h('hr'))
      at += 1
    } else if (QUOTE.test(line)) {
      const quoted: string[] = []
      for (; QUOTE.test(lines[at] ?? ''); at += 1) quoted.push((lines[at] ?? '').replace(QUOTE, ''))
      out.push(h('blockquote', blocks(quoted, options)))
    } else if (ITEM.test(line)) {
      const [node, after] = list(lines, at, options)
      out.push(node)
      at = after
    } else {
      const words = [line.trimStart()]
      for (at += 1; at < lines.length; at += 1) {
        const more = lines[at] ?? ''
        if (more.trim() === '' || interrupts(more)) break
        words.push(more.trimStart())
      }
      out.push(h('p', inline(words.join('\n').trimEnd(), options)))
    }
  }
  return out
}

/**
 * The nodes of a Markdown text, for a render function.
 *
 * @param source - The whole text of the document.
 * @param options - What the page brings: how a link opens, the title it shows.
 */
export function renderMarkdown(source: string, options: MarkdownOptions): VNode[] {
  const lines = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
  const first = lines.findIndex((line) => line.trim() !== '')
  const [, marks, words] = HEADING.exec(lines[first] ?? '') ?? []
  const repeated = marks === '#' && words?.trim() === options.title?.trim()
  return blocks(repeated ? lines.slice(first + 1) : lines, options)
}
