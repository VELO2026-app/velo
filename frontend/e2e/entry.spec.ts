/**
 * Entry scenarios (FE-157 5A.2): the splash, then the first screen a new and a
 * returning user lands on -- in a browser tab and inside Telegram.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import {
  makeUser,
  mockSignedIn,
  seedSession,
  stubTelegram,
  acceptLegalDocuments,
  LEGAL_CONSENT,
  serveLegalDocuments,
} from './support/fixtures'
import { settle, trackApi } from './support/settle'

/**
 * How far the late-traffic check runs the app's clock ahead: two ticks of the
 * 30 s role-freshness poll (useRoleFreshness.ts), the longest timer the app
 * arms without a session, and past every one-shot delay (the data prefetch's
 * delay and idle cap, the 15 s request timeout). Fake time: costs no wall time.
 */
const APP_TIMERS_HORIZON_MS = 60_000

/** One animation frame in which the splash and the screen after it coexist. */
interface Handover {
  next: string
  nextShown: boolean
  logoShown: boolean
  spinnerShown: boolean
}

/**
 * Record every frame of the splash -> first screen change (FE-426): what of
 * the leaving splash is still drawn over the arriving screen.
 */
async function watchHandover(page: Page): Promise<() => Promise<Handover[]>> {
  await page.addInitScript(() => {
    const frames: Handover[] = []
    Object.assign(window, { __handover: frames })
    const shown = (el: Element | null | undefined): boolean => {
      if (!el || getComputedStyle(el).visibility === 'hidden') return false
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (Number(getComputedStyle(node).opacity) === 0) return false
      }
      return true
    }
    const sample = (): void => {
      const stages = [...(document.querySelector('.app-frame')?.children ?? [])]
      const splash = stages.find((el) => el.classList.contains('loading'))
      const next = stages.find((el) => el !== splash)
      if (splash && next) {
        frames.push({
          next: next.classList[0] ?? '',
          nextShown: shown(next),
          logoShown: shown(splash.querySelector('.loading__logo')),
          spinnerShown: shown(splash.querySelector('.loading__spinner')),
        })
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  return () => page.evaluate(() => (window as unknown as { __handover: Handover[] }).__handover)
}

test.describe('splash handover', () => {
  test('to the dashboard: nothing of the splash is drawn over it', async ({ page }) => {
    const api = await mockApi(page)
    mockSignedIn(api)
    await seedSession(page)
    const handover = await watchHandover(page)

    await page.goto('/')
    // The screen first: before the app mounts there is no splash either.
    await expect(page.locator('.app-frame > .mobile-layout')).toBeVisible()
    await expect(page.getByTestId('splash')).toHaveCount(0)

    const frames = await handover()
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.filter((f) => f.nextShown && (f.logoShown || f.spinnerShown))).toEqual([])
  })

  test('to the login screen: nothing of the splash is drawn over it', async ({ page }) => {
    await mockApi(page)
    const handover = await watchHandover(page)

    await page.goto('/')
    await expect(page.getByTestId('login')).toBeVisible()
    await expect(page.getByTestId('splash')).toHaveCount(0)

    const frames = await handover()
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.filter((f) => f.nextShown && (f.logoShown || f.spinnerShown))).toEqual([])
  })

  test('to Welcome: the shared logo crossfades, the spinner leaves at once', async ({ page }) => {
    const api = await mockApi(page)
    mockSignedIn(api, makeUser({ onboarding_completed: false }))
    await seedSession(page)
    const handover = await watchHandover(page)

    await page.goto('/')
    await expect(page.getByTestId('welcome')).toBeVisible()
    await expect(page.getByTestId('splash')).toHaveCount(0)

    const frames = await handover()
    expect(frames.some((f) => f.next === 'welcome' && f.nextShown && f.logoShown)).toBe(true)
    expect(frames.filter((f) => f.nextShown && f.spinnerShown)).toEqual([])
  })
})

test.describe('browser tab', () => {
  test('returning user: splash, then the dashboard', async ({ page }) => {
    const api = await mockApi(page)
    mockSignedIn(api)
    // Held back so the splash is observable.
    api.on('GET', '/api/v1/users/me', () => ({ body: makeUser(), delayMs: 600 }))
    await seedSession(page)

    await page.goto('/')
    // The splash and its heading stand for the whole restore, in the language
    // the device has by then (the profile's language, English here, comes in
    // with users/me and only a few frames ahead of the dashboard: FE-431
    // loads the student catalog in the same step as the first route).
    await expect(page.getByTestId('splash').getByRole('heading')).toBeAttached()

    await expect(page).toHaveURL(/\/user\/dashboard$/)
    await expect(page.getByTestId('splash')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Loading' })).toHaveCount(0)
    expect(api.unhandled).toEqual([])
  })

  test('no session: the Telegram login screen, no session restore', async ({ page }) => {
    const api = await mockApi(page)
    // No account yet, so the copy language is the device hint, not a profile's.
    await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))

    await page.goto('/')

    await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
    // Only the session restore is asserted here; "no traffic at all" is the next test.
    expect(api.calls).not.toContain('GET /api/v1/users/me')
  })

  // The idle data prefetch (src/router/dataPrefetch.ts) is gated on a session:
  // the login screen must not call bookings, notifications, practices or diary.
  test('no session: no late API traffic once the network settles', async ({ page }) => {
    const api = await mockApi(page)
    const tracker = trackApi(page)
    await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
    // The page's timers run on Playwright's clock: real time until runFor.
    await page.clock.install()

    await page.goto('/')

    await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
    // A late request (deferred prefetch, retry timer, poll) is armed on a timer:
    // fire every timer due within the horizon now, then wait for the API to go
    // quiet so a request those timers sent is counted before the assertion.
    await page.clock.runFor(APP_TIMERS_HORIZON_MS)
    await settle(page, tracker)
    expect(api.calls).toEqual([])
  })
})

