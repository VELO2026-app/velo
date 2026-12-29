// =============================================================================
// VELO Frontend -- field rim and focus ring (FE-249)
// =============================================================================
// A text field is a white plate. With no rim at rest the plate edge read 1.04-1.10:1
// against the page (WCAG 1.4.11 asks 3:1 for the edge of a control). The rim is the
// token --velo-border-input-rest and the focus ring is --velo-border-input-ring, so a
// skin can change both; this suite pins what the core ships, token-law's raw-source
// discipline (the same reading helpers as placeholder-contrast.test.ts):
//
//   1. the rim clears 3:1 against the white plate on the core palette;
//   2. the focus ring clears 3:1 and is never paler than the rim at rest (a focused
//      field must not look weaker than an idle one);
//   3. every rule that draws a field's rim reads the rim token, and every focus
//      rule reads the ring tokens, each rule checked on its own.
//
// FE-344 / FE-332: a skin may clear the rim of the fields that sit on the page (the
// rim token set to `transparent`: the white plate's fill tells the field from the page,
// the ring shows on focus). A field on a white card, modal or sheet has no other edge
// there, so those surfaces hand their fields the card rim (--velo-border-input-on-card)
// under the rest token's name:
//
//   4. the card rim clears 3:1 against the plate, and is the rest rim by default (a skin
//      that clears nothing draws the rim it always drew);
//   5. each white surface of the kit and of the console hands it over, and the screens'
//      own fields read the rest token, so one skin token clears them all together.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { colorOf, contrast, tokenValue } from './color.test.fixture'

const kit = (name: string): string =>
  readFileSync(
    resolve(process.cwd(), `../packages/velo-ui/src/components/${name}/${name}.vue`),
    'utf8',
  )

/** A source file of the app, by path from frontend/src. */
const screen = (path: string): string => readFileSync(resolve(process.cwd(), 'src', path), 'utf8')

// -- CSS reading helpers --------------------------------------------------------

/** Drop /*…*\/ CSS comments so a value cited in prose cannot satisfy a check. */
function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Body of the rule that STARTS with `selector` ("" when there is none): the first rule of a
 *  style block counts too, so the opening `<style>` tag is a start like a closing brace. */
function cssRule(src: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = stripCssComments(src).match(
    new RegExp(`(?:^|\\}|<style[^>]*>)\\s*${escaped}\\s*\\{([^}]*)\\}`),
  )
  return match?.[1] ?? ''
}

const plate = colorOf(tokenValue('--velo-bg-card-solid'))
const rim = colorOf(tokenValue('--velo-border-input-rest'))
const cardRim = colorOf(tokenValue('--velo-border-input-on-card'))
const ring = colorOf(tokenValue('--velo-border-input-ring'))

describe('field rim and focus ring on the core palette (FE-249)', () => {
  it('the rim clears 3:1 against the white plate', () => {
    expect(contrast(rim, plate)).toBeGreaterThanOrEqual(3)
  })

  it('the focus ring clears 3:1 and is not paler than the rim at rest', () => {
    expect(contrast(ring, plate)).toBeGreaterThanOrEqual(3)
    expect(contrast(ring, plate)).toBeGreaterThanOrEqual(contrast(rim, plate))
  })
})

describe('the rules of the field components read the tokens (FE-249)', () => {
  it.each([
    ['VInput', '.v-input__field'],
    ['VInput', '.v-input__box'],
    ['VSelect', '.v-select__field'],
    ['VTextarea', '.v-textarea__field'],
    ['VTextarea', '.v-textarea__takeover--plate'],
  ])('%s %s draws its rim at rest with the rim token', (name, selector) => {
    expect(cssRule(kit(name), selector)).toMatch(/border:[^;]*var\(--velo-border-input-rest\)/)
  })

  it.each([
    ['VInput', '.v-input__field:focus'],
    ['VInput', '.v-input__box:focus-within'],
    ['VSelect', '.v-select__field:focus'],
    ['VTextarea', '.v-textarea__field:focus'],
  ])('%s %s draws the ring from the ring tokens', (name, selector) => {
    const rule = cssRule(kit(name), selector)
    expect(rule).toMatch(/border-color:\s*var\(--velo-border-input-ring\)/)
    expect(rule).toMatch(/box-shadow:\s*var\(--velo-shadow-field-focus\)/)
  })

  it('the focus shadow token is the ring color, one border width wide', () => {
    expect(tokenValue('--velo-shadow-field-focus')).toBe(
      'inset 0 0 0 var(--velo-border-width) var(--velo-border-input-ring)',
    )
  })
})

describe('the rim of a field on a white surface (FE-344)', () => {
  it('the card rim clears 3:1 against the white plate', () => {
    expect(contrast(cardRim, plate)).toBeGreaterThanOrEqual(3)
  })

  it('the rest rim is the card rim until a skin sets its own', () => {
    expect(tokenValue('--velo-border-input-rest')).toBe('var(--velo-border-input-on-card)')
    expect(rim).toEqual(cardRim)
  })

  it.each([
    ['VCard', kit('VCard'), '.v-card'],
    ['VModal', kit('VModal'), '.v-modal__container'],
    ['VBottomSheet', kit('VBottomSheet'), '.v-sheet__panel'],
    ['ConsoleCard', screen('components/console/ConsoleCard.vue'), '.console-card'],
  ])('%s hands its fields the card rim under the rest token', (_name, source, selector) => {
    expect(cssRule(source, selector)).toMatch(
      /--velo-border-input-rest:\s*var\(--velo-border-input-on-card\)/,
    )
  })

  // The card rim is the only edge of a field here: a console rule that repaints it takes the
  // field below 3:1, and paints over the red rim of an errored one (FE-556).
  it.each([
    'components/console/ConsoleCard.vue',
    'components/console/settings/InstanceValues.vue',
    'components/console/companies/CompanyLimitCard.vue',
    'components/console/content/CatalogDirectionPanel.vue',
  ])('%s leaves the rim of the kit fields to the kit', (path) => {
    const rules =
      stripCssComments(screen(path)).match(
        /\.v-(?:input|select|textarea)__(?:field|box)[^{}]*\{[^}]*\}/g,
      ) ?? []
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.filter((rule) => /\bborder(?:-color)?\s*:/.test(rule))).toEqual([])
  })

  // The sign-in's card exists from 744 px only (FE-427): below it the fields sit on the page.
  it('the sign-in card hands it over only where there is a card', () => {
    const css = stripCssComments(screen('views/auth/WebStubView.vue'))
    expect(css).toMatch(
      /@media \(min-width: 744px\) \{\s*\.web-stub--sign-in \.web-stub__body \{\s*--velo-border-input-rest:\s*var\(--velo-border-input-on-card\);\s*\}/,
    )
    expect(css.match(/--velo-border-input-rest:/g)).toHaveLength(1)
  })

  it.each([
    ['components/shared/PracticeSchedulePicker.vue', '.practice-schedule-picker__trigger'],
    ['components/shared/VoiceCommentField.vue', '.voice-comment :deep(.v-textarea__row)'],
    ['views/user/ExternalActivityCreateView.vue', '.ea__picker'],
    ['views/master/MasterNewPromocodeView.vue', '.new-promo__picker'],
    ['views/master/MasterNotificationsView.vue', '.mn-sched__field'],
  ])('%s: the field rule %s draws its rim at rest with the rim token', (path, selector) => {
    expect(cssRule(screen(path), selector)).toMatch(/border:[^;]*var\(--velo-border-input-rest\)/)
  })
})
