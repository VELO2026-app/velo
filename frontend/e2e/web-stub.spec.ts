/**
 * The web stub (FE-293) in a real browser: an instance with login_email off
 * shows a signed-out browser visitor the way to the bot instead of the
 * sign-in; the web console keeps its sign-in. At a computer (FE-411) it is the
 * other way round: a guest gets the sign-in, and a signed-in account without
 * the master or admin role gets the stub instead of the app. The unit tests
 * hold the gate (App.test.ts) and the screen's states (WebStubView.test.ts);
 * this file holds what only a browser shows: the keyboard, the clipboard, the
 * layout on a 320 px phone, the QR code from 744 px and the media queries that
 * tell a phone from a computer.
 */
import { expect, test } from './support/test'
import { mockApi, type MockApi } from './support/api'
import { makeUser, mockSignedIn, paged, seedSession } from './support/fixtures'

/** The instance's bot: a 32-character name, the longest Telegram allows. */
const BOT = 'velo_practice_space_meetings_bot'

/** A phone on its side: wide enough for the QR code, too low to be a computer. */
const PHONE_ON_ITS_SIDE = { width: 844, height: 390 }

const LAPTOP = { width: 1280, height: 800 }

let api: MockApi

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

test.beforeEach(async ({ page }) => {
  api = await mockApi(page)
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
  // navigation ends, the app blurs a focused text field (useViewportGeometry:
  // the keyboard closes on every navigation); since FE-307 a button keeps its
  // focus. The wait stays: it makes the test independent of the first
  // navigation's timing.
  await expect(page).toHaveURL(/\/user\/dashboard$/)
  const copy = page.getByRole('button', { name: 'Copy the bot name' })
  await expect(copy).toBeVisible()
  await copy.focus()
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('web-stub').getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`@${BOT}`)
})

test('a wide window: the QR code next to the button', async ({ page }) => {
  await page.setViewportSize(PHONE_ON_ITS_SIDE)
  await page.goto('/')

  await expect(page.getByTestId('web-stub-qr')).toBeVisible()
  await expect(page.getByText('Or point your phone camera at the QR code')).toBeVisible()
})

// FE-297: the address of an e-mail's "Open" button is the one the router and
// the sign-in destination really see; the link must reach the bot through them.
test('/open/<value>: the button, the name and the QR code lead to the bot with the value', async ({
  page,
}) => {
  await page.setViewportSize(PHONE_ON_ITS_SIDE)
  await page.goto('/open/open_wallet')

  const stub = page.getByTestId('web-stub')
  const link = `https://t.me/${BOT}?startapp=open_wallet`
  await expect(stub.getByRole('link', { name: 'Open in Telegram' })).toHaveAttribute('href', link)
  await expect(stub.getByRole('link', { name: `@${BOT}` })).toHaveAttribute('href', link)
  await expect(page.getByTestId('web-stub-qr')).toBeVisible()
})

test.describe('a computer', () => {
  // A mouse, not a touch screen: what tells a computer from a phone.
  test.use({ viewport: LAPTOP, hasTouch: false, isMobile: false })

  test('a guest gets the sign-in, not the stub', async ({ page }) => {
    await page.goto('/')

    await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
    await expect(page.getByTestId('web-stub')).toHaveCount(0)
  })

  test('a signed-in student gets the stub with the account, not the app', async ({ page }) => {
    mockSignedIn(api)
    await seedSession(page)
    await page.goto('/user/diary')

    const stub = page.getByTestId('web-stub')
    await expect(stub.getByTestId('web-stub-account')).toBeVisible()
    await expect(stub.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await expect(stub.getByTestId('web-stub-qr')).toBeVisible()
    await expect(page.locator('.composer')).toHaveCount(0)
  })

  // FE-425 (owner 12.12): the user zone is closed to a master and an admin at a
  // computer, but a link still opens its screen: alone, with a way home. The
  // unit tests hold every link (router/openLink.test.ts); this holds the built
  // app: the lazy file loads, the shell has no tab bar, "back" leaves.
  const WAITLIST = '00000000-0000-4000-8000-0000000000c1'
  for (const [who, role, allowed, link, screen, home] of [
    [
      'a master',
      'master',
      ['user', 'master'],
      `/open/confirm_waitlist__${WAITLIST}`,
      `/user/waitlist/${WAITLIST}`,
      '/master/dashboard',
    ],
    [
      'an admin',
      'admin',
      ['user', 'master', 'admin'],
      '/open/open_support',
      '/user/support',
      '/admin/dashboard',
    ],
  ] as const) {
    test(`${who} follows ${link.split('__')[0]}: the screen alone, "back" leads home`, async ({
      page,
      crashes,
    }) => {
      crashes.allow({
        reason: 'the dashboard this test ends on is not mocked',
        api: [{ method: 'GET', path: /\/api\/v1\//, status: 404 }],
        screen: ['screen-error', 'not-found'],
      })
      mockSignedIn(api, makeUser({ role, role_switch: { allowed_roles: allowed } }))
      api.on('GET', '/api/v1/masters/me', { status: 'verified', display_name: 'Ann', methods: [] })
      api.on('GET', '/api/v1/waitlist/me', paged([]))
      await seedSession(page)

      await page.goto(link)

      await expect(page).toHaveURL((url) => url.pathname === screen)
      const back = page.getByRole('button', { name: 'Back', exact: true })
      await expect(back).toBeVisible()
      await expect(page.locator('.v-tabbar')).toHaveCount(0)

      await back.click()

      await expect(page).toHaveURL((url) => url.pathname === home)
    })
  }
})

test('the web console keeps its sign-in', async ({ page }) => {
  await page.goto('/admin')

  await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
  await expect(page.getByTestId('web-stub')).toHaveCount(0)
})
