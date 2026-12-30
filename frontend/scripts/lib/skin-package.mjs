// =============================================================================
// VELO Frontend -- the skin package engine (FE-131, tz-whitelabel §3.2)
// =============================================================================
// ONE module reads a skin package of the deploy machine's format and turns it
// into what the build needs; validate-skin.mjs, platform/skin.ts (the vite
// config), apply-skin, build-matrix and instance-checklist all go through it,
// so the check and the CSS can never disagree (contract 3 rule 10: "the
// converter into CSS variables is the product's engine").
//
// THE PACKAGE (contract "2.x" of the VELO skin slot; primer guide §4.4):
//
//   primer-package.yaml          block form: `schema: 1`, `contract: "2.2"` --
//                                the contract is a quoted POINT "X.Y" (a range
//                                lives only in the product's packages.skin)
//   tokens/<name>.tokens.json    W3C DTCG. Token paths are the paths of
//                                frontend/tokens.json: velo.<a>.<b> is
//                                --velo-<a>-<b>, bare.font-body is --font-body
//                                (the ONE bare token a skin may set). A path
//                                the product does not know is refused -- a
//                                typo would theme nothing.
//   tokens/brand.tokens.json     (by convention) carries the brand record in
//                                the root $extensions["velo-skin"]:
//                                displayName, shortName, themeColor,
//                                backgroundColor, fonts? -- the generation-1
//                                brand.json, moved into the package's only
//                                data carrier -- and, since contract "2.1",
//                                contrastExceptions?: the text/surface pairs
//                                the package knowingly keeps under the
//                                contrast floor, each with its reason
//                                (validate-skin warns instead of failing);
//                                since contract "2.2", supportEmail?: the
//                                brand's support address (the support
//                                screens' mailto; absent = no such line) --
//                                and, since contract "2.2" (FE-261),
//                                supportMark?: "logo" (default) | "icon" --
//                                what the support conversation's mark shows
//                                (the logo set, or the brand's favicon.svg)
//                                -- and, since contract "2.6" (FE-303),
//                                layouts?: { <screen family>: "classic" |
//                                "alt" } -- which of the built-in layout
//                                modes a family of screens draws (absent =
//                                "classic" everywhere; see LAYOUT_FAMILIES)
//   assets/<name>.svg|png        the fixed generation-1 asset names: the
//                                app icons always; the logo set (mandala
//                                rings, wordmarks, logo-white) whole or not
//                                at all -- without it the app shows the
//                                brand's favicon.svg in the logo places
//                                (contract "2.1", FE-230)
//   assets/mood/<key>.svg        the mood icon set (contract "2.3", FE-273):
//                                bad, low, neutral, good, fire -- whole or
//                                not at all; without it the app draws the
//                                core faces. A closed SVG subset, read by
//                                parseMoodSvg() below and drawn inline
//   assets/direction/            the default direction icon (contract "2.12",
//                                FE-381): default.svg draws a direction that
//                                has no artwork of its own, default-small.svg
//                                (optional) is its drawing for text-high
//                                places. The mood set's SVG subset, one color:
//                                no id, so no gradient
//   assets/bg/, assets/onboarding/   optional, replace the public/ ones
//   assets/fonts/<name>.woff2    self-hosted webfonts (no external request
//                                from a package -- tz-whitelabel §7)
//   README.md, LICENSE           read past
//
// Nothing else: any other file, a symlink, an executable file is refused
// (the same rule as primer-blank's package.js -- a package is data).
//
// Token values (the package is UNTRUSTED data -- it must not be able to
// smuggle CSS or a request into the build): a string is a CSS value of a
// closed alphabet -- letters, digits, spaces, # % . , ( ) + - * / -- with
// only the functions the golden tokens use (var, color-mix, rgb/rgba,
// hsl/hsla, cubic-bezier, calc/min/max/clamp): no quotes, no backslash, no
// comment, no url()/image-set(). A DTCG reference "{velo.primary}" becomes
// var(--velo-primary); bare.font-body is a family list (a list, or the CSS
// string form) whose every name is checked; a number is written as is.
//
// Assets: the content rules of the machine's package.js for SVG (no script,
// event handler, javascript:, foreignObject, embedded document, DOCTYPE /
// ENTITY, link or url() out of the file), tightened (SVG_FORBIDDEN below) --
// the files land on the app's origin; fonts, JPEG and WebP by signature.
// Object DTCG values ({colorSpace, components}, {value, unit}) are not
// read yet -- a value is a CSS string, a reference, a number or a family list. The SIZE limits are this product's own (the golden logo is 330 KB,
// the background 804x1748): SVG <= 512 KiB, PNG <= 4 MiB and <= 4096 px.
//
// Pure Node (fs/path), no dependencies: the vite config and the scripts load
// it as is; skin-package.d.mts types it for platform/skin.ts.
// =============================================================================

import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** The major of the skin contract this product reads (`>=2,<3`). Major 2 =
 *  token generation 2 (FE-150): 27 token names gone (variables.css, the
 *  GENERATION 2 section), so a 1.x package is refused rather than half-read. */
export const SKIN_CONTRACT_MAJOR = 2
/** The contract a package written by this product's tools declares.
 *  2.1 (FE-230): the brand record may carry contrastExceptions.
 *  2.2 (FE-251): the brand record may carry supportEmail.
 *      2.2 (FE-261): ... and supportMark (one minor, two fields).
 *  2.3 (FE-273): the package may carry the mood icon set (assets/mood/).
 *  2.4 (FE-278): the package may set the weight tokens velo.fw.*.
 *  2.5 (FE-298, FE-299): the package may set velo.fw.label, velo.lh.tight
 *      and velo.gap.10.
 *  2.6 (FE-303): the brand record may carry `layouts` (a layout mode per family
 *      of screens).
 *  2.7 (FE-346): the package may set velo.tg.bg.keyboard (the colour under the
 *      open keyboard).
 *  2.8 (FE-376): the package may set velo.fw.body, velo.lh.control, velo.fs.15,
 *      velo.fs.17, velo.dashboard.action.fs and velo.badge.padding.y.
 *  2.9 (FE-244): the package may set velo.text.on.tint.secondary (secondary
 *      text on the light-blue tint).
 *  2.10 (FE-494, FE-495): the package may set velo.menu.border and
 *      velo.menu.danger (the frame and the destructive commands of the menu).
 *  2.11 (FE-496 to FE-502): the package may set seven colors of DSGN-19:
 *      velo.secondary.text.70, velo.feedback.danger.text, velo.diary.input.bg,
 *      velo.checkin.done.bg, velo.checkin.done.text, velo.practice.checkins.bg
 *      and velo.friend.badge.bg.
 *  2.12 (FE-381): the package may carry the default direction icon
 *      (assets/direction/).
 *  2.13 (FE-558): the package may set velo.button.secondary.text (the label of
 *      the light button). */
export const SKIN_CONTRACT = '2.13'
/** Optional brand-record fields and the first minor of contract 2 that
 *  knows each: a reader of an older minor refuses the field as unknown, so
 *  a package that carries it must declare that minor or later. */
const BRAND_FIELD_MINORS = [
  { field: 'contrastExceptions', minor: 1 }, // FE-230
  { field: 'supportEmail', minor: 2 }, // FE-251
  { field: 'supportMark', minor: 2 }, // FE-261
  { field: 'layouts', minor: 6 }, // FE-303
]
/** Token groups a package may set only from a given minor of contract 2: a
 *  reader of an older minor refuses the token as unknown ("not a token of
 *  the product"), so the package that sets one must declare that minor. */
