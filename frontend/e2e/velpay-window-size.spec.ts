/**
 * The size of the payment window (FE-524; velpay contract 3.3a).
 *
 * The app's close button sits in a row above velpay's page, and the page gets everything under
 * the row: 568 px and more on a screen of 612 px and higher, less on a lower one. The row is
 * never given up (FE-534): an agent's form has controls of its own in its top right corner --
 * WayForPay's language switcher -- and a button over the page would take their taps. happy-dom
 * lays nothing out, so the boxes are measured here, in a browser. The safe areas are 0 in this browser and are
 * stood in for by a style; what it does not prove is what Telegram and a phone report.
 */
import { expect, test } from './support/test'
import { openPaymentWindow } from './support/velpay-window'

/** A control in the page's top right corner, as an agent's form has. */
const PAY_HTML = `<!doctype html>
<meta name="viewport" content="width=device-width">
<button style="position: fixed; top: 0; right: 0; width: 44px; height: 44px"
  onclick="this.textContent = 'tapped'">UA</button>`

/** A screen, its safe areas, and the box its frame must take. */
const SCREENS = [
  {
    name: 'the smallest screen of the contract',
    screen: { width: 320, height: 568 },
    frame: { x: 0, y: 44, width: 320, height: 524 },
  },
  {
    name: 'a screen too low for the row and 568 px',
    screen: { width: 375, height: 590 },
    frame: { x: 0, y: 44, width: 375, height: 546 },
  },
  {
    name: 'a phone with room for the whole row',
    screen: { width: 390, height: 844 },
    frame: { x: 0, y: 44, width: 390, height: 800 },
  },
  {
    name: 'a phone with a home indicator',
    screen: { width: 390, height: 844 },
    safeBottom: 34,
    frame: { x: 0, y: 44, width: 390, height: 766 },
  },
  {
    name: "a phone under the platform's controls",
    screen: { width: 390, height: 844 },
    safeTop: 70,
    frame: { x: 0, y: 114, width: 390, height: 730 },
  },
  {
    name: 'a screen below the contract minimum',
    screen: { width: 320, height: 480 },
    frame: { x: 0, y: 44, width: 320, height: 436 },
  },
  {
    name: 'a window wider than a phone',
    screen: { width: 1280, height: 800 },
    frame: { x: 400, y: 44, width: 480, height: 756 },
  },
]

for (const { name, screen, frame, safeTop = 0, safeBottom = 0 } of SCREENS) {
  test(`the payment window on ${name}`, async ({ page }) => {
    await page.setViewportSize(screen)
    await openPaymentWindow(page, PAY_HTML)
    // The app binds the top inset as an inline style, so the stand-in has to outrank it.
    await page.addStyleTag({
      content: `:root { --velo-safe-bottom: ${safeBottom}px }
        .velpay-window { padding-top: ${safeTop}px !important }`,
    })

    await expect.poll(() => page.locator('.velpay-window__frame').boundingBox()).toEqual(frame)

    // A tap in the page's own corner reaches the page: nothing of the app lies over it.
    const control = page.frameLocator('.velpay-window__frame').getByRole('button')
    await expect(control).toBeVisible()
    await page.mouse.click(frame.x + frame.width - 22, frame.y + 22)
    await expect(control).toHaveText('tapped')

    // The corner of the button's 44px touch zone: nothing of the page lies over it.
    await page.mouse.click(frame.x + frame.width - 2, safeTop + 2)
    await expect(page.locator('.velpay-window')).toHaveCount(0)
  })
}
