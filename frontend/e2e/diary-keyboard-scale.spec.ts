/**
 * The diary composer clears the on-screen keyboard on a scaled page (FE-339).
 *
 * The owner's iPhone (Telegram, Goodo): the page scaled to ~1.14 and the keyboard open, the
 * composer under the keyboard. The geometry used to drop the keyboard decision while the visual
 * viewport's scale was off 1, so `html.is-keyboard-open` never came and the app column kept
 * its full height. The keyboard cannot be raised in a test browser: a scripted visualViewport
 * stands in for it (the height, scale and pan an iPhone reports), and the real code and CSS
 * answer. What it proves: the diary's composer ends inside the visible area at scale 1 and on
 * a scaled page, at the top of the pan and at the bottom of it. What it does not: that iOS
 * pans and scales as the script does, nor why the page scales on the device.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { mockSignedIn, seedSession } from './support/fixtures'
import {
  resizeObserverLoops,
  scriptVisualViewport,
  setVisualViewport,
} from './support/scripted-viewport'

/** The keyboard's height in screen px (a Telegram iPhone keyboard is about 300). */
const KEYBOARD = 300

/** What the visual viewport reports with the keyboard open at `scale`, panned by `pan` (0..1 of its range). */
async function openKeyboard(page: Page, scale: number, pan: number): Promise<void> {
  const screen = page.viewportSize()!.height
  // css px of the scaled page: screen px / scale.
  const height = (screen - KEYBOARD) / scale
  const offsetTop = pan * (screen / scale - height)
  await setVisualViewport(page, { height, scale, offsetTop })
}

/** How far the composer sticks out of the visible area, px: positive is outside, <= 0 is inside. */
async function composerOverhang(page: Page): Promise<{ below: number; above: number }> {
  return page.evaluate(() => {
    const vv = window.visualViewport!
    const box = document.querySelector('.composer')!.getBoundingClientRect()
    return { below: box.bottom - (vv.offsetTop + vv.height), above: vv.offsetTop - box.top }
  })
}

test.describe('the diary composer with the keyboard open (FE-339)', () => {
  test.afterEach(async ({ page }) => expect(await resizeObserverLoops(page)).toBe(0))

  // The mobile build drops the keyboard state on a route change (K3f): open the diary directly.
  for (const [scale, label] of [
    [1, 'at scale 1'],
    [1.143, 'on a page scaled to 1.143 (16/14, the iOS auto-scale factor)'],
  ] as const) {
    for (const [pan, panLabel] of [
      [0, 'not panned'],
      [1, 'panned to the bottom'],
    ] as const) {
      test(`stays in the visible area ${label}, ${panLabel}`, async ({ page }) => {
        await scriptVisualViewport(page)
        const api = await mockApi(page)
        mockSignedIn(api)
        await seedSession(page)
        await page.goto('/user/diary')
        await expect(page.locator('.composer')).toBeVisible()

        await openKeyboard(page, scale, pan)

        await expect(page.locator('html')).toHaveClass(/is-keyboard-open/)
        // A sub-pixel of rounding is allowed; the polls name the overhang when they fail.
        await expect.poll(async () => (await composerOverhang(page)).below).toBeLessThanOrEqual(1)
        await expect.poll(async () => (await composerOverhang(page)).above).toBeLessThanOrEqual(1)
      })
    }
  }
})
