/**
 * Fields with no rim at rest (FE-344, FE-332).
 *
 * A skin may clear the rim the kit's fields draw at rest by setting the token
 * `--velo-border-input-rest` to `transparent`. Then a field on the page is told from the page by
 * its fill, shows a 2px ring while it has focus, and keeps the error ring. A field on a white
 * card or sheet has no other edge, so those surfaces hand it the card rim
 * (`--velo-border-input-on-card`) under the rest token's name.
 *
 * FE-556: the date and time triggers and the repeat count show the same ring, an errored field
 * keeps its red rim with the ring outside it for the keyboard, and a disabled field is a white
 * plate with a readable value.
 *
 * The spec plays the skin's part with one style rule, so it holds on any build (the smoke build
 * carries the synthetic package). It reads the computed style in a real browser: happy-dom has
 * no cascade (docs/testing.md, rule 12), and a token test cannot tell which rule wins.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi, type MockApi } from './support/api'
import {
  freezeClock,
  makePractice,
  makeUser,
  mockSignedIn,
  paged,
  seedSession,
} from './support/fixtures'

/** What a skin that clears the rim of the fields on the page sets. */
const RIMLESS = ':root { --velo-border-input-rest: transparent; }'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'

/** A verified master signed in, with what the practice forms read. */
async function signInMaster(page: Page): Promise<MockApi> {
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
  return api
}

/** The form of a new practice: a VInput, VSelects, VTextareas, a VCard and a bottom sheet. */
async function openForm(page: Page, { rimless = true } = {}): Promise<void> {
  await signInMaster(page)
  await page.goto('/master/practices/new')
  await expect(page.getByRole('heading', { name: 'New practice' })).toBeVisible()
  // After the load: the rule of the skin's token layer is the last on the page, as the skin's own.
  if (rimless) await page.addStyleTag({ content: RIMLESS })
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

/** The outline of an element (the ring drawn outside a rim): style, width and color. */
async function outlineOf(field: Locator): Promise<{ style: string; width: string; color: string }> {
  return field.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor }
  })
}

/**
 * Reach `field` from the keyboard: focus it, step away with Tab and back. WebKit's plain Tab
 * passes over buttons (the macOS default): there the pair is pressed with Alt.
 */
async function focusByKeyboard(page: Page, field: Locator): Promise<void> {
  const webkit = page.context().browser()?.browserType().name() === 'webkit'
  const tab = webkit ? 'Alt+Tab' : 'Tab'
  await field.focus()
  await page.keyboard.press(tab)
  await page.keyboard.press(`Shift+${tab}`)
  await expect(field).toBeFocused()
}