const TOKEN_MINORS = [
  { prefix: 'velo.fw.', minor: 4 }, // FE-278: weight tokens
  { prefix: 'velo.fw.label', minor: 5 }, // FE-298: badge and label weight
  { prefix: 'velo.lh.', minor: 5 }, // FE-298: line height of the text roles
  { prefix: 'velo.gap.10', minor: 5 }, // FE-299: the item gap of the grid
  { prefix: 'velo.tg.bg.keyboard', minor: 7 }, // FE-346: the surface under the keyboard
  { prefix: 'velo.fw.body', minor: 8 }, // FE-376: body and caption role weight
  { prefix: 'velo.lh.control', minor: 8 }, // FE-376: line height of buttons and badges
  { prefix: 'velo.fs.15', minor: 8 }, // FE-376: the Button role step
  { prefix: 'velo.fs.17', minor: 8 }, // FE-376: the Card title role step
  { prefix: 'velo.dashboard.action.fs', minor: 8 }, // FE-376: the dashboards' action label
  { prefix: 'velo.badge.padding.y', minor: 8 }, // FE-376: the badge's top and bottom padding
  { prefix: 'velo.text.on.tint', minor: 9 }, // FE-244: secondary text on the light-blue tint
  { prefix: 'velo.menu.', minor: 10 }, // FE-494, FE-495: the menu's border and danger color
  { prefix: 'velo.secondary.text.70', minor: 11 }, // FE-496: secondary text of the profile
  { prefix: 'velo.feedback.danger.text', minor: 11 }, // FE-497: text of the danger notices
  { prefix: 'velo.diary.input.bg', minor: 11 }, // FE-498: fill of the input fields
  { prefix: 'velo.checkin.done.', minor: 11 }, // FE-499, FE-500: the Done status of a check-in
  { prefix: 'velo.practice.checkins.bg', minor: 11 }, // FE-501: the Check-ins button
  { prefix: 'velo.friend.badge.bg', minor: 11 }, // FE-502: the "Friend" badge
  { prefix: 'velo.button.secondary.text', minor: 13 }, // FE-558: the light button's label
]
/** The custom property that holds the weight of headings, header titles and
 *  buttons (FE-278): the one place to choose medium or bold. */
const HEADING_WEIGHT_PROPERTY = '--velo-fw-heading'

/** The number a custom property comes to: a literal, or `var(--other)` of
 *  another property (the package's overrides over the golden values).
 *  @param {Map<string, string>} values
 *  @param {string} name
 *  @param {number} [depth]
 *  @returns {number | null} */
function resolveNumber(values, name, depth = 0) {
  if (depth > 8) return null
  const raw = (values.get(name) ?? '').trim()
  const ref = raw.match(/^var\(\s*(--[A-Za-z0-9-]+)\s*\)$/)
  if (ref) return resolveNumber(values, ref[1], depth + 1)
  return /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : null
}

/** The numeric `normal` face the browser picks for `weight`: the exact one,
 *  else (CSS font matching, simplified) the nearest heavier face from 500 up,
 *  the nearest lighter one below that, and the other side if there is none.
 *  @param {Array<{ weight: number | string, style: string }>} fonts
 *  @param {number} weight */
function faceFor(fonts, weight) {
  const faces = fonts
    .filter((font) => font.style === 'normal' && typeof font.weight === 'number')
    .sort((a, b) => Number(a.weight) - Number(b.weight))
  const exact = faces.find((font) => font.weight === weight)
  if (exact) return exact
  const heavier = faces.find((font) => Number(font.weight) > weight)
  const lighter = [...faces].reverse().find((font) => Number(font.weight) < weight)
  return weight >= 500 ? (heavier ?? lighter) : (lighter ?? heavier)
}

/** The faces of a package the page preloads (FE-278): Regular (400) and the
 *  face of headings and buttons (`headingWeight`, the one token to move them
 *  between Medium and Bold). The other faces load on demand through their
 *  @font-face rule, when text of that weight is drawn. A package without such
 *  a face (a single variable font, "200 800") preloads its first file. The ONE
 *  rule: the build's index.html (platform/passport-html.ts) and the matrix
 *  check (scripts/build-matrix.mjs) both read it from here.
 *  @param {Array<{ weight: number | string, style: string }>} fonts
 *  @param {number | null} headingWeight */
export function preloadedFonts(fonts, headingWeight) {
  const found = [400, headingWeight].flatMap((weight) => {
    const face = weight === null ? undefined : faceFor(fonts, weight)
    return face ? [face] : []
  })
  const unique = found.filter((face, at) => found.indexOf(face) === at)
  return unique.length > 0 ? unique : fonts.slice(0, 1)
}

/** supportMark values: the logo set (the default) or the brand's app icon. */
export const SUPPORT_MARKS = ['logo', 'icon']
/**
 * The families of screens whose layout a skin may choose (brand record
 * `layouts`, contract 2.6, FE-303), and the layout modes a family may take.
 * A mode is a built-in layout of the core: a skin cannot change markup, it
 * only picks one of two layouts that both ship in the core. `classic` is the
 * layout every screen had before the field existed (the core and the gold
 * skin); an absent field or family reads as `classic`. The mode `alt` is the
 * alternative layout under a NEUTRAL name: no brand name lives in the core. A new family is added
 * here and in src/platform/layout.ts (a test pins the two lists together).
 */
export const LAYOUT_FAMILIES = ['diary', 'analytics', 'checkin']
export const LAYOUT_MODES = ['classic', 'alt']
/** A support address: a plain local part, a domain with a dot. A closed
 *  alphabet: it lands in a mailto: href, so no `?` or `%` (a query or an
 *  escape), no spaces, quotes or markup. 254 is the SMTP path limit. */
const SUPPORT_EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
const SUPPORT_EMAIL_MAX = 254
/** A contrast exception's reason: plain text, one or two sentences. */
const REASON_MAX = 300
/** A token path of a contrast exception: dot-separated token names. */
const TOKEN_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/
/** The display name of the build WITHOUT a skin package (FE-231): the core
 *  carries no brand, so the name is a neutral word. Every brand name lives
 *  in its package's brand record (displayName/shortName). Shared by the
 *  build (platform/skin.ts CORE_SKIN) and the checks (build-matrix,
 *  instance-checklist), so the three cannot drift. */
export const CORE_DISPLAY_NAME = 'App'
/** The header color of the build without a skin package (FE-230): the
 *  index.html theme-color and the manifest theme_color. Shared like
 *  CORE_DISPLAY_NAME. The client keeps its own mirror (--velo-tg-header in
 *  variables.css, the fallback in platform/telegram.ts): this module reads
 *  node:fs and never reaches the bundle. */
export const CORE_THEME_COLOR = '#4c4c4c'
export const MANIFEST = 'primer-package.yaml'
/** The $extensions key of the brand record. */
export const BRAND_EXTENSION = 'velo-skin'

/** Mandatory assets, by their file name under assets/: the app icons. */
export const MANDATORY_ASSETS = [
  'favicon.svg',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon-180.png',
]
/** The logo set: a package ships all of it or none (contract 2.1, FE-230).
 *  None = the app shows the brand's favicon.svg where the logo goes. */
export const LOGO_ASSETS = [
  'mandala-white.png',
  'mandala-blue.png',
  'velo-word-filled.svg',
  'velo-word-blue.svg',
  'logo-white.svg',
]
/** Every fixed asset name the build spills onto /icons/. */
export const SKIN_ASSETS = [...MANDATORY_ASSETS, ...LOGO_ASSETS]
/** The /icons/ files of the PWA shell precache (vite.config.ts): the app
 *  icons and the splash logo layers (LoadingView). */
