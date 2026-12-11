/**
 * The skin package on the page (FE-230). The smoke build carries the
 * synthetic package of scripts/make-test-skin.mjs; every project runs with
 * reducedMotion: 'reduce' (playwright.config.ts). The `smoke-alt` project
 * runs the build of the package made with --alt-layouts (FE-341).
 */
import { LAYOUT_FAMILIES } from '../scripts/lib/skin-package.mjs'
import { expect, test } from './support/test'
import { mockApi } from './support/api'

/** A CSS time in ms: the minifier writes 120ms as .12s. */
const ms = (time: string): number =>
  time.endsWith('ms') ? Number(time.slice(0, -2)) : Number(time.slice(0, -1)) * 1000

test('reduced motion outranks a skin that sets motion tokens', async ({ page }) => {
  await mockApi(page)
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))

  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()

  const token = (name: string): Promise<number> =>
    page
      .evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
      .then(ms)
  // The skin's own value reaches the page (a token outside the reduced-motion set) ...
  expect(
    await token('--velo-dur-pulse'),
    'the smoke build needs the synthetic skin: node scripts/make-test-skin.mjs public/skin',
  ).toBe(777)
  // ... and its --velo-dur-fast (999ms) loses to the reduced-motion value.
  expect(await token('--velo-dur-fast')).toBe(120)
})

// The other specs of `smoke-alt` check what holds in either layout mode, so a
// build that lost the mode would pass them all: this is what says the run drew
// the layouts it is for.
test("the build draws the run's layout mode on every family of screens", async ({
  page,
}, testInfo) => {
  const mode = (testInfo.project.metadata as { layout?: string }).layout ?? 'classic'
  await mockApi(page)
  await page.goto('/')
  for (const family of LAYOUT_FAMILIES) {
    await expect(page.locator('html')).toHaveAttribute(`data-layout-${family}`, mode)
  }
})

test('a photo still on its way: preloaded, and no flat color stands in (FE-426)', async ({
  page,
}) => {
  await mockApi(page)
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  // The photo never arrives; `load` would wait for its preload.
  await page.route('**/bg/background.webp', () => {})

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()

  const ground = (): Promise<string> =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await expect(page.locator('head link[rel="preload"][as="image"]')).toHaveAttribute(
    'href',
    '/bg/background.webp',
  )
  expect(await ground()).toBe('rgba(0, 0, 0, 0)')
  // The hold over, the skin's flat color is the fallback again.
  await page.evaluate(() => document.body.getAnimations().forEach((a) => a.finish()))
  expect(await ground()).not.toBe('rgba(0, 0, 0, 0)')
})
