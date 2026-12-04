/**
 * The diary composer clears the on-screen keyboard on a zoomed page (FE-339).
 *
 * The owner's iPhone (Telegram, Goodo): the page zoomed to ~1.14 and the keyboard open, the
 * composer under the keyboard. The geometry used to drop the keyboard decision while the visual
 * viewport's scale was off 1, so `html.is-keyboard-open` never came and the app column kept
 * its full height. The keyboard cannot be raised in a test browser: a scripted visualViewport
 * stands in for it (the height, scale and pan an iPhone reports), and the real code and CSS
 * answer. What it proves: the diary's composer ends inside the visible area at scale 1 and on
 * a zoomed page, at the top of the pan and at the bottom of it. What it does not: that iOS
 * pans and zooms as the script does, nor why the page zooms on the device.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { mockSignedIn, seedSession } from './support/fixtures'

/** The keyboard's height in screen px (a Telegram iPhone keyboard is about 300). */
const KEYBOARD = 300

/** Replace `window.visualViewport` with a scriptable one, before the app reads it. */
async function scriptVisualViewport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = window.visualViewport
    if (!real) throw new Error('this browser has no visualViewport')
    const fake = new EventTarget()
    const own: Partial<Record<'height' | 'scale' | 'offsetTop', number>> = {}
    for (const key of ['width', 'height', 'scale', 'offsetTop', 'offsetLeft'] as const) {
      Object.defineProperty(fake, key, {
        get: () => (own as Record<string, number | undefined>)[key] ?? real[key],
      })
    }
    Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true })
    ;(window as unknown as Record<string, unknown>).__scriptVisualViewport = (
      next: Partial<Record<'height' | 'scale' | 'offsetTop', number>>,
    ) => {
      Object.assign(own, next)
      fake.dispatchEvent(new Event('resize'))
      fake.dispatchEvent(new Event('scroll'))
    }
  })
}

/** What the visual viewport reports with the keyboard open at `scale`, panned by `pan` (0..1 of its range). */
async function openKeyboard(page: Page, scale: number, pan: number): Promise<void> {
  const screen = page.viewportSize()!.height
  // css px of the zoomed page: screen px / scale.
  const height = (screen - KEYBOARD) / scale
  const offsetTop = pan * (screen / scale - height)
  await page.evaluate(
    (next) =>
      (window as unknown as { __scriptVisualViewport: (n: object) => void }).__scriptVisualViewport(
        next,
      ),
    { height, scale, offsetTop },
  )
}

async function composerEdgesInVisibleArea(
  page: Page,
): Promise<{ top: number; bottom: number; from: number; to: number }> {
  return page.evaluate(() => {
    const vv = window.visualViewport!
    const box = document.querySelector('.composer')!.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, from: vv.offsetTop, to: vv.offsetTop + vv.height }
  })
}

test.describe('the diary composer with the keyboard open (FE-339)', () => {
  // The mobile build drops the keyboard state on a route change (K3f): open the diary directly.
  for (const [scale, label] of [
    [1, 'at scale 1'],
    [1.143, 'on a page zoomed to 1.143 (16/14, the iOS auto-zoom factor)'],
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
        await expect
          .poll(async () => {
            const edges = await composerEdgesInVisibleArea(page)
            return edges.bottom <= edges.to + 1 && edges.top >= edges.from - 1
          })
          .toBe(true)
      })
    }
  }

  test('a zoom alone is not a keyboard', async ({ page }) => {
    await scriptVisualViewport(page)
    const api = await mockApi(page)
    mockSignedIn(api)
    await seedSession(page)
    await page.goto('/user/diary')
    await expect(page.locator('.composer')).toBeVisible()

    const screen = page.viewportSize()!.height
    await page.evaluate(
      (next) =>
        (
          window as unknown as { __scriptVisualViewport: (n: object) => void }
        ).__scriptVisualViewport(next),
      { height: screen / 1.143, scale: 1.143, offsetTop: 0 },
    )

    await expect(page.locator('html')).not.toHaveClass(/is-keyboard-open/)
  })
})
