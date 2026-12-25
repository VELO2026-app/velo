/**
 * The size of the payment window (FE-524; velpay contract 3.3a).
 *
 * velpay's page gets the whole screen and at least 320 x 568 px on every screen that has them.
 * The app's close button sits in a row above the page; a screen too low for the row and 568 px
 * gives the row to the page, and the button lies over its corner. happy-dom lays nothing out,
 * so the boxes are measured here, in a browser. The safe areas are 0 in this browser and are
 * stood in for by a style; what it does not prove is what Telegram and a phone report.
 */
import { expect, test } from './support/test'
import { openPaymentWindow } from './support/velpay-window'

const PAY_HTML = '<!doctype html><p>velpay</p>'

/** A screen, its safe areas, and the box its frame must take. */
const SCREENS = [
  {
    name: 'the smallest screen of the contract',
    screen: { width: 320, height: 568 },
    frame: { x: 0, y: 0, width: 320, height: 568 },
  },
  {
    name: 'a screen with room for part of the row',
    screen: { width: 375, height: 590 },
    frame: { x: 0, y: 22, width: 375, height: 568 },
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
    frame: { x: 0, y: 0, width: 320, height: 480 },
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

    // The corner of the button's 44px touch zone: nothing of the page lies over it.
    await page.mouse.click(frame.x + frame.width - 2, safeTop + 2)
    await expect(page.locator('.velpay-window')).toHaveCount(0)
  })
}
