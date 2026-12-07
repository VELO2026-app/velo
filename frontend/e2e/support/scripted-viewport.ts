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
import type { CrashAllowance } from './allowance'

/** The three numbers a spec scripts; everything else is read from the real viewport. */
export type ScriptedViewport = Partial<Record<'height' | 'scale' | 'offsetTop', number>>

/** Replace `window.visualViewport` with a scriptable one, before the app reads it. */
export async function scriptVisualViewport(page: Page): Promise<void> {
  await page.addInitScript(() => {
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

/**
 * The crash detector's allowance for a scripted keyboard in WebKit (the on-demand run; Chromium
 * reports none): pass it to `crashes.allow` in a spec that opens the keyboard on the diary.
 *
 * The keyboard shrinks the feed body, its ResizeObserver rewrites the composer clearance
 * (DiaryFeedView: refreshComposerClearance), and the body's padding changes one observer pass too
 * late, which WebKit reports as an uncaught "ResizeObserver loop" exception. It predates FE-351:
 * the old code does the same when the field is focused before the keyboard comes, which is what a
 * real device does. Only this text, only in WebKit.
 */
export const KEYBOARD_RESIZE_OBSERVER_LOOP: CrashAllowance = {
  reason:
    'known: DiaryFeedView rewrites the composer clearance inside the ResizeObserver of the feed body, so WebKit reports a loop when the keyboard opens or shuts (FE-351 tail)',
  browsers: ['webkit'],
  errors: [/^: ResizeObserver loop completed with undelivered notifications\.$/],
}
