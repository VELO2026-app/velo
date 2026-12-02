/**
 * The web stub (FE-293) in a real browser: an instance with login_email off
 * shows a signed-out browser visitor the way to the bot instead of the
 * sign-in; the web console keeps its sign-in. The unit tests hold the gate
 * (App.test.ts) and the screen's states (WebStubView.test.ts); this file
 * holds what only a browser shows: the keyboard, the clipboard, the layout
 * on a 320 px phone and the QR code from 744 px.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'

/** The instance's bot: a 32-character name, the longest Telegram allows. */
const BOT = 'velo_practice_space_meetings_bot'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

test.beforeEach(async ({ page }) => {
  await mockApi(page)
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  await page.route('**/config.json', (route) =>
    route.fulfill({
      json: {
        telegramBotUrl: `https://t.me/${BOT}`,
        locales: 'ru,en,uk',
        options: { login_email: 'false', telegram: 'true' },
      },
    }),
  )
})

for (const width of [320, 390]) {
  test(`a ${width} px phone: the way to the bot fits, no QR code`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 })
    await page.goto('/user/diary')

    const stub = page.getByTestId('web-stub')
    await expect(stub.getByRole('link', { name: 'Open in Telegram' })).toBeVisible()
    await expect(stub.getByRole('link', { name: `@${BOT}` })).toBeVisible()
    await expect(page.getByTestId('web-stub-qr')).toHaveCount(0)
    // The long name wraps after an underscore instead of widening the page.
    const overflow = await stub.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBe(0)
  })
}

test('the keyboard copies the @name and the screen says so', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  // FE-306: the stub is on screen before the router's first navigation ends
  // (`/` goes to /user/dashboard once that screen's chunk has loaded). When the
  // navigation ends, the app blurs the focused element (useViewportGeometry:
  // the keyboard closes on every navigation). A button focused before that
  // loses focus, Enter goes to the page body, and the status stays empty.
  // Wait for the navigation, then focus.
  await expect(page).toHaveURL(/\/user\/dashboard$/)
  const copy = page.getByRole('button', { name: 'Copy the bot name' })
  await expect(copy).toBeVisible()
  await copy.focus()
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('web-stub').getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`@${BOT}`)
})

test('a laptop: the QR code next to the button', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')

  await expect(page.getByTestId('web-stub-qr')).toBeVisible()
  await expect(page.getByText('Or point your phone camera at the QR code')).toBeVisible()
})

// FE-297: the address of an e-mail's "Open" button is the one the router and
// the sign-in destination really see; the link must reach the bot through them.
test('/open/<value>: the button, the name and the QR code lead to the bot with the value', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/open/open_wallet')

  const stub = page.getByTestId('web-stub')
  const link = `https://t.me/${BOT}?startapp=open_wallet`
  await expect(stub.getByRole('link', { name: 'Open in Telegram' })).toHaveAttribute('href', link)
  await expect(stub.getByRole('link', { name: `@${BOT}` })).toHaveAttribute('href', link)
  await expect(page.getByTestId('web-stub-qr')).toBeVisible()
})

test('the web console keeps its sign-in', async ({ page }) => {
  await page.goto('/admin')

  await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
  await expect(page.getByTestId('web-stub')).toHaveCount(0)
})
