/**
 * A start that cannot go on by itself (FE-474): the instance config does not
 * come (a dropped request, or the app's HTML in the file's place), the Telegram
 * script does not come, the sign-in gets no answer. Each shows its screen with
 * an action, and the app opens once the request works.
 *
 * A browser test because the first two happen before the app's code is
 * imported, on markup and styles of index.html, and all three end in a page
 * that has to come back up.
 */
import type { Route } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, stubTelegram } from './support/fixtures'

const TELEGRAM_SCRIPT = 'https://telegram.org/js/telegram-web-app.js'
const session = { session_token: 'tg-token', user: makeUser() }

test.describe('a start that fails, then recovers', () => {
  // Once it works, `vite preview` answers the request itself: 404, no config.
  const failures = [
    ['the request is dropped', (route: Route) => route.abort('connectionfailed')],
    [
      'nginx answers with index.html',
      (route: Route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    ],
  ] as const

  for (const [name, fail] of failures) {
    test(`/config.json: ${name}: no app, Retry, then the app`, async ({ page, crashes }) => {
      crashes.allow({
        reason: 'FE-474: the failed request and its screen are the point of this test',
        screen: ['screen-error'],
        console: [/Failed to load resource/],
      })
      await mockApi(page)
      let online = false
      await page.route('**/config.json', (route) => (online ? route.continue() : fail(route)))

      await page.goto('/')

      const start = page.locator('#velo-boot')
      await expect(start.getByRole('heading', { name: 'Failed to load' })).toBeVisible()
      await expect(page.locator('#app > *')).toHaveCount(0)

      online = true
      await start.getByRole('button', { name: 'Retry' }).click()

      await expect(page.getByTestId('login')).toBeVisible()
      await expect(start).toHaveCount(0)
    })
  }

  test('the Telegram script does not come: the way back to the bot, Retry, then the app', async ({
    page,
    crashes,
  }) => {
    crashes.allow({
      reason: 'FE-474: the dropped script and its screen are the point of this test',
      screen: ['screen-error'],
      console: [/Failed to load resource/],
    })
    const api = await mockApi(page)
    mockSignedIn(api)
    api.on('POST', '/api/v1/auth/telegram', session)
    await page.route('**/config.json', (route) =>
      route.fulfill({ json: { telegramBotUrl: 'https://t.me/e2e_bot' } }),
    )
    const launch = await stubTelegram(page)
    let online = false
    await page.route(TELEGRAM_SCRIPT, (route) =>
      online ? route.fallback() : route.abort('connectionfailed'),
    )

    await page.goto(launch)

    const start = page.locator('#velo-boot')
    await expect(start.getByRole('heading', { name: 'Telegram is not responding' })).toBeVisible()
    await expect(start.getByRole('link', { name: 'Back to the bot' })).toHaveAttribute(
      'href',
      'https://t.me/e2e_bot',
    )
    // The app was not started as a browser one behind it.
    await expect(page.locator('#app > *')).toHaveCount(0)
    expect(api.calls).toEqual([])

    online = true
    await start.getByRole('button', { name: 'Retry' }).click()

    await expect(page).toHaveURL(/\/user\/dashboard/)
    await expect(start).toHaveCount(0)
  })

  test('the sign-in gets no answer: Retry, then the app', async ({ page, crashes }) => {
    crashes.allow({
      reason: 'FE-474: the dropped sign-in and its error screen are the point of this test',
      api: [{ method: 'POST', path: /^\/api\/v1\/auth\/telegram$/, status: 'network' }],
      screen: ['screen-error'],
      console: [/Failed to load resource/],
    })
    const api = await mockApi(page)
    mockSignedIn(api)
    let online = false
    api.on('POST', '/api/v1/auth/telegram', () => (online ? { body: session } : { abort: true }))

    await page.goto(await stubTelegram(page))

    const failed = page.locator('#app').getByTestId('screen-error')
    await expect(failed).toBeVisible()

    online = true
    // Its only button: the app has no language to go by yet, so no name here.
    await failed.getByRole('button').click()

    await expect(page).toHaveURL(/\/user\/dashboard/)
  })
})
