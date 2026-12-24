/**
 * The master's computer workplace (FE-411, in every build since FE-425),
 * against the real backend of the e2e stack: the way in from a computer with
 * its sign-in page (FE-427), and
 * every screen of the workplace in a desktop browser window of each
 * CONSOLE_SIZES size, judged by the layout detector with the web window's
 * rules (docs/agents/e2e.md). The skin is the one of the build under test, so
 * the CI cells (`sweep-master@velo-brand`, `sweep-master@goodo-brand`) judge
 * both.
 *
 * Read-only like the sweep: no test changes what another one reads. The
 * sign-in signs mira in as the setup did (the same id and name), and the
 * admin's switch to the workplace is looked at, not pressed -- it would change
 * the account's role for the console's tests.
 */
import { PEOPLE, readParams } from '../stack/state'
import { CONSOLE_SIZES, sizeLabel } from '../support/console-sizes'
import { serveInstanceConfig } from '../support/instance'
import { WEB_WINDOW, checkLayout } from '../support/layout'
import { signIn } from '../support/session'
import { settle, trackApi } from '../support/settle'
import { expect, test } from '../support/test'
import { CONSOLE_VIEWPORT, SWEEP, fillPath } from './routes'

/**
 * The widths the computer sign-in page is held at (FE-427): the narrowest
 * computer window and the laptop of the mock-up.
 */
const SIGN_IN_SIZES = [
  { width: 744, height: 560 },
  { width: 1440, height: 900 },
]

/** The instance's bot: a 32-character name, the longest Telegram allows. */
const BOT_URL = 'https://t.me/velo_practice_space_meetings_bot'

/** The master screens that are one action each, outside the workplace. */
const OUTSIDE_THE_WORKPLACE = new Set(['master-invite', 'master-apply', 'master-pending'])

/** The live meeting is a focus screen: the workplace without its menu. */
const NO_MENU = 'master-practice-live'

/** The screens of the workplace: the sweep's master rows that open inside it. */
const WORKPLACE_SCREENS = Object.entries(SWEEP).flatMap(([name, entry]) =>
  'skip' in entry ||
  !name.startsWith('master-') ||
  !entry.roles.includes('master') ||
  OUTSIDE_THE_WORKPLACE.has(name)
    ? []
    : [{ name, entry }],
)

/**
 * An instance where a browser guest would get the web stub: login_email off.
 * With it on, the guest gets the sign-in anywhere, and the test would not tell
 * a computer from a phone.
 */
const NO_EMAIL_LOGIN = {
  options: {
    payments: 'true',
    schools: 'true',
    stream: 'true',
    telegram: 'true',
    llm: 'true',
    login_email: 'false',
    oauth: 'true',
  },
}

test.describe('the way in from a computer', () => {
  test.use({ viewport: CONSOLE_VIEWPORT })

  test('a guest signs in with Telegram and lands in the workplace', async ({ page, baseURL }) => {
    await serveInstanceConfig(page, NO_EMAIL_LOGIN)
    await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
    // Telegram's page: the stack's comms stub names it (--fake-login), the test
    // answers it and sends the browser back as Telegram does.
    await page.route('https://telegram.invalid/**', async (route) => {
      const state = new URL(route.request().url()).searchParams.get('state')
      const back = new URL('/auth/telegram/return', baseURL)
      back.searchParams.set('code', `${PEOPLE.master.id}:${PEOPLE.master.first_name}`)
      back.searchParams.set('state', state ?? '')
      await route.fulfill({
        contentType: 'text/html',
        body: `<script>location.replace(${JSON.stringify(back.href)})</script>`,
      })
    })

    await page.goto('/')
    await expect(page.getByTestId('web-stub')).toHaveCount(0)
    await page.getByRole('button', { name: 'Log in with Telegram' }).click()

    await expect(page.getByTestId('master-web-sidebar'), 'the workplace menu').toBeVisible()
    await expect(page).toHaveURL(/\/master\/dashboard$/)
  })

  test("the admin console's menu offers the workplace", async ({ page }) => {
    await signIn(page, 'admin')

    await page.goto('/admin/dashboard')

    // i18n:console.masterCabinet -- the seeded accounts read English.
    await expect(page.getByTestId('console-switch-role')).toHaveText('Master workplace')
    await expect(page.getByTestId('console-sign-out')).toBeVisible()
    await expect(page.getByTestId('console-user-mode')).toHaveCount(0)
  })
})

// FE-427: a guest at a computer may be a client, so the way to the bot stands
// beside the sign-in. With login_email on the sign-in column is the tallest.
for (const size of SIGN_IN_SIZES) {
  for (const email of ['false', 'true']) {
    const name = `a guest's sign-in page @${sizeLabel(size)}, login_email ${email}`
    test(name, async ({ page, crashes }) => {
      await page.setViewportSize(size)
      await serveInstanceConfig(page, {
        telegramBotUrl: BOT_URL,
        options: { ...NO_EMAIL_LOGIN.options, login_email: email },
      })
      await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))

      await page.goto('/')

      const screen = page.getByTestId('web-sign-in')
      const signIn = screen.getByRole('button', { name: 'Log in with Telegram' })
      const toTheBot = screen.getByRole('link', { name: 'Open in Telegram' })
      await expect(signIn).toBeVisible()
      await expect(toTheBot).toHaveAttribute('href', BOT_URL)
      await expect(screen.getByTestId('web-stub-qr')).toBeVisible()
      // Two columns: the clients' one is beside the sign-in, not under it.
      const left = (await signIn.boundingBox())!
      const right = (await toTheBot.boundingBox())!
      expect(right.x, "the clients' column starts after the sign-in").toBeGreaterThan(
        left.x + left.width,
      )
      await checkLayout(page, crashes, 'web-sign-in', WEB_WINDOW)
    })
  }
}

// The screen tests below are made from the sweep's rows: renamed rows would
// leave none of them, and the project green.
test('the sweep has screens for the workplace', () => {
  expect(WORKPLACE_SCREENS.length).toBeGreaterThan(0)
})

for (const size of CONSOLE_SIZES) {
  test.describe(`workplace @${sizeLabel(size)}`, () => {
    test.use({ viewport: size })

    for (const { name, entry } of WORKPLACE_SCREENS) {
      test(`[master] ${entry.path}`, { tag: `@${name}` }, async ({ page, crashes }, testInfo) => {
        const path = fillPath(entry, readParams(testInfo.project.name))
        expect(path, `no value for a parameter of ${entry.path} in params.json`).not.toBeNull()
        for (const allowance of entry.allow?.('master') ?? []) crashes.allow(allowance)
        await signIn(page, 'master')
        const tracker = trackApi(page)

        await page.goto(path!)
        await settle(page, tracker)

        // The workplace, not the phone column: its menu, and no tab bar.
        await expect(page.getByTestId('master-web-shell'), 'the computer workplace').toBeVisible()
        await expect(page.getByTestId('master-web-sidebar')).toHaveCount(name === NO_MENU ? 0 : 1)
        await expect(page.locator('.v-tabbar')).toHaveCount(0)
        await expect(page.locator('main').first(), 'the screen rendered').toBeVisible()
        // The screen's own address, or the row's by-design redirect.
        const lands =
          typeof entry.lands === 'function' ? entry.lands('master', 'browser') : entry.lands
        await expect(page).toHaveURL(lands ?? ((url: URL) => url.pathname === path))
        await checkLayout(page, crashes, name, WEB_WINDOW)
      })
    }
  })
}
