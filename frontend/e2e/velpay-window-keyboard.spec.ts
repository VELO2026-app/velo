/**
 * The payment window stands still while the person types the card in (FE-465).
 *
 * velpay's page is a cross-origin iframe in our dialog, and its fields raise keyboards of
 * different heights (on an iPhone the card number's has an AutoFill bar, the expiry's has none).
 * The app used to lay the dialog out for the keyboard, and to read a shorter keyboard as a
 * closing one: the dialog jumped to the top, then back to the middle, about a form row each
 * time, and a tap meant for the expiry landed in the card number.
 *
 * A test browser cannot raise a soft keyboard: a scripted visualViewport stands in for it (see
 * support/scripted-viewport.ts), and the real code and CSS answer. What it proves: the dialog
 * keeps its box through open, a shorter keyboard and close, and a tap at a field's place lands
 * in that field. What it does not: how iOS scrolls a focused field into view, nor the real page
 * of the payment provider.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { mockSignedIn, seedSession } from './support/fixtures'
import { scriptVisualViewport, setVisualViewport } from './support/scripted-viewport'

const PAY_PAGE = 'https://pay.velo.test/'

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

/** The dialog's box on the page. */
async function dialogBox(page: Page): Promise<{ top: number; height: number }> {
  return page.locator('.v-modal__container').evaluate((el) => {
    const { top, height } = el.getBoundingClientRect()
    return { top, height }
  })
}

test('the payment window keeps its place while the keyboard opens, changes and closes', async ({
  page,
}) => {
  await scriptVisualViewport(page)
  const api = await mockApi(page)
  mockSignedIn(api)
  api.on('GET', '/api/v1/payments/topup/options', {
    currency: 'eur',
    min_cents: 100,
    max_cents: 100_000,
    channels: [],
    external_hosts: [],
  })
  const invoice = { invoice_id: 'inv-1', status: 'issued', amount_cents: 1000, currency: 'eur' }
  api.on('POST', '/api/v1/payments/topup', {
    ...invoice,
    url: `${PAY_PAGE}#signed.token`,
    expires_at: '2099-01-01T00:00:00Z',
  })
  api.on('GET', '/api/v1/payments/topup/inv-1', { ...invoice, last_code: null })
  await page.route(`${PAY_PAGE}**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: PAY_HTML }),
  )
  await seedSession(page)
  await page.goto('/user/topup')
  await page.locator('.topup__action button').click()

  const frame = page.frameLocator('.velpay-window__frame')
  const field = (name: string) => frame.getByLabel(name, { exact: true })
  await expect(field('CVV2')).toBeVisible()
  // The box to compare with is the resting one: the enter transition is over (it scales the
  // dialog) and the title has its font (it sets the dialog's height).
  const overlay = page.locator('.v-modal__overlay')
  await expect(overlay).not.toHaveClass(/v-modal-enter/)
  await overlay.evaluate(async (el) => {
    await document.fonts.ready
    await Promise.all(el.getAnimations().map((animation) => animation.finished))
  })
  const rest = await dialogBox(page)

  await field('Card number').tap()
  await setKeyboard(page, TALL_KEYBOARD)
  expect.soft(await dialogBox(page), 'the keyboard opened').toEqual(rest)

  // Where the person sees the expiry, and will put a finger.
  const expiry = (await field('Expiry').boundingBox())!
  await setKeyboard(page, SHORT_KEYBOARD)
  expect.soft(await dialogBox(page), 'the keyboard got shorter').toEqual(rest)

  await page.touchscreen.tap(expiry.x + expiry.width / 2, expiry.y + expiry.height / 2)
  // By name, so a miss says which field took the tap.
  await expect
    .poll(() =>
      frame.locator('body').evaluate(() => document.activeElement?.getAttribute('aria-label')),
    )
    .toBe('Expiry')

  await setKeyboard(page, 0)
  expect.soft(await dialogBox(page), 'the keyboard closed').toEqual(rest)

  // With the window gone the screen is the app's again: the next keyboard shrinks it.
  await page.locator('.v-modal__close').click()
  await expect(overlay).toHaveCount(0)
  await setKeyboard(page, TALL_KEYBOARD)
  await expect(page.locator('html')).toHaveClass(/is-keyboard-open/)
  await expect(page.locator('#app')).toHaveCSS(
    'height',
    `${page.viewportSize()!.height - TALL_KEYBOARD}px`,
  )
})