test.describe('the date and time triggers show the ring of the fields (FE-556)', () => {
  for (const name of ['Date', 'Time'] as const) {
    test(`${name}: a tap, then the closed sheet: focus is back on the trigger, with the ring`, async ({
      page,
    }) => {
      await openForm(page, { rimless: false })
      const trigger = page.getByRole('button', { name, exact: true })
      const ring = await tokenColor(page, '--velo-border-input-ring')

      await trigger.tap()
      await expect(page.locator('.v-sheet__panel')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('.v-sheet__panel')).toBeHidden()

      await expect(trigger).toBeFocused()
      await expect.poll(async () => (await edgeOf(trigger)).border[0]).toBe(ring)
      expect((await edgeOf(trigger)).shadow).toContain(ring)

      await trigger.blur()
      await expect.poll(async () => (await edgeOf(trigger)).border[0]).not.toBe(ring)
      expect((await edgeOf(trigger)).shadow).toBe('none')
    })
  }

  test('the keyboard puts the ring on a trigger, and Enter leaves it there after the sheet', async ({
    page,
  }) => {
    await openForm(page, { rimless: false })
    const date = page.getByRole('button', { name: 'Date', exact: true })
    const ring = await tokenColor(page, '--velo-border-input-ring')

    await focusByKeyboard(page, date)
    await expect.poll(async () => (await edgeOf(date)).border[0]).toBe(ring)

    await page.keyboard.press('Enter')
    await expect(page.locator('.v-sheet__panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(date).toBeFocused()
    await expect.poll(async () => (await edgeOf(date)).border[0]).toBe(ring)
  })

  test('the repeat count keeps its contour and rings outside it', async ({ page }) => {
    await openForm(page, { rimless: false })
    await page.getByRole('checkbox', { name: 'Make it recurring' }).click()
    await page.getByRole('radio', { name: 'After a number of repeats' }).click()
    const count = page.getByRole('textbox', { name: 'Number of repeats' })
    const ring = await tokenColor(page, '--velo-border-input-ring')
    const contour = (await edgeOf(count)).border[0]
    expect((await outlineOf(count)).style).toBe('none')

    await count.tap()
    await expect.poll(async () => (await outlineOf(count)).color).toBe(ring)
    expect(await outlineOf(count)).toEqual({ style: 'solid', width: '2px', color: ring })
    expect((await edgeOf(count)).border[0]).toBe(contour)
  })
})

test.describe('an errored field keeps its red rim, and the keyboard is told apart (FE-556)', () => {
  test('a text field: red with and without focus, the ring outside while focused', async ({
    page,
  }) => {
    await openForm(page)
    const { VInput: title } = fields(page)
    const error = await tokenColor(page, '--velo-error')
    const ring = await tokenColor(page, '--velo-border-input-ring')
    await page.getByRole('button', { name: 'Create the practice' }).click()
    await expect(title!).toHaveAttribute('aria-invalid', 'true')

    await focusByKeyboard(page, title!)
    await expect.poll(async () => (await edgeOf(title!)).border[0]).toBe(error)
    await expect.poll(async () => (await outlineOf(title!)).color).toBe(ring)
    expect((await outlineOf(title!)).style).toBe('solid')

    await title!.blur()
    expect((await edgeOf(title!)).border[0]).toBe(error)
    expect((await outlineOf(title!)).style).toBe('none')
  })

  test('a date trigger: red with and without focus, the ring outside for the keyboard', async ({
    page,
  }) => {
    await openForm(page, { rimless: false })
    const date = page.getByRole('button', { name: 'Date', exact: true })
    const error = await tokenColor(page, '--velo-error')
    const ring = await tokenColor(page, '--velo-border-input-ring')
    await page.getByRole('button', { name: 'Create the practice' }).click()
    await expect(date).toHaveAttribute('aria-invalid', 'true')
    await expect.poll(async () => (await edgeOf(date)).border[0]).toBe(error)

    await focusByKeyboard(page, date)
    expect((await edgeOf(date)).border[0]).toBe(error)
    expect((await edgeOf(date)).shadow).toContain(error)
    await expect.poll(async () => (await outlineOf(date)).color).toBe(ring)
    expect((await outlineOf(date)).style).toBe('solid')
  })

  test('the repeat count and the end date draw the red rim too', async ({ page }) => {
    await openForm(page, { rimless: false })
    const error = await tokenColor(page, '--velo-error')
    await page.getByRole('checkbox', { name: 'Make it recurring' }).click()

    await page.getByRole('radio', { name: 'After a number of repeats' }).click()
    await page.getByRole('button', { name: 'Create the practice' }).click()
    const count = page.getByRole('textbox', { name: 'Number of repeats' })
    await expect.poll(async () => (await edgeOf(count)).border[0]).toBe(error)

    // A choice adds no error by itself: the next submit does.
    await page.getByRole('radio', { name: 'Pick a date' }).click()
    await page.getByRole('button', { name: 'Create the practice' }).click()
    const endDate = page.getByRole('button', { name: 'End date' })
    await expect(endDate).toHaveAttribute('aria-describedby', 'err-end-date')
    await expect.poll(async () => (await edgeOf(endDate)).border[0]).toBe(error)
  })
})

test.describe('the fields of a locked practice stay readable (FE-556)', () => {
  test('white plates with a secondary value, no fade, no focus', async ({ page }) => {
    const api = await signInMaster(page)
    const practice = makePractice({ status: 'completed', what_to_prepare: 'A mat.' })
    api.on('GET', `/api/v1/practices/${String(practice.id)}`, practice)
    await page.goto(`/master/practices/${String(practice.id)}`)

    const title = page.getByLabel('Title', { exact: true })
    await expect(title).toBeDisabled()
    const white = await tokenColor(page, '--velo-bg-card-solid')
    const secondary = await tokenColor(page, '--velo-text-secondary')

    for (const field of [
      title,
      page.getByRole('combobox', { name: 'Duration' }),
      page.getByLabel('What to prepare'),
    ]) {
      await expect(field).toBeDisabled()
      const look = await field.evaluate((el) => {
        const cs = getComputedStyle(el)
        return { fill: cs.backgroundColor, text: cs.color, opacity: cs.opacity }
      })
      expect(look).toEqual({ fill: white, text: secondary, opacity: '1' })
    }

    const opacity = await page
      .locator('.edit-practice__fieldset')
      .evaluate((el) => getComputedStyle(el).opacity)
    expect(opacity).toBe('1')

    await title.focus()
    await expect(title).not.toBeFocused()
  })
})