export const PRECACHED_ICONS = [
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon-180.png',
  'favicon.svg',
  'mandala-white.png',
  'velo-word-filled.svg',
]
/** The first minor of contract 2 that lets a package leave the logo set out. */
const OPTIONAL_LOGO_MINOR = 1

/** The minor of a contract point: "2.3" -> 3. The one reading of it -- every
 *  "needs contract 2.N or later" rule goes through here.
 *  @param {string} contract
 *  @returns {number} */
function contractMinor(contract) {
  return Number(contract.split('.')[1])
}

/** Does the package (its file list) ship the logo set? */
export function shipsLogo(files) {
  return LOGO_ASSETS.every((asset) => files.includes(`assets/${asset}`))
}
/** Optional asset directories: each replaces the public/ one of its name. */
export const ASSET_DIRS = ['bg', 'onboarding']

// -- the mood icon set (contract 2.3, FE-273) -------------------------------------
/** The five mood keys, worst to best: the file names of the set
 *  (assets/mood/<key>.svg). The same list as MoodScaleKey in
 *  utils/moodScale.ts; this module reads node:fs and never reaches the
 *  bundle, so it cannot import it -- skin-package.test.ts pins the two. */
export const MOOD_KEYS = ['bad', 'low', 'neutral', 'good', 'fire']
/** The first minor of contract 2 that knows the mood icon set. */
const MOOD_ICONS_MINOR = 3
/** One icon, in bytes: the trees travel in a JS chunk, so a cap tighter than
 *  the generic SVG one (the Goodo icons are 27 to 39 KB each, 160 KB the set). */
const MOOD_SVG_MAX_BYTES = 128 * 1024
const MOOD_MAX_ELEMENTS = 2000
const MOOD_MAX_DEPTH = 8

// -- the default direction icon (contract 2.12, FE-381) ----------------------------
/** The file names under assets/direction/: `default` draws every direction
 *  without artwork of its own, `default-small` is the same sign redrawn for a
 *  text-high place, where the detail of `default` runs together. */
const DIRECTION_ICON_NAMES = ['default', 'default-small']
/** The first minor of contract 2 that knows the direction icon. */
const DIRECTION_ICON_MINOR = 12
/** One file, in bytes: the trees travel with the startup JS, and a one-color
 *  glyph takes a few KB. */
const DIRECTION_SVG_MAX_BYTES = 16 * 1024

/** Does the package (its file list) ship any file of the direction icon?
 *  @param {string[]} files
 *  @returns {boolean} */
export function shipsDirectionIcon(files) {
  return files.some((file) => file.startsWith('assets/direction/'))
}

/** One node of a mood icon tree: the root is the `svg`.
 *  @typedef {{ tag: string, attrs?: Record<string, string>, children?: MoodNode[] }} MoodNode */

/** Does the package (its file list) ship any file of the mood icon set?
 *  @param {string[]} files
 *  @returns {boolean} */
export function shipsMoodIcons(files) {
  return files.some((file) => file.startsWith('assets/mood/'))
}

// The package is data, and a mood icon is DRAWN from its tree by the client
// (no <img>: an image would not inherit currentColor), so the file is read
// through a closed vocabulary instead of being injected as markup. Nothing
// outside the lists below survives into the tree; a file with anything else
// is refused, not trimmed.
const MOOD_ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
])
const MOOD_DRAWN = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon'])
const MOOD_ID = /^[A-Za-z][A-Za-z0-9_.-]*$/
const MOOD_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?%?$/i
/** Path data, a point list, a transform, a viewBox: no quote, colon or brace. */
const MOOD_GEOMETRY = /^[A-Za-z0-9.,+\-\s()]*$/
const MOOD_HEX = '#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})'
const MOOD_URL = '\\(#[A-Za-z][A-Za-z0-9_.-]*\\)'
/** The attributes a mood icon may carry, each with the shape of its value.
 *  @type {Map<string, RegExp>} */