test.describe('inside Telegram', () => {
  test('new user: Welcome, the onboarding carousel, then the dashboard', async ({ page }) => {
    const api = await mockApi(page)
    const fresh = makeUser({ onboarding_completed: false })
    mockSignedIn(api, fresh)
    api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user: fresh })
    api.on('PATCH', '/api/v1/users/me', makeUser({ onboarding_completed: true }))
    // The onboarding's request step reads the shown topics (BE-390); an empty
    // list leaves its own-variant pick alone, and Done passes with no pick.
    api.on('GET', '/api/v1/topics', { topics: [] })
    api.on('GET', '/api/v1/users/me/legal-consents', { consents: [] })
    api.on('POST', '/api/v1/users/me/legal-consents', { consents: [] })
    await serveLegalDocuments(page)

    await page.goto(await stubTelegram(page))

    // Signed in via the stub's initData, flag not set -> Welcome.
    await page.getByRole('button', { name: 'Log in' }).click()
    const slides = page.getByRole('slider', { name: 'Slides' })
    await expect(slides).toBeVisible()
    expect(api.bodies('POST', '/api/v1/auth/telegram')).toEqual([
      { init_data: expect.stringContaining('hash=e2e-stub') },
    ])

    // The dots jump the intro slides; the date step holds until a date is chosen.
    await slides.press('End')
    const next = page.getByRole('button', { name: 'Next' })
    await expect(next).toBeDisabled()
    await page.getByRole('button', { name: 'Choose a date' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await next.click()
    await next.click()
    // The documents close the onboarding (FE-195).
    await acceptLegalDocuments(page)

    await expect(page).toHaveURL(/\/user\/dashboard/)
    // The address is the dashboard's under the onboarding too: the finish is the PATCH.
    await expect
      .poll(() => api.bodies('PATCH', '/api/v1/users/me'))
      .toEqual([expect.objectContaining({ onboarding_completed: true, birth_date: '2000-01-01' })])
    expect(api.bodies('POST', '/api/v1/users/me/legal-consents')).toEqual([LEGAL_CONSENT])
    await expect(page.getByTestId('legal-step')).toHaveCount(0)
    expect(api.unhandled).toEqual([])
  })

  test('returning user: straight to the dashboard, no Welcome', async ({ page }) => {
    const api = await mockApi(page)
    mockSignedIn(api)
    api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user: makeUser() })

    await page.goto(await stubTelegram(page))

    await expect(page).toHaveURL(/\/user\/dashboard/)
    await expect(page.getByRole('button', { name: 'Log in' })).toHaveCount(0)
    expect(api.unhandled).toEqual([])
  })
})
