/**
 * A scriptable `window.visualViewport` for the specs that need the on-screen keyboard.
 *
 * A test browser cannot raise a soft keyboard. What the app reads of the keyboard is the
 * visual viewport (height, pinch scale, pan) and its `resize` / `scroll` events
 * (`useViewportGeometry`), so a spec replaces the viewport with one it drives and the real
 * code and CSS answer. What this proves: the app's reaction to the numbers a keyboard makes
 * the viewport report. What it does not: that a real keyboard, iOS or Android, reports them
 * in that order and at that moment.
 */
import type { Page } from '@playwright/test'

/** The three numbers a spec scripts; everything else is read from the real viewport. */
export type ScriptedViewport = Partial<Record<'height' | 'scale' | 'offsetTop', number>>

/**
 * Replace `window.visualViewport` with a scriptable one, before the app reads it, and count the
 * "ResizeObserver loop" errors (see {@link resizeObserverLoops}): WebKit throws them at the crash
 * detector too, Chromium only fires the window's `error` event.
 */
export async function scriptVisualViewport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = window as unknown as { __resizeObserverLoops: number }
    seen.__resizeObserverLoops = 0
    window.addEventListener('error', (event) => {
      if (event.message.includes('ResizeObserver loop')) seen.__resizeObserverLoops += 1
    })
    const real = window.visualViewport
    if (!real) throw new Error('this browser has no visualViewport')
    const fake = new EventTarget()
    const own: ScriptedViewport = {}
    for (const key of ['width', 'height', 'scale', 'offsetTop', 'offsetLeft'] as const) {
      Object.defineProperty(fake, key, {
        get: () => (own as Record<string, number | undefined>)[key] ?? real[key],
      })
    }
    Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true })
    ;(window as unknown as Record<string, unknown>).__scriptVisualViewport = (
      next: ScriptedViewport,
    ) => {
      Object.assign(own, next)
      fake.dispatchEvent(new Event('resize'))
      fake.dispatchEvent(new Event('scroll'))
    }
  })
}

/** Set what the scripted visual viewport reports and fire its resize and scroll events. */
export async function setVisualViewport(page: Page, next: ScriptedViewport): Promise<void> {
  await page.evaluate(
    (values) =>
      (
        window as unknown as { __scriptVisualViewport: (n: ScriptedViewport) => void }
      ).__scriptVisualViewport(values),
    next,
  )
}

/** How many "ResizeObserver loop" errors the page has seen since {@link scriptVisualViewport}. */
export async function resizeObserverLoops(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __resizeObserverLoops: number }).__resizeObserverLoops,
  )
}
