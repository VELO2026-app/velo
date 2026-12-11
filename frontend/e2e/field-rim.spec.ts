/**
 * Fields with no rim at rest (FE-344, FE-332).
 *
 * A skin may clear the rim the kit's fields draw at rest by setting the token
 * `--velo-border-input-rest` to `transparent`. Then a field on the page is told from the page by
 * its fill, shows a 2px ring while it has focus, and keeps the error ring. A field on a white
 * card or sheet has no other edge, so those surfaces hand it the card rim
 * (`--velo-border-input-on-card`) under the rest token's name.
 *
 * The spec plays the skin's part with one style rule, so it holds on any build (the smoke build
 * carries the synthetic package). It reads the computed style in a real browser: happy-dom has
 * no cascade (docs/testing.md, rule 12), and a token test cannot tell which rule wins.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { freezeClock, makeUser, mockSignedIn, paged, seedSession } from './support/fixtures'

/** What a skin that clears the rim of the fields on the page sets. */
const RIMLESS = ':root { --velo-border-input-rest: transparent; }'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'

/** The form of a new practice: a VInput, VSelects, VTextareas, a VCard and a bottom sheet. */
async function openForm(page: Page): Promise<void> {
  const api = await mockApi(page)
  const master = makeUser({ role: 'master' })
  mockSignedIn(api, master)
  api.on('GET', '/api/v1/masters/me', {
    user_id: master.id,
    status: 'verified',
    display_name: 'Mira Master',
    methods: ['Meditation'],
    frozen_cents: 0,
    available_cents: 0,
    min_withdrawal_cents: 1000,
    withdrawal_fee_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    rejection_reason: null,
  })
  api.on('GET', '/api/v1/masters/me/practices', paged([]))
  api.on('GET', '/api/v1/masters/me/groups', { items: [] })
  api.on('GET', '/api/v1/masters/me/default-practice-price', {
    currency: 'eur',
    amount_cents: null,
  })
  api.on('GET', '/api/v1/taxonomy', {
    directions: [
      {
        id: '00000000-0000-4000-8000-0000000000e1',
        value: 'meditation',
        label: 'Meditation',
        display_order: 1,
        is_active: true,
        source: 'seed',
        styles: [],
      },
    ],
  })
  await seedSession(page)
  await freezeClock(page)
  await page.goto('/master/practices/new')
  await expect(page.getByRole('heading', { name: 'New practice' })).toBeVisible()
  // After the load: the rule of the skin's token layer is the last on the page, as the skin's own.
  await page.addStyleTag({ content: RIMLESS })
}

/** The three kinds of kit field on the form, by what they are. */
function fields(page: Page): Record<string, Locator> {
  return {
    VInput: page.getByPlaceholder('Title', { exact: true }),
    VSelect: page.getByRole('combobox', { name: 'Practice direction' }),
    VTextarea: page.locator('textarea.v-textarea__field').first(),
  }
}

/** The resolved color of a token, read through a probe inside `parent` (the cascade is the page's). */
async function tokenColor(page: Page, token: string, parent = 'body'): Promise<string> {
  return page.evaluate(
    ([name, where]) => {
      const host = document.querySelector(where as string)
      if (!host) throw new Error(`no ${where as string} on the page`)
      const probe = document.createElement('i')
      probe.style.border = `1px solid var(${name as string})`
      host.appendChild(probe)
      const color = getComputedStyle(probe).borderTopColor
      probe.remove()
      return color
    },
    [token, parent],
  )
}

/** The edge of a field: its four border colors, its shadow and its fill, as the browser computes them. */
async function edgeOf(field: Locator): Promise<{ border: string[]; shadow: string; fill: string }> {
  return field.evaluate((el) => {
    const cs = getComputedStyle(el)
    return {
      border: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor],
      shadow: cs.boxShadow,
      fill: cs.backgroundColor,
    }
  })
}

test.describe('a skin that clears the rim of the fields on the page', () => {
  for (const kind of ['VInput', 'VSelect', 'VTextarea'] as const) {
    test(`${kind}: no border at rest, the fill stays, the ring shows on focus and goes on blur`, async ({
      page,
    }) => {
      await openForm(page)
      const field = fields(page)[kind]!
      await expect(field).toBeVisible()
      const ring = await tokenColor(page, '--velo-border-input-ring')

      // At rest: every side transparent, no ring, and a plate that is not transparent. (The
      // rule arrived after the load, and the rim fades over the field's own transition: poll.)
      await expect
        .poll(async () => (await edgeOf(field)).border)
        .toEqual([TRANSPARENT, TRANSPARENT, TRANSPARENT, TRANSPARENT])
      let edge = await edgeOf(field)
      expect(edge.shadow).toBe('none')
      expect(edge.fill).not.toBe(TRANSPARENT)

      // On focus (a tap or a click puts focus on the field the same way): the ring.
      await field.focus()
      await expect.poll(async () => (await edgeOf(field)).border[0]).toBe(ring)
      edge = await edgeOf(field)
      expect(edge.shadow).toContain(ring)

      // Lost focus: the rim is gone again.
      await field.blur()
      await expect
        .poll(async () => (await edgeOf(field)).border)
        .toEqual([TRANSPARENT, TRANSPARENT, TRANSPARENT, TRANSPARENT])
      expect((await edgeOf(field)).shadow).toBe('none')
    })
  }

  test('the keyboard puts the ring on the field too', async ({ page }) => {
    await openForm(page)
    const title = fields(page).VInput!
    const ring = await tokenColor(page, '--velo-border-input-ring')
    // Tab from the title field forward and back: focus reaches it from the keyboard.
    await title.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(title).toBeFocused()
    await expect.poll(async () => (await edgeOf(title)).border[0]).toBe(ring)
  })

  test('the error ring stays on a field with no rim, focused or not', async ({ page }) => {
    await openForm(page)
    const { VInput: title, VSelect: direction } = fields(page)
    const error = await tokenColor(page, '--velo-error')

    // Submitting the empty form marks the required fields.
    await page.getByRole('button', { name: 'Create the practice' }).click()
    await expect(title!).toHaveAttribute('aria-invalid', 'true')
    await expect(direction!).toHaveAttribute('aria-invalid', 'true')

    for (const field of [title!, direction!]) {
      await expect.poll(async () => (await edgeOf(field)).border[0]).toBe(error)
      expect((await edgeOf(field)).shadow).toContain(error)
    }
  })
})

test.describe('a field on a white surface keeps its rim when the page fields lose theirs', () => {
  test('a field on the page loses it, a field in a card keeps the card rim', async ({ page }) => {
    await openForm(page)
    const onCard = await tokenColor(page, '--velo-border-input-on-card')
    expect(onCard).not.toBe(TRANSPARENT)

    expect(await tokenColor(page, '--velo-border-input-rest', 'main')).toBe(TRANSPARENT)

    // The recurrence card of the form.
    await expect(page.locator('.v-card').first()).toBeVisible()
    expect(await tokenColor(page, '--velo-border-input-rest', '.v-card')).toBe(onCard)
  })

  test('a field in a bottom sheet keeps the card rim', async ({ page }) => {
    await openForm(page)
    const onCard = await tokenColor(page, '--velo-border-input-on-card')

    // The date picker opens in a sheet.
    await page.getByRole('button', { name: 'Date' }).click()
    await expect(page.locator('.v-sheet__panel')).toBeVisible()
    expect(await tokenColor(page, '--velo-border-input-rest', '.v-sheet__panel')).toBe(onCard)
  })
})
