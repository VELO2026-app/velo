/**
 * The diary composer drops toward the keyboard only when a keyboard is there (FE-351).
 *
 * The composer rides 20 px lower while the keyboard is up (36 px off the screen edge at rest,
 * 16 with the keyboard). The drop used to follow the field's focus, so on desktop (Telegram
 * Desktop, a browser: no keyboard) the composer jumped 20 px on every focus. It follows the
 * keyboard signal now (`html.is-keyboard-open`, from `useViewportGeometry`).
 *
 * A test browser cannot raise a soft keyboard: a scripted visualViewport stands in for it (the
 * height a keyboard leaves, see support/scripted-viewport.ts), and the real code and CSS answer.
 * What it proves: the composer's offset in three states (rest, focus without a keyboard, focus
 * with one), on a desktop and on a touch profile, and that it moves once, never up and down,
 * between them. What it does not: that iOS or Android report the keyboard at the moment the
 * script does, nor the frames between a real focus and a real keyboard.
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

/** How far the keyboard state lifts the composer's offset by: 36 px at rest, 16 px with a keyboard. */
const DROP = 20

/** Offsets within half a pixel are equal (layout units are 1/64 px). */
const EPSILON = 0.5

/** The composer's distance (px) from the bottom edge of the diary screen. */
async function composerOffset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const feed = document.querySelector('.diary-feed')!.getBoundingClientRect()
    const composer = document.querySelector('.diary-feed__composer')!.getBoundingClientRect()
    return feed.bottom - composer.bottom
  })
}

/** The feed's bottom padding, and what it has to be: from the screen's edge to the pill's top, plus 8 px. */
async function feedClearance(page: Page): Promise<{ padding: number; needed: number }> {
  return page.evaluate(() => {
    const screen = document.querySelector('.diary-feed')!.getBoundingClientRect()
    const pill = document.querySelector('.diary-feed__composer')!.getBoundingClientRect()
    const body = document.querySelector('.diary-feed__body')!
    return {
      padding: Number.parseFloat(getComputedStyle(body).paddingBottom),
      needed: screen.bottom - pill.top + 8,
    }
  })
}

/** Script the keyboard open or shut: the visual viewport loses its height, or gets it back. */
async function setKeyboard(page: Page, open: boolean): Promise<void> {
  const screen = page.viewportSize()!.height
  await setVisualViewport(page, {
    height: open ? screen - KEYBOARD : screen,
    scale: 1,
    offsetTop: 0,
  })
}

/** Signed in, the diary open, the composer on screen. The mobile build drops the keyboard state on a route change (K3f), so open it directly. */
async function openDiary(page: Page): Promise<void> {
  await scriptVisualViewport(page)
  const api = await mockApi(page)
  mockSignedIn(api)
  await seedSession(page)
  await page.goto('/user/diary')
  await expect(page.locator('.composer')).toBeVisible()
}

/** Record the composer's offset on every frame until {@link stopSampling}. */
async function startSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __offsets: number[]; __sampling: boolean }
    const read = (): number =>
      document.querySelector('.diary-feed')!.getBoundingClientRect().bottom -
      document.querySelector('.diary-feed__composer')!.getBoundingClientRect().bottom
    w.__offsets = [read()]
    w.__sampling = true
    const tick = (): void => {
      if (!w.__sampling) return
      w.__offsets.push(read())
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** Stop recording and return the offsets, one per frame, plus one last reading taken now (a frame may not have run since the state last changed). */
async function stopSampling(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __offsets: number[]; __sampling: boolean }
    w.__sampling = false
    w.__offsets.push(
      document.querySelector('.diary-feed')!.getBoundingClientRect().bottom -
        document.querySelector('.diary-feed__composer')!.getBoundingClientRect().bottom,
    )
    return w.__offsets
  })
}

/** True when the series never goes up (`dir` -1) or never goes down (`dir` 1): one move, no up-and-down. */
function isMonotone(series: number[], dir: 1 | -1): boolean {
  return series.every((value, i) => i === 0 || (value - series[i - 1]!) * dir >= -EPSILON)
}

