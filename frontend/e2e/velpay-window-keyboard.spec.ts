/**
 * The payment window stands still while the person types the card in (FE-465).
 *
 * velpay's page is a cross-origin iframe in our window, and its fields raise keyboards of
 * different heights (on an iPhone the card number's has an AutoFill bar, the expiry's has none).
 * The app used to lay the dialog out for the keyboard, and to read a shorter keyboard as a
 * closing one: the dialog jumped to the top, then back to the middle, about a form row each
 * time, and a tap meant for the expiry landed in the card number.
 *
 * A test browser cannot raise a soft keyboard: a scripted visualViewport stands in for it (see
 * support/scripted-viewport.ts), and the real code and CSS answer. What it proves: the frame
 * keeps its box through open, a shorter keyboard and close, a tap at a field's place lands in
 * that field, and the app lays out for the keyboard again once the window is closed. What it
 * does not: how iOS scrolls a focused field into view, nor the real page of the payment
 * provider.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { scriptVisualViewport, setVisualViewport } from './support/scripted-viewport'
import { openPaymentWindow } from './support/velpay-window'

/** Three card fields, one under another, a row (90 px) apart. */
const PAY_HTML = `<!doctype html>
<meta name="viewport" content="width=device-width">
<style>
  body { margin: 0; padding-top: 120px }
  input { display: block; box-sizing: border-box; width: 100%; height: 40px; margin-bottom: 50px }
</style>
<input aria-label="Card number">
<input aria-label="Expiry">
<input aria-label="CVV2">`

/** Heights (css px) of two keyboards: the second is the first without its AutoFill bar. */
const TALL_KEYBOARD = 340
const SHORT_KEYBOARD = 300

/** Script the keyboard and let the app answer: it reads the viewport on the next frame. */
async function setKeyboard(page: Page, height: number): Promise<void> {
  await setVisualViewport(page, { height: page.viewportSize()!.height - height })
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }),
  )
}

/** The box of velpay's frame on the page. */
async function frameBox(page: Page): Promise<{ top: number; height: number }> {
  return page.locator('.velpay-window__frame').evaluate((el) => {
    const { top, height } = el.getBoundingClientRect()
    return { top, height }
  })
}

test('the payment window keeps its place while the keyboard opens, changes and closes', async ({
  page,
}) => {
  await scriptVisualViewport(page)
  await openPaymentWindow(page, PAY_HTML)

  const frame = page.frameLocator('.velpay-window__frame')
  const field = (name: string) => frame.getByLabel(name, { exact: true })
  await expect(field('CVV2')).toBeVisible()
  const rest = await frameBox(page)

  await field('Card number').tap()
  await setKeyboard(page, TALL_KEYBOARD)
  expect.soft(await frameBox(page), 'the keyboard opened').toEqual(rest)

  // Where the person sees the expiry, and will put a finger.
  const expiry = (await field('Expiry').boundingBox())!
  await setKeyboard(page, SHORT_KEYBOARD)
  expect.soft(await frameBox(page), 'the keyboard got shorter').toEqual(rest)

  await page.touchscreen.tap(expiry.x + expiry.width / 2, expiry.y + expiry.height / 2)
  // By name, so a miss says which field took the tap.
  await expect
    .poll(() =>
      frame.locator('body').evaluate(() => document.activeElement?.getAttribute('aria-label')),
    )
    .toBe('Expiry')

  await setKeyboard(page, 0)
  expect.soft(await frameBox(page), 'the keyboard closed').toEqual(rest)

  // With the window gone the screen is the app's again: the next keyboard shrinks it.
  await page.locator('.velpay-window__close').click()
  await expect(page.locator('.velpay-window')).toHaveCount(0)
  await setKeyboard(page, TALL_KEYBOARD)
  await expect(page.locator('html')).toHaveClass(/is-keyboard-open/)
  await expect(page.locator('#app')).toHaveCSS(
    'height',
    `${page.viewportSize()!.height - TALL_KEYBOARD}px`,
  )
})