const MOOD_ATTRS = new Map()
/** @param {string[]} names @param {RegExp} shape */
function allow(names, shape) {
  for (const name of names) MOOD_ATTRS.set(name, shape)
}
allow(['d', 'points', 'transform', 'gradientTransform', 'viewBox'], MOOD_GEOMETRY)
allow(
  [
    'x',
    'y',
    'width',
    'height',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'x1',
    'y1',
    'x2',
    'y2',
    'fx',
    'fy',
    'offset',
    'opacity',
    'fill-opacity',
    'stroke-opacity',
    'stop-opacity',
    'stroke-width',
    'stroke-miterlimit',
  ],
  MOOD_NUMBER,
)
// Paint of a shape: nothing, the text color (the ink of the app -- the one the
// core faces draw their lines with) or a gradient of this file. A hex is for
// the stops of a gradient only (the glow); a line in a hex is refused by name
// in parseMoodSvg, so the lines of every skin stay one themable color.
allow(['fill', 'stroke'], new RegExp(`^(none|currentColor|url${MOOD_URL})$`))
allow(['stop-color'], new RegExp(`^(currentColor|${MOOD_HEX})$`))
allow(['clip-path'], new RegExp(`^url${MOOD_URL}$`))
allow(['fill-rule', 'clip-rule'], /^(nonzero|evenodd)$/)
allow(['stroke-linecap'], /^(butt|round|square)$/)
allow(['stroke-linejoin'], /^(miter|round|bevel)$/)
allow(['gradientUnits'], /^(userSpaceOnUse|objectBoundingBox)$/)
allow(['id'], MOOD_ID)
/** A hex color: what a line may NOT be painted with. */
const MOOD_HEX_PAINT = new RegExp(`^${MOOD_HEX}$`)
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const MOOD_TAG =
  /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[^\s=/<>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y

/** A package string quoted and cut for a message (it is data, never raw). */
function quoted(text) {
  const cut = text.length > 24 ? `${text.slice(0, 24)}...` : text
  return JSON.stringify(cut)
}

/**
 * Reads one inline icon file -- a mood icon, or the direction icon (FE-381) --
 * into a tree of the closed vocabulary above.
 *
 * @param {string} text
 * @returns {{ tree: MoodNode } | { error: string }} `{ tree }` -- `{ tag,
 *   attrs?, children? }` nodes, the root an `svg` whose attrs are its viewBox
 *   (a square: the icon's nominal box, the art may run outside it) and `fill`;
 *   its width, height and xmlns are dropped, the client sizes the icon. Or
 *   `{ error }` -- the file is not a well-formed SVG of the vocabulary
 *   (truncated, mismatched tags, text, an element or attribute outside the
 *   lists, a gradient that is not there, nothing drawn, a line painted in a
 *   hex instead of currentColor).
 */
export function parseMoodSvg(text) {
  const src = text
    .replace(/^\uFEFF/, '')
    .replace(/^\s*<\?xml[^>]*\?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  /** @type {MoodNode | null} */
  let root = null
  /** @type {MoodNode[]} */
  const stack = []
  const ids = new Set()
  const refs = new Set()
  let count = 0
  let drawn = 0
  let at = 0
  while (at < src.length) {
    const next = src.indexOf('<', at)
    const gap = src.slice(at, next === -1 ? src.length : next)
    if (gap.trim() !== '') return { error: `text outside tags (${quoted(gap.trim())})` }
    if (next === -1) break
    MOOD_TAG.lastIndex = next
    const m = MOOD_TAG.exec(src)
    if (m === null) return { error: `unreadable markup at ${quoted(src.slice(next, next + 40))}` }
    at = MOOD_TAG.lastIndex
    const [, closing, name, rawAttrs, selfClosing] = m
    if (closing) {
      if (selfClosing || rawAttrs.trim() !== '')
        return { error: `a closing tag </${name}> with content` }
      const top = stack.pop()
      if (top === undefined) return { error: `</${name}> closes nothing` }
      if (top.tag !== name) return { error: `</${name}> closes <${top.tag}>` }
      continue
    }
    if (root !== null && stack.length === 0)
      return { error: `content after the closing </${root.tag}>` }
    if (!MOOD_ELEMENTS.has(name))
      return { error: `the element <${name}> is not allowed (${[...MOOD_ELEMENTS].join(', ')})` }
    if (++count > MOOD_MAX_ELEMENTS) return { error: `more than ${MOOD_MAX_ELEMENTS} elements` }
    if (stack.length >= MOOD_MAX_DEPTH) return { error: `nested deeper than ${MOOD_MAX_DEPTH}` }
    if (root === null && name !== 'svg') return { error: 'not an SVG image' }
    if (root !== null && name === 'svg') return { error: 'a nested <svg>' }
    /** @type {Record<string, string>} */
    const attrs = {}
    for (const [, key, double, single] of rawAttrs.matchAll(
      /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      const value = (double ?? single).trim()
      if (key in attrs) return { error: `<${name}> has ${quoted(key)} twice` }
      if (key === 'xmlns') {
        if (name !== 'svg' || value !== SVG_NAMESPACE)
          return { error: `xmlns must be ${SVG_NAMESPACE} on <svg>` }
        continue
      }
      if ((key === 'fill' || key === 'stroke') && MOOD_HEX_PAINT.test(value))
        return {
          error: `<${name} ${key}=${quoted(value)}>: lines take the ink -- use currentColor (a hex is for a gradient stop)`,
        }
      const shape = MOOD_ATTRS.get(key)
      if (shape === undefined)
        return { error: `<${name}> has the attribute ${quoted(key)}, not allowed` }
      if (!shape.test(value))
        return { error: `<${name} ${key}=${quoted(value)}>: not a value of that attribute` }
      if (key === 'id') {
        if (ids.has(value)) return { error: `the id ${quoted(value)} is declared twice` }
        ids.add(value)
      }
      for (const [, ref] of value.matchAll(/url\(#([^)]+)\)/g)) refs.add(ref)
      attrs[key] = value
    }
    /** @type {MoodNode} */
    const node = { tag: name }
    if (MOOD_DRAWN.has(name)) drawn++
    if (root === null) {
      root = node
    } else {
      // Open: the check on top of the loop refused content after the root.
      const parent = /** @type {MoodNode} */ (stack[stack.length - 1])
      parent.children = parent.children ?? []
      parent.children.push(node)
    }
    if (name === 'svg') {
      // The client sizes the icon: width and height are not read.
      delete attrs.width
      delete attrs.height
    }
    if (Object.keys(attrs).length > 0) node.attrs = attrs
    if (!selfClosing) stack.push(node)
  }
  if (stack.length > 0) return { error: `<${stack[stack.length - 1].tag}> is never closed` }
  if (root === null) return { error: 'not an SVG image' }
  const box = (root.attrs?.viewBox ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0)
    return { error: 'the root <svg> needs a viewBox of four numbers, width and height above 0' }
  if (Math.abs(box[2] - box[3]) > 0.01 * Math.max(box[2], box[3]))
    return { error: `the viewBox ${box[2]} x ${box[3]} is not a square` }
  for (const ref of refs)
    if (!ids.has(ref)) return { error: `url(#${ref}) points at no element of the file` }
  if (drawn === 0) return { error: 'draws nothing' }
  return { tree: root }
}

const ALLOWED_FILES = [
  /^primer-package\.yaml$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^tokens\/[a-z0-9-]+\.tokens\.json$/,
  /^assets\/[a-z0-9-]+\.(svg|png)$/,
  /^assets\/(bg|onboarding)\/[a-z0-9-]+\.(svg|png|jpg|webp)$/,
  /^assets\/mood\/(bad|low|neutral|good|fire)\.svg$/,
  /^assets\/direction\/(default|default-small)\.svg$/,
  /^assets\/fonts\/[a-z0-9-]+\.woff2$/,
]
const MAX_FILES = 256
/** Read past silently: OS litter in a local working copy, never shipped
 *  (apply-skin and the copy into dist skip them as well). */
export const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const SVG_MAX_BYTES = 512 * 1024
const PNG_MAX_BYTES = 4 * 1024 * 1024
const PNG_MAX_SIDE = 4096
const JSON_MAX_BYTES = 256 * 1024
const FONT_MAX_BYTES = 2 * 1024 * 1024
// The machine's rules, tightened after review: a namespace prefix (<x:script>)
// or an entity (&#106;avascript:) must not slip past a name match, so the
// whole family is refused -- prefixed elements, numeric entities, <style>
// and style="" (CSS escapes, image-set()), animation (it can rewrite href),
// src="" attributes. The golden SVGs use none of them.
/** @type {Array<[RegExp, string]>} */
const SVG_FORBIDDEN = [
  [/<[A-Za-z_][\w.-]*:/, 'a namespace-prefixed element'],
  // CSS escapes (u\72 l( in a presentation attribute) -- the golden SVGs
  // carry no backslash at all
  [/\\/, 'a backslash (CSS escape)'],
  // any processing instruction but the XML declaration (xml-stylesheet ->
  // XSLT), and the XSLT namespace itself
  [/<\?(?!xml\s)/i, 'a processing instruction'],
  [/XSL\/Transform/i, 'an XSLT namespace'],
  [/&#/, 'a numeric character reference'],
  [/<style/i, 'a <style> element'],
  [/[\s/"']style\s*=/i, 'a style attribute'],
  [/<(animate|animateMotion|animateTransform|set)\b/i, 'an animation element'],
  [/[\s/"']src\s*=/i, 'a src attribute'],
  [/<script/i, 'a script'],
  [/[\s/"']on[a-z]+\s*=/i, 'an event handler'],
  [/javascript:/i, 'a javascript: address'],
  [/<foreignObject/i, 'foreignObject'],
  [/<(iframe|embed|object)/i, 'an embedded document'],
  [/<!(DOCTYPE|ENTITY)/i, 'a DOCTYPE or ENTITY'],
  [/href\s*=\s*["']?\s*[^#"'\s]/i, 'a link out of the file'],
  [/url\(\s*["']?\s*[^#"'\s)]/i, 'a url() out of the file'],
  [/@import/i, 'an @import'],
]
const PNG_MAGIC = '89504e470d0a1a0a'
/** The closed alphabet of a token value, and the functions it may call. */
const VALUE_CHARS = /^[A-Za-z0-9 \t\n#%.,()+*/-]+$/
const VALUE_FUNCTIONS = new Set([
  'var',
  'color-mix',
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'cubic-bezier',
  'calc',
  'min',
  'max',
  'clamp',
])
/** A font family name -- the same rule for brand.fonts and bare.font-body. */
const FAMILY = /^[A-Za-z0-9 ._-]+$/
/** initial/inherit/... in a family list invalidate font-family: var(--font-body). */
const CSS_WIDE_KEYWORDS = new Set([
  'initial',
  'inherit',
  'unset',
  'revert',
  'revert-layer',
  'default',
])
/** A display text: no markup, no control characters (it lands in HTML). */
// eslint-disable-next-line no-control-regex -- matching control characters IS the check
const UNSAFE_TEXT = /[<>&"\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/
const NAME = /^[A-Za-z0-9_-]+$/
const REFERENCE = /^\{([^{}]+)\}$/
const TOKEN_KEYS = new Set(['$value', '$type', '$description', '$extensions', '$deprecated'])
const GROUP_KEYS = new Set(['$type', '$description', '$extensions', '$deprecated'])
/** The token paths a skin may set: every velo.* token, and --font-body. */
const BARE_ALLOWED = new Set(['bare.font-body'])
const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
])

// -- the product's token map --------------------------------------------------

/** path ("velo.text.primary") -> { cssName, order, value } of the golden
 *  tokens.json -- the names a package may theme, and their cascade order. */
export function goldenTokenMap(tokensDoc) {
  const map = new Map()
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('$') || !value || typeof value !== 'object') continue
      const here = path.concat(key)
      if ('$value' in value) {
        const p = value.$extensions?.pridem ?? {}
        if (p.cssName && p.overrides === undefined)
          map.set(here.join('.'), {
            cssName: p.cssName,
            order: p.order,
            value: String(value.$value).trim(),
          })
      }
      walk(value, here)
    }
  }
  walk(tokensDoc.root, [])
  return map
}

/** The golden tokens.json of this frontend. */
export function readGoldenTokens(frontendDir) {
  return JSON.parse(readFileSync(join(frontendDir, 'tokens.json'), 'utf8'))
}

/** May a skin set this golden path? velo.* and the bare --font-body only. */
export function skinnable(path) {
  return path.startsWith('velo.') || BARE_ALLOWED.has(path)
}

// -- files ---------------------------------------------------------------------

function listFiles(dir, problems) {
  const files = []
  const walk = (rel) => {
    const abs = rel ? join(dir, rel) : dir
    for (const entry of readdirSync(abs).sort()) {
      if (entry === '.git' && !rel) continue // a checkout of the package repo
      if (IGNORED_FILES.has(entry)) continue
      const relPath = rel ? `${rel}/${entry}` : entry
      const stat = lstatSync(join(dir, relPath))
      if (stat.isSymbolicLink()) {
        problems.push(`${relPath}: a symlink -- a package carries plain files only`)
      } else if (stat.isDirectory()) {
        walk(relPath)
      } else if (files.length >= MAX_FILES) {
        problems.push(`more than ${MAX_FILES} files -- not a skin package`)
        return
      } else {
        if (stat.mode & 0o111) problems.push(`${relPath}: executable -- a package carries no code`)
        if (!ALLOWED_FILES.some((re) => re.test(relPath)))
          problems.push(
            `${relPath}: not a file of the skin format (primer-package.yaml, tokens/*.tokens.json, assets/...)`,
          )
        files.push(relPath)
      }
    }
  }
  walk('')
  return files
}

/** primer-package.yaml, block form: `key: value` lines, `#` comments. */
export function parseManifest(text) {
  /** @type {Record<string, string>} */
  const out = {}
  // A BOM (a Windows editor) and CRLF line ends are not content.
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw
      .replace(/\s+#.*$/, '')
      .replace(/^#.*$/, '')
      .trimEnd()
    if (line.trim() === '') continue
    const m = line.match(/^([a-z_]+):\s*(.*)$/)
    if (!m) return { error: `cannot read the line "${raw.trim()}" (block form: key: value)` }
    out[m[1]] = m[2].trim()
  }
  return { fields: out }
}

function checkManifest(dir, problems) {
  const path = join(dir, MANIFEST)
  if (!existsSync(path)) {
    problems.push(`${MANIFEST}: missing -- not a skin package`)
    return null
  }
  const parsed = parseManifest(readFileSync(path, 'utf8'))
  if (parsed.error) {
    problems.push(`${MANIFEST}: ${parsed.error}`)
    return null
  }
  const { schema, contract } = parsed.fields ?? {}
  if (schema !== '1') problems.push(`${MANIFEST}: schema must be 1, got ${schema ?? 'nothing'}`)
  const point = String(contract ?? '').match(/^"(\d+)\.(\d+)"$/)
  if (!point) {
    problems.push(
      `${MANIFEST}: contract must be a quoted point "X.Y" (a range belongs to the product's slot), got ${contract ?? 'nothing'}`,
    )
    return null
  }
  if (Number(point[1]) !== SKIN_CONTRACT_MAJOR)
    problems.push(
      `${MANIFEST}: contract "${point[1]}.${point[2]}" -- this product reads contract ${SKIN_CONTRACT_MAJOR}.x`,
    )
  return `${point[1]}.${point[2]}`
}

// -- tokens ----------------------------------------------------------------------

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Walks one DTCG document into `tokens` (path -> { file, token }). */
function collect(node, file, path, tokens, problems) {
  for (const [key, value] of Object.entries(node)) {
    const where = `${file}: ${path.concat(key).join('.') || '(root)'}`
    if (key.startsWith('$')) {
      if (!GROUP_KEYS.has(key)) problems.push(`${where}: unknown DTCG key ${key}`)
      continue
    }
    if (!NAME.test(key)) {
      problems.push(`${where}: a name is letters, digits, _ and -`)
      continue
    }
    if (!isObject(value)) {
      problems.push(`${where}: a token or a group must be an object`)
      continue
    }
    const here = path.concat(key)
    if ('$value' in value) {
      for (const k of Object.keys(value))
        if (k.startsWith('$') && !TOKEN_KEYS.has(k))
          problems.push(`${where}: unknown DTCG key ${k}`)
      const id = here.join('.')
      if (tokens.has(id)) problems.push(`${where}: declared twice (also in ${tokens.get(id).file})`)
      else tokens.set(id, { file, token: value })
    }
    // A golden token may also be a group (velo.primary and velo.primary.dark).
    const children = Object.fromEntries(Object.entries(value).filter(([k]) => !k.startsWith('$')))
    collect(children, file, here, tokens, problems)
  }
}

/** A family list -> CSS, or { error }. Every name must be a plain family
 *  name: a quote, a backslash or a newline inside one would end the string
 *  early and let the rest of the value become CSS rules. */
function familyList(list) {
  const names = []
  for (const raw of list) {
    const name = String(raw)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
    if (!FAMILY.test(name)) return { error: `font family "${raw}" is not a plain family name` }
    if (CSS_WIDE_KEYWORDS.has(name.toLowerCase()))
      return { error: `"${name}" is a CSS-wide keyword, not a font family` }
    names.push(GENERIC_FAMILIES.has(name) || /^[A-Za-z-]+$/.test(name) ? name : `'${name}'`)
  }
  return { css: names.join(', ') }
}

/** A CSS value string of the closed alphabet, or the reason it is refused. */
function safeValue(value) {
  if (!VALUE_CHARS.test(value))
    return 'only letters, digits, spaces and # % . , ( ) + - * / -- no quotes, backslashes, ; { } < >'
  if (value.includes('/*') || value.includes('*/')) return 'no CSS comments'
  for (const [, fn] of value.matchAll(/([A-Za-z-]+)\s*\(/g))
    if (!VALUE_FUNCTIONS.has(fn.toLowerCase()))
      return `the function ${fn}() is not allowed (${[...VALUE_FUNCTIONS].join(', ')})`
  if ((value.match(/\(/g) ?? []).length !== (value.match(/\)/g) ?? []).length)
    return 'unbalanced parentheses'
  return null
}

/** A DTCG $value -> CSS text, or { error }. */
function cssValue(value, golden, path) {
  if (path === 'bare.font-body') {
    if (typeof value === 'string') return familyList(value.split(','))
    if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string'))
      return familyList(value)
    return { error: 'bare.font-body is a family list (a list of names, or "A, B, sans-serif")' }
  }
  if (typeof value === 'string') {
    const ref = value.trim().match(REFERENCE)
    if (ref) {
      const target = golden.get(ref[1])
      if (!target) return { error: `reference {${ref[1]}} names no token of the product` }
      return { css: `var(${target.cssName})` }
    }
    const css = value.trim().replace(/\s+/g, ' ')
    if (css === '') return { error: 'empty value' }
    const refused = safeValue(css)
    if (refused) return { error: `value "${value}": ${refused}` }
    return { css }
  }
  if (typeof value === 'number' && Number.isFinite(value)) return { css: String(value) }
  return {
    error: 'unsupported $value -- a CSS string, a {reference}, a number, or a font family list',
  }
}

// -- brand ---------------------------------------------------------------------------

const HEX6 = /^#[0-9a-fA-F]{6}$/
const FONT_FILE = /^assets\/fonts\/[a-z0-9-]+\.woff2$/

function checkBrand(record, files, problems) {
  const where = `$extensions["${BRAND_EXTENSION}"]`
  if (!isObject(record)) {
    problems.push(`${where}: must be an object`)
    return null
  }
  const str = (key) => typeof record[key] === 'string' && record[key].trim() !== ''
  for (const key of ['displayName', 'shortName']) {
    if (!str(key)) problems.push(`${where}.${key}: must be a non-empty string`)
    else if (UNSAFE_TEXT.test(record[key]))
      problems.push(`${where}.${key}: no < > & " or control characters (it lands in HTML)`)
  }
  if (str('shortName') && record.shortName.trim().length > 12)
    problems.push(`${where}.shortName "${record.shortName}" exceeds 12 chars (PWA convention)`)
  for (const key of ['themeColor', 'backgroundColor'])
    if (!str(key) || !HEX6.test(record[key].trim()))
      problems.push(`${where}.${key}: must be a 6-digit hex color`)
  if (record.fontUrl !== undefined)
    problems.push(
      `${where}.fontUrl: a package makes no external request -- ship the font in assets/fonts/ and list it in "fonts"`,
    )
  const known = new Set([
    'displayName',
    'shortName',
    'themeColor',
    'backgroundColor',
    'fonts',
    'fontUrl',
    'contrastExceptions',
    'supportEmail',
    'supportMark',
    'layouts',
  ])
  for (const key of Object.keys(record))
    if (!known.has(key)) problems.push(`${where}.${key}: unknown field`)
  if (record.supportMark !== undefined && !SUPPORT_MARKS.includes(record.supportMark))
    problems.push(`${where}.supportMark: ${SUPPORT_MARKS.map((m) => `"${m}"`).join(' or ')}`)
  const fonts = []
  if (record.fonts !== undefined) {
    if (!Array.isArray(record.fonts) || record.fonts.length === 0)
      problems.push(`${where}.fonts: must be a non-empty list of { family, file, weight?, style? }`)
    else
      record.fonts.forEach((font, i) => {
        const at = `${where}.fonts[${i}]`
        if (!isObject(font)) return problems.push(`${at}: must be an object`)
        const family = typeof font.family === 'string' ? font.family.trim() : ''
        if (!FAMILY.test(family)) problems.push(`${at}.family: a plain family name`)
        if (typeof font.file !== 'string' || !FONT_FILE.test(font.file))
          problems.push(`${at}.file: a path assets/fonts/<name>.woff2`)
        else if (!files.includes(font.file))
          problems.push(`${at}.file: ${font.file} is not in the package`)
        const weight = font.weight ?? 400
        if (
          !(typeof weight === 'number' && weight >= 1 && weight <= 1000) &&
          !(typeof weight === 'string' && /^\d{1,4} \d{1,4}$/.test(weight))
        )
          problems.push(`${at}.weight: 1..1000 or a variable range "100 900"`)
        const style = font.style ?? 'normal'
        if (style !== 'normal' && style !== 'italic') problems.push(`${at}.style: normal or italic`)
        fonts.push({ family, file: font.file, weight, style })
      })
  }
  return {
    displayName: String(record.displayName ?? '').trim(),
    shortName: String(record.shortName ?? '').trim(),
    themeColor: String(record.themeColor ?? '').trim(),
    backgroundColor: String(record.backgroundColor ?? '').trim(),
    fonts,
    contrastExceptions: checkContrastExceptions(record.contrastExceptions, where, problems),
    supportEmail: checkSupportEmail(record.supportEmail, where, problems),
    // Absent = null (like supportEmail): BRAND_FIELD_MINORS reads a carried
    // field as `!== null`, so a 2.0/2.1 package without it must stay null.
    supportMark: SUPPORT_MARKS.includes(record.supportMark) ? record.supportMark : null,
    layouts: checkLayouts(record.layouts, where, problems),
  }
}

/** layouts (contract 2.6): { <family>: <mode> }, or null when the record has
 *  none -- every family then draws `classic`. Only the valid entries come
 *  back; each refused one is a problem of its own. */
function checkLayouts(value, where, problems) {
  if (value === undefined) return null
  if (!isObject(value)) {
    problems.push(`${where}.layouts: must be an object { <screen family>: <layout mode> }`)
    return null
  }
  const layouts = {}
  for (const [family, mode] of Object.entries(value)) {
    if (!LAYOUT_FAMILIES.includes(family))
      problems.push(
        `${where}.layouts.${family}: unknown screen family (known: ${LAYOUT_FAMILIES.join(', ')})`,
      )
    else if (!LAYOUT_MODES.includes(mode))
      problems.push(`${where}.layouts.${family}: ${LAYOUT_MODES.map((m) => `"${m}"`).join(' or ')}`)
    else layouts[family] = mode
  }
  return layouts
}

/** supportEmail (contract 2.2): the brand's support address, or null when
 *  the record has none -- the app then shows no address at all (FE-251). */
function checkSupportEmail(value, where, problems) {
  if (value === undefined) return null
  const email = typeof value === 'string' ? value.trim() : ''
  if (email.length > SUPPORT_EMAIL_MAX || !SUPPORT_EMAIL.test(email)) {
    problems.push(`${where}.supportEmail: an address like support@example.com`)
    return null
  }
  return email
}

/** contrastExceptions: [{ text, surface, reason }] -- token paths of the
 *  pair and why the package keeps it under the floor. The shape only; that
 *  the paths are product tokens is checked in loadSkinPackage(), whether the
 *  pair is one the gate measures -- in validate-skin. */
function checkContrastExceptions(list, where, problems) {
  if (list === undefined) return []
  const at = `${where}.contrastExceptions`
  if (!Array.isArray(list) || list.length === 0) {
    problems.push(`${at}: must be a non-empty list of { text, surface, reason }`)
    return []
  }
  const out = []
  const pairs = new Set()
  list.forEach((entry, i) => {
    const here = `${at}[${i}]`
    if (!isObject(entry)) return problems.push(`${here}: must be an object`)
    // Package data: a key is quoted, never echoed raw into a build log.
    for (const key of Object.keys(entry))
      if (!['text', 'surface', 'reason'].includes(key))
        problems.push(`${here}: unknown field ${JSON.stringify(key)}`)
    let valid = true
    for (const key of ['text', 'surface'])
      if (typeof entry[key] !== 'string' || !TOKEN_PATH.test(entry[key])) {
        problems.push(`${here}.${key}: a token path, e.g. velo.text.secondary`)
        valid = false
      }
    const reason = typeof entry.reason === 'string' ? entry.reason.trim() : ''
    if (reason === '') problems.push(`${here}.reason: why the pair stays under the floor`)
    else if (reason.length > REASON_MAX)
      problems.push(`${here}.reason: longer than ${REASON_MAX} characters`)
    else if (UNSAFE_TEXT.test(reason))
      problems.push(`${here}.reason: no < > & " or control characters`)
    // Only well-formed paths travel on: later messages print them.
    if (!valid) return
    const pair = `${entry.text} on ${entry.surface}`
    if (pairs.has(pair)) return problems.push(`${here}: ${pair} is declared twice`)
    pairs.add(pair)
    out.push({ text: entry.text, surface: entry.surface, reason })
  })
  return out
}

// -- assets ------------------------------------------------------------------

function checkAsset(dir, file, problems) {
  const path = join(dir, file)
  const size = statSync(path).size
  if (file.endsWith('.svg')) {
    if (size > SVG_MAX_BYTES) return problems.push(`${file}: larger than ${SVG_MAX_BYTES} bytes`)
    const text = readFileSync(path, 'utf8')
    const start = text.replace(/^\uFEFF?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*/, '')
    if (!/^<svg[\s>/]/.test(start)) return problems.push(`${file}: not an SVG image`)
    for (const [re, what] of SVG_FORBIDDEN) if (re.test(text)) problems.push(`${file}: has ${what}`)
  } else if (file.endsWith('.png') || file.endsWith('.jpg') || file.endsWith('.webp')) {
    if (size > PNG_MAX_BYTES) return problems.push(`${file}: larger than ${PNG_MAX_BYTES} bytes`)
    const head = readFileSync(path).subarray(0, 24)
    if (file.endsWith('.jpg')) {
      if (head.subarray(0, 3).toString('hex') !== 'ffd8ff')
        problems.push(`${file}: not a JPEG image`)
      return
    }
    if (file.endsWith('.webp')) {
      if (
        head.subarray(0, 4).toString('latin1') !== 'RIFF' ||
        head.subarray(8, 12).toString('latin1') !== 'WEBP'
      )
        problems.push(`${file}: not a WebP image`)
      return
    }
    if (head.length < 24 || head.subarray(0, 8).toString('hex') !== PNG_MAGIC)
      return problems.push(`${file}: not a PNG image`)
    if (head.readUInt32BE(16) > PNG_MAX_SIDE || head.readUInt32BE(20) > PNG_MAX_SIDE)
      problems.push(`${file}: wider or taller than ${PNG_MAX_SIDE} px`)
  } else if (file.endsWith('.woff2')) {
    if (size > FONT_MAX_BYTES) return problems.push(`${file}: larger than ${FONT_MAX_BYTES} bytes`)
    if (readFileSync(path).subarray(0, 4).toString('latin1') !== 'wOF2')
      problems.push(`${file}: not a WOFF2 font`)
  }
}

/** The mood icon set of the package: the five trees, or null when the
 *  package ships none (the core faces then draw). Whole or not at all, like
 *  the logo set; any file of it needs contract 2.3.
 *  @param {string} dir
 *  @param {string[]} files
 *  @param {string | null} contract
 *  @param {string[]} problems
 *  @returns {Record<string, MoodNode> | null} */
function loadMoodIcons(dir, files, contract, problems) {
  if (!shipsMoodIcons(files)) return null
  if (contract !== null && contractMinor(contract) < MOOD_ICONS_MINOR)
    problems.push(
      `assets/mood/: the mood icon set needs contract "2.${MOOD_ICONS_MINOR}" or later, got "${contract}"`,
    )
  /** @type {Record<string, MoodNode>} */
  const set = {}
  for (const key of MOOD_KEYS) {
    const file = `assets/mood/${key}.svg`
    if (!files.includes(file)) {
      problems.push(
        `${file}: missing -- the mood icon set (${MOOD_KEYS.join(', ')}) ships whole or not at all`,
      )
      continue
    }
    const path = join(dir, file)
    if (statSync(path).size > MOOD_SVG_MAX_BYTES) {
      problems.push(`${file}: larger than ${MOOD_SVG_MAX_BYTES} bytes`)
      continue
    }
    const parsed = parseMoodSvg(readFileSync(path, 'utf8'))
    if ('error' in parsed) problems.push(`${file}: ${parsed.error}`)
    else set[key] = parsed.tree
  }
  return MOOD_KEYS.every((key) => key in set) ? set : null
}

/** Does the tree declare an `id` anywhere (a gradient, a clip path)? */
function hasId(node) {
  return node.attrs?.id !== undefined || (node.children ?? []).some(hasId)
}

/** The default direction icon of the package: the tree of `default` and of
 *  `default-small` (null = one drawing at every size), or null when the package
 *  ships none (the core artwork then draws). `default-small` does not ship
 *  alone, and either file needs contract 2.12.
 *  @param {string} dir
 *  @param {string[]} files
 *  @param {string | null} contract
 *  @param {string[]} problems
 *  @returns {{ default: MoodNode, small: MoodNode | null } | null} */
function loadDirectionIcon(dir, files, contract, problems) {
  if (!shipsDirectionIcon(files)) return null
  if (contract !== null && contractMinor(contract) < DIRECTION_ICON_MINOR)
    problems.push(
      `assets/direction/: the direction icon needs contract "2.${DIRECTION_ICON_MINOR}" or later, got "${contract}"`,
    )
  /** @type {Record<string, MoodNode>} */
  const trees = {}
  for (const name of DIRECTION_ICON_NAMES) {
    const file = `assets/direction/${name}.svg`
    if (!files.includes(file)) continue
    const path = join(dir, file)
    if (statSync(path).size > DIRECTION_SVG_MAX_BYTES) {
      problems.push(`${file}: larger than ${DIRECTION_SVG_MAX_BYTES} bytes`)
      continue
    }
    const parsed = parseMoodSvg(readFileSync(path, 'utf8'))
    if ('error' in parsed) problems.push(`${file}: ${parsed.error}`)
    else if (hasId(parsed.tree))
      problems.push(`${file}: has an id -- the icon is one color, with no gradient or clip path`)
    else trees[name] = parsed.tree
  }
  if (!files.includes('assets/direction/default.svg'))
    problems.push(
      'assets/direction/default.svg: missing -- default-small redraws it and does not ship alone',
    )
  return trees.default ? { default: trees.default, small: trees['default-small'] ?? null } : null
}

// -- the package -----------------------------------------------------------------------

/**
 * Reads and checks the skin package at `dir` against the golden token map.
 *
 * @returns `{ problems, contract, brand, decls, files, moodIcons, directionIcon }` -- `problems` empty
 *   means the package is well-formed (validate-skin.mjs adds the content
 *   checks: contrast, PNG facts, the single header-color source). `decls` is
 *   `[cssName, cssValue][]` in the golden cascade order; `moodIcons` is the
 *   five icon trees of assets/mood/ (parseMoodSvg), or null without the set;
 *   `directionIcon` the trees of assets/direction/, or null without them.
 */
export function loadSkinPackage(dir, tokensDoc) {
  dir = resolve(dir)
  const problems = []
  const empty = {
    problems,
    contract: null,
    brand: null,
    decls: [],
    files: [],
    moodIcons: null,
    directionIcon: null,
    headingWeight: null,
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    problems.push(`${dir}: no package directory`)
    return empty
  }
  const files = listFiles(dir, problems)
  const contract = checkManifest(dir, problems)
  const golden = goldenTokenMap(tokensDoc)

  const tokens = new Map()
  const brands = []
  for (const file of files.filter((f) => f.startsWith('assets/'))) checkAsset(dir, file, problems)
  const moodIcons = loadMoodIcons(dir, files, contract, problems)
  const directionIcon = loadDirectionIcon(dir, files, contract, problems)

  for (const file of files.filter((f) => f.startsWith('tokens/'))) {
    if (statSync(join(dir, file)).size > JSON_MAX_BYTES) {
      problems.push(`${file}: larger than ${JSON_MAX_BYTES} bytes`)
      continue
    }
    let doc
    try {
      doc = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    } catch (e) {
      problems.push(`${file}: not valid JSON (${e instanceof Error ? e.message : String(e)})`)
      continue
    }
    if (!isObject(doc)) {
      problems.push(`${file}: a DTCG document is an object`)
      continue
    }
    const ext = doc.$extensions
    if (isObject(ext) && BRAND_EXTENSION in ext) brands.push({ file, record: ext[BRAND_EXTENSION] })
    collect(doc, file, [], tokens, problems)
  }

  let brand = null
  if (brands.length === 0)
    problems.push(
      `tokens/: no brand record -- a root $extensions["${BRAND_EXTENSION}"] (tokens/brand.tokens.json)`,
    )
  else if (brands.length > 1)
    problems.push(
      `tokens/: the brand record is declared in ${brands.map((b) => b.file).join(' and ')} -- one only`,
    )
  else brand = checkBrand(brands[0].record, files, problems)

  /** @type {Array<{ order: number, name: string, value: string }>} */
  const decls = []
  for (const [path, { file, token }] of tokens) {
    const target = golden.get(path)
    if (!target) {
      problems.push(`${file}: ${path} is not a token of the product (a typo themes nothing)`)
      continue
    }
    if (!skinnable(path)) {
      problems.push(
        `${file}: ${path} is a frozen bare token -- a skin sets velo.* and bare.font-body only`,
      )
      continue
    }
    const value = cssValue(token.$value, golden, path)
    if (value.error) problems.push(`${file}: ${path}: ${value.error}`)
    // no error = cssValue produced the CSS text
    else
      decls.push({
        order: target.order,
        name: target.cssName,
        value: /** @type {string} */ (value.css),
      })
  }
  decls.sort((a, b) => a.order - b.order)

  // A token newer than the declared minor (TOKEN_MINORS).
  if (contract !== null) {
    const declared = contractMinor(contract)
    for (const path of tokens.keys()) {
      // Several prefixes may match one path (velo.fw. and velo.fw.label): the newest minor
      // decides, so a package gets one refusal per token, with the minor it must declare.
      const needed = Math.max(
        0,
        ...TOKEN_MINORS.filter(({ prefix }) => path.startsWith(prefix)).map(({ minor }) => minor),
      )
      if (declared < needed)
        problems.push(`tokens: ${path} needs contract "2.${needed}" or later, got "${contract}"`)
    }
  }

  // A reference cycle (velo.primary -> {velo.primary}, or through a golden
  // var() chain) makes the property invalid at computed-value time -- the
  // color silently disappears. Walk every var() the package's values reach,
  // over the package's overrides on top of the golden values.
  const values = new Map([...golden.values()].map((t) => [t.cssName, t.value]))
  for (const d of decls) values.set(d.name, d.value)
  const refsOf = (name) =>
    [...(values.get(name) ?? '').matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g)].map((m) => m[1])
  for (const d of decls) {
    /** @type {Array<[string, string[]]>} */
    const stack = [[d.name, [d.name]]]
    const seen = new Set()
    let cycle = null
    while (stack.length > 0 && !cycle) {
      const [name, trail] = /** @type {[string, string[]]} */ (stack.pop())
      for (const next of refsOf(name)) {
        if (next === d.name) cycle = [...trail, next]
        else if (!seen.has(next)) {
          seen.add(next)
          stack.push([next, [...trail, next]])
        }
      }
    }
    if (cycle) problems.push(`tokens: a reference cycle ${cycle.join(' -> ')}`)
  }

  for (const asset of MANDATORY_ASSETS)
    if (!files.includes(`assets/${asset}`)) problems.push(`assets/${asset}: missing`)
  // The logo set is whole or absent: half a lockup (a ring with no word)
  // would render as a broken logo. Absent needs 2.1 -- a 2.0 reader
  // requires the set.
  const logoShipped = LOGO_ASSETS.filter((asset) => files.includes(`assets/${asset}`))
  if (logoShipped.length > 0 && logoShipped.length < LOGO_ASSETS.length)
    for (const asset of LOGO_ASSETS)
      if (!logoShipped.includes(asset))
        problems.push(
          `assets/${asset}: missing -- the logo set (${LOGO_ASSETS.join(', ')}) ships whole or not at all`,
        )
  if (logoShipped.length === 0 && contract !== null) {
    const minor = contractMinor(contract)
    if (minor < OPTIONAL_LOGO_MINOR)
      problems.push(
        `assets/: no logo set -- leaving it out needs contract "2.${OPTIONAL_LOGO_MINOR}" or later, got "${contract}"`,
      )
  }

  // A brand field newer than the declared minor (BRAND_FIELD_MINORS).
  if (brand !== null && contract !== null) {
    const declared = contractMinor(contract)
    for (const { field, minor } of BRAND_FIELD_MINORS) {
      const value = brand[field]
      const carried = Array.isArray(value) ? value.length > 0 : value !== null
      if (carried && declared < minor)
        problems.push(
          `${MANIFEST}: ${field} needs contract "2.${minor}" or later, got "${contract}"`,
        )
    }
  }
  const exceptions = brand?.contrastExceptions ?? []
  for (const { text, surface } of exceptions)
    for (const path of [text, surface])
      if (!golden.has(path))
        problems.push(`contrastExceptions: ${path} is not a token of the product`)

  // A shipped font must be the one --font-body names (by exact family name),
  // or the package ships a font the app never uses. Here, not in the
  // validator only: a bare `vite build` must refuse it too.
  const body = decls.find((d) => d.name === '--font-body')
  const bodyFamilies = body
    ? body.value.split(',').map((f) => f.trim().replace(/^'(.*)'$/, '$1'))
    : []
  for (const family of new Set((brand?.fonts ?? []).map((f) => f.family))) {
    if (!body)
      problems.push(
        `fonts: "${family}" ships in assets/fonts/ but bare.font-body is not set -- the app never uses it`,
      )
    else if (!bodyFamilies.includes(family))
      problems.push(
        `fonts: bare.font-body must name the shipped family "${family}", got: ${body.value}`,
      )
  }

  return {
    problems,
    contract,
    brand,
    decls: decls.map((d) => [d.name, d.value]),
    files,
    moodIcons,
    directionIcon,
    // The weight headings and buttons are drawn in (the preload follows it).
    headingWeight: resolveNumber(values, HEADING_WEIGHT_PROPERTY),
  }
}

/** Is `dir` a skin package at all (the manifest decides)? */
export function isSkinPackage(dir) {
  return existsSync(join(dir, MANIFEST))
}

/**
 * The CSS the build ships for a loaded package: the @font-face rules of the
 * self-hosted fonts, then the token overrides under :root (imported after
 * global.css -- the tz-whitelabel §3 cascade).
 *
 * @param pkg - `loadSkinPackage()` result without problems.
 * @param urlBase - Public URL of the package root in dist (`/skin/`).
 */
export function skinCss(pkg, urlBase = '/skin/') {
  const out = []
  for (const font of pkg.brand?.fonts ?? []) {
    out.push(
      '@font-face {',
      `  font-family: '${font.family}';`,
      `  src: url('${urlBase}${font.file}') format('woff2');`,
      `  font-weight: ${font.weight};`,
      `  font-style: ${font.style};`,
      '  font-display: swap;',
      '}',
    )
  }
  out.push(':root {')
  for (const [name, value] of pkg.decls) out.push(`  ${name}: ${value};`)
  out.push('}')
  return out.join('\n') + '\n'
}