test.describe('desktop: no touch, no keyboard (FE-351)', () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 420, height: 760 } })

  test('focusing the field does not move the composer', async ({ page }) => {
    await openDiary(page)
    const rest = await composerOffset(page)
    expect(rest).toBeGreaterThan(DROP)

    await page.locator('.composer textarea').click()

    // The field took focus and the composer is in its writing look...
    await expect(page.locator('.composer textarea')).toBeFocused()
    await expect(page.locator('.composer')).toHaveClass(/composer--composing/)
    // ...with no keyboard in sight, and the offset exactly where it was.
    await expect(page.locator('html')).not.toHaveClass(/is-keyboard-open/)
    expect(Math.abs((await composerOffset(page)) - rest)).toBeLessThan(EPSILON)

    // Leaving the field moves nothing either.
    await page.locator('.composer textarea').blur()
    await expect(page.locator('.composer')).not.toHaveClass(/composer--composing/)
    expect(Math.abs((await composerOffset(page)) - rest)).toBeLessThan(EPSILON)
  })

  test('a growing draft takes the feed clearance with it, without a loop', async ({ page }) => {
    await openDiary(page)
    const rest = await feedClearance(page)

    await page.locator('.composer textarea').fill('one\ntwo\nthree\nfour')

    await expect.poll(async () => (await feedClearance(page)).padding).toBeGreaterThan(rest.padding)
    await expect
      .poll(async () => {
        const { padding, needed } = await feedClearance(page)
        return Math.abs(padding - needed)
      })
      .toBeLessThan(EPSILON)
    expect(await resizeObserverLoops(page)).toBe(0)
  })
})

test.describe('touch: the keyboard comes and goes (FE-351)', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 412, height: 800 } })

  test.afterEach(async ({ page }) => expect(await resizeObserverLoops(page)).toBe(0))

  test('focus alone keeps the offset; the keyboard drops the composer once', async ({ page }) => {
    await openDiary(page)
    const rest = await composerOffset(page)
    expect(rest).toBeGreaterThan(DROP)

    await startSampling(page)
    await page.locator('.composer textarea').tap()
    await expect(page.locator('.composer textarea')).toBeFocused()
    // Focus with the keyboard still on its way: nothing moved.
    await expect(page.locator('html')).not.toHaveClass(/is-keyboard-open/)
    expect(Math.abs((await composerOffset(page)) - rest)).toBeLessThan(EPSILON)

    await setKeyboard(page, true)
    await expect(page.locator('html')).toHaveClass(/is-keyboard-open/)
    await expect
      .poll(async () => Math.abs((await composerOffset(page)) - (rest - DROP)))
      .toBeLessThan(EPSILON)

    const offsets = await stopSampling(page)
    // Frame by frame: rest first, the dropped offset last, and the offset never went back up between them.
    expect(Math.abs(offsets[0]! - rest)).toBeLessThan(EPSILON)
    expect(Math.abs(offsets.at(-1)! - (rest - DROP))).toBeLessThan(EPSILON)
    expect(isMonotone(offsets, -1)).toBe(true)
  })

  test('the keyboard shutting brings the composer back once', async ({ page }) => {
    await openDiary(page)
    const rest = await composerOffset(page)
    await page.locator('.composer textarea').tap()
    await setKeyboard(page, true)
    await expect
      .poll(async () => Math.abs((await composerOffset(page)) - (rest - DROP)))
      .toBeLessThan(EPSILON)

    await startSampling(page)
    // A swipe-down dismiss: the keyboard goes, the field keeps its focus.
    await setKeyboard(page, false)
    await expect(page.locator('html')).not.toHaveClass(/is-keyboard-open/)
    await expect
      .poll(async () => Math.abs((await composerOffset(page)) - rest))
      .toBeLessThan(EPSILON)

    const offsets = await stopSampling(page)
    expect(Math.abs(offsets[0]! - (rest - DROP))).toBeLessThan(EPSILON)
    expect(Math.abs(offsets.at(-1)! - rest)).toBeLessThan(EPSILON)
    expect(isMonotone(offsets, 1)).toBe(true)
    // The field is still the focused one: the offset followed the keyboard, not the focus.
    await expect(page.locator('.composer textarea')).toBeFocused()
  })
})
