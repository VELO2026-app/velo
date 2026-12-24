/**
 * FE-343: the interface does not scale by gesture (owner decision 04.12.2026).
 *
 * What a real engine shows and happy-dom cannot: the viewport tag as the page
 * serves it after launch.ts has run, the `touch-action` the engine computes on
 * the root, and the events in a real TouchEvent/Event pipeline. Runs on the
 * Chromium phone of the `smoke` project (CI) and on WebKit with an iPhone
 * profile (`smoke-webkit`, on demand: `pnpm exec playwright test
 * --project=smoke-webkit`) -- WebKit is the engine that ignores
 * `user-scalable=no`, so it is the one the lock exists for.
 *
 * A real two-finger pinch cannot be made in Playwright's WebKit (its touch
 * API is a tap): the cancel of the gesture events and of a two-finger
 * touchmove is proven here with dispatched events, and the owner checks the
 * pinch itself on an iPhone (FE-343).
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { freezeClock, makeUser, mockSignedIn, seedSession } from './support/fixtures'

/** What the page says about the lock, read in the engine under test. */
interface Probe {
  viewport: string
  touchAction: string
}

async function openApp(page: Page): Promise<void> {
  await mockApi(page)
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  await page.goto('/')
  // The signed-out screen of any skin has a button; the lock is installed
  // before the app module, so this only waits for the page to be up.
  await expect(page.locator('button').first()).toBeVisible()
}

test('the page serves a viewport tag with the scaling off and the root takes no double tap', async ({
  page,
}) => {
  await openApp(page)

  const probe = await page.evaluate<Probe>(() => ({
    viewport: document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? '',
    touchAction: getComputedStyle(document.documentElement).touchAction,
  }))

  expect(probe.viewport).toContain('user-scalable=no')
  expect(probe.viewport).toContain('maximum-scale=1.0')
  // launch.ts adds viewport-fit=cover outside Telegram and must keep the rest.
  expect(probe.viewport).toContain('initial-scale=1.0')
  expect(probe.touchAction).toBe('manipulation')
})

test('the WebKit gesture events are cancelled on the page', async ({ page }) => {
  await openApp(page)

  const prevented = await page.evaluate(() => {
    const target = document.querySelector('button') ?? document.body
    return ['gesturestart', 'gesturechange', 'gestureend'].map((type) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      target.dispatchEvent(event)
      return event.defaultPrevented
    })
  })

  expect(prevented).toEqual([true, true, true])
})

test('a two-finger touchmove is cancelled, a one-finger touchmove (scroll) is not', async ({
  page,
}) => {
  await openApp(page)

  const result = await page.evaluate(() => {
    const target = document.querySelector('button') ?? document.body
    // WebKit has no public Touch constructor: its document.createTouch builds
    // one (not in lib.dom's types). Chromium has the constructor.
    const legacy = document as unknown as {
      createTouch?: (view: Window, el: EventTarget, id: number, ...xy: number[]) => Touch
      createTouchList?: (...touches: Touch[]) => TouchList
    }
    const { createTouch, createTouchList } = legacy
    const touchAt = (id: number): Touch => {
      const x = 10 + id * 20
      if (createTouch) return createTouch.call(document, window, target, id, x, 10, x, 10)
      return new Touch({ identifier: id, target, clientX: x, clientY: 10 })
    }
    const move = (fingers: number): boolean => {
      const list = Array.from({ length: fingers }, (_, id) => touchAt(id))
      // WebKit wants a TouchList, Chromium an array.
      const touches = createTouchList ? createTouchList.call(document, ...list) : list
      const init = { touches, targetTouches: touches, changedTouches: touches }
      const event = new TouchEvent('touchmove', {
        ...(init as unknown as TouchEventInit),
        bubbles: true,
        cancelable: true,
      })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    return { one: move(1), two: move(2), three: move(3) }
  })

  expect(result).toEqual({ one: false, two: true, three: true })
})

/** A screen of a signed-in user and the box the app scrolls in there (not <html>). */
const SCROLL_BOXES = [
  { name: 'the dashboard', path: '/user/dashboard', box: 'main.mobile-layout__main' },
  { name: 'the diary feed', path: '/user/diary', box: '.diary-feed__body' },
]

for (const { name, path, box } of SCROLL_BOXES) {
  test(`${name}: the box the app scrolls in takes no double tap itself`, async ({ page }) => {
    const api = await mockApi(page)
    mockSignedIn(api, makeUser())
    await seedSession(page)
    await freezeClock(page)
    await page.goto(path)
    await expect(page.locator(box)).toBeVisible()

    // WebKit may not carry the root's touch-action into a scroll container: the
    // box that scrolls holds it itself, and so does every other scroll box
    // (a component may narrow it to none / pan-y, never leave it at auto).
    const seen = await page.evaluate((selector) => {
      const touchAction = (el: Element): string => getComputedStyle(el).touchAction
      const boxes = [...document.querySelectorAll('body *')].filter((el) =>
        /auto|scroll|overlay/.test(getComputedStyle(el).overflowY),
      )
      return {
        box: touchAction(document.querySelector(selector)!),
        scrollBoxesAtAuto: boxes
          .filter((el) => touchAction(el) === 'auto')
          .map((el) => el.className),
      }
    }, box)

    expect(seen).toEqual({ box: 'manipulation', scrollBoxesAtAuto: [] })
  })
}
