/**
 * The choice after a Telegram the instance does not know (FE-283) on a
 * stand-in backend: the doors answer 409 telegram_unknown (BE-272, login_email
 * on) and the three routes under /api/v1/auth/telegram/pending/ answer from the
 * mock, so the screen is judged before comms sends any letter. The build has no
 * /config.json here -- the golden build, every instance option on.
 *
 * Both entries: the browser's return from Telegram, and the Mini App (the
 * stubbed telegram-web-app.js, whose initData user is the mocked account's
 * Telegram id, so the reloaded Mini App restores the session it was given).
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, stubTelegram } from './support/fixtures'

const ADDRESS = 'anna@example.test'
const PENDING = 'e2e-pending-token'
const NEW = '/api/v1/auth/telegram/pending/new'
const START = '/api/v1/auth/telegram/pending/link/start'
const COMPLETE = '/api/v1/auth/telegram/pending/link/complete'
const BROWSER_DOOR = '/api/v1/auth/telegram/browser/complete'
const MINI_APP_DOOR = '/api/v1/auth/telegram'

/** The door's refusal for a Telegram it does not know. */
const unknownTelegram = () => ({
  status: 409,
  body: {
    error: 'telegram_unknown',
    message: 'This Telegram has no account here yet.',
    pending: PENDING,
    expires_at: '2026-11-30T12:10:00+00:00',
    telegram: { first_name: 'Anna', username: 'anna' },
  },
})

// A plain object, not a function: `api.on` serves it as the body with 200 (a
// function is a handler that must return `{ status?, body? }`).
const SESSION = {
  session_token: 'chosen-session-token',
  user: makeUser(),
  bot_access_granted: false,
}

/**
 * The fresh page restored the session the choice kept: it asked /users/me for
 * the account. The URL alone is not the proof -- it changes the moment the
 * page leaves, before the app has booted.
 */
async function expectRestored(api: Awaited<ReturnType<typeof mockApi>>): Promise<void> {
  await expect.poll(() => api.calls.includes('GET /api/v1/users/me')).toBe(true)
}

test.beforeEach(async ({ page }) => {
  // No account yet, so the copy language is the device hint.
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
})

/** The browser comes back from Telegram: the mark this browser kept, and the return address. */
async function returnFromTelegram(page: import('@playwright/test').Page, destination?: string) {
  await page.addInitScript(
    (mark) => localStorage.setItem('velo:login-mark', JSON.stringify(mark)),
    { state: 'S1', mark: 'M1', ...(destination ? { destination } : {}) },
  )
  await page.goto('/auth/telegram/return?code=C1&state=S1')
}

test('browser: an unknown Telegram asks who the person is, the code links the email account, back on the page opened', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-283: the door asking who the person is (409) is the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/telegram\/browser\/complete$/, status: 409 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  api.on('POST', BROWSER_DOOR, unknownTelegram)
  api.on('POST', START, () => ({
    status: 202,
    body: { attempt: 'att-1', expires_at: '2026-11-30T12:10:00Z' },
  }))
  api.on('POST', COMPLETE, SESSION)

  await returnFromTelegram(page, '/user/diary')

  await expect(page.getByTestId('telegram-pending')).toBeVisible()
  await expect(page.getByText('Telegram: Anna (@anna)')).toBeVisible()
  // Not the login screen's "that did not work": the person is asked, not refused.
  await expect(page.getByTestId('login')).toHaveCount(0)
  await page.getByRole('button', { name: 'I have an account by email' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByRole('button', { name: 'Get the code' }).click()

  await expect(page.getByText(`If ${ADDRESS} has an account`, { exact: false })).toBeVisible()
  await page.getByLabel('Code from the letter').fill('123456')
  // The fresh page restores the session the link kept.
  mockSignedIn(api)
  await page.getByRole('button', { name: 'Confirm' }).click()

  await expect(page).toHaveURL(/\/user\/diary$/)
  await expectRestored(api)
  await expect(page.getByTestId('telegram-pending')).toHaveCount(0)
  expect(api.bodies('POST', START)).toEqual([{ pending: PENDING, address: ADDRESS }])
  expect(api.bodies('POST', COMPLETE)).toEqual([{ attempt: 'att-1', code: '123456' }])
  expect(await page.evaluate(() => localStorage.getItem('velo_token'))).toBe('chosen-session-token')
  // The sign-in did not give the bot the right to write: the hint a browser
  // sign-in raises came across the page load, once.
  await expect(page.getByText('To get booking notifications', { exact: false })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('velo:bot-hint'))).toBeNull()
})

test('browser: "I\'m new here" signs the Telegram up; a late one starts again from the login screen', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason:
      'FE-283: the door asking (409) and the held Telegram gone (410) are the point of this test',
    api: [
      { method: 'POST', path: /^\/api\/v1\/auth\/telegram\/browser\/complete$/, status: 409 },
      { method: 'POST', path: /^\/api\/v1\/auth\/telegram\/pending\/new$/, status: 410 },
    ],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  api.on('POST', BROWSER_DOOR, unknownTelegram)
  api.on('POST', NEW, () => ({
    status: 410,
    body: { error: 'login_expired', message: 'The sign-in has expired. Start again.' },
  }))

  await returnFromTelegram(page)
  await page.getByRole('button', { name: "I'm new here" }).click()

  await expect(page.getByText('The sign-in has expired. Start again.')).toBeVisible()
  expect(api.bodies('POST', NEW)).toEqual([{ pending: PENDING }])
  await page.getByRole('button', { name: 'Start again' }).click()

  await expect(page.getByRole('button', { name: 'Log in with Telegram' })).toBeVisible()
  await expect(page.getByTestId('telegram-pending')).toHaveCount(0)
})

test('Mini App: an unknown Telegram asks who the person is; "I\'m new here" signs in as today', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-283: the door asking who the person is (409) is the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/telegram$/, status: 409 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  api.on('POST', MINI_APP_DOOR, unknownTelegram)
  api.on('POST', NEW, SESSION)
  mockSignedIn(api)

  await page.goto(await stubTelegram(page))

  await expect(page.getByTestId('telegram-pending')).toBeVisible()
  // The Mini App has no login page to go back to.
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
  await page.getByRole('button', { name: "I'm new here" }).click()

  // The reloaded Mini App restores the session: its account carries this
  // Telegram's id, which is what the restored-session check compares.
  await expect(page).toHaveURL(/\/user\/dashboard/)
  await expectRestored(api)
  expect(api.bodies('POST', NEW)).toEqual([{ pending: PENDING }])
  // Asked once: the reload kept the session instead of signing in with
  // initData again (which the door would answer with the same question).
  expect(api.bodies('POST', MINI_APP_DOOR)).toHaveLength(1)
  // The bot hint is the browser's: inside Telegram the bot is the app's own entry.
  await expect(page.getByText('To get booking notifications', { exact: false })).toHaveCount(0)
})

test('Mini App: an address whose account has another Telegram is said so, and "I\'m new here" still works', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-283: the door asking (409) and telegram_set (409) are the point of this test',
    api: [
      { method: 'POST', path: /^\/api\/v1\/auth\/telegram$/, status: 409 },
      { method: 'POST', path: /^\/api\/v1\/auth\/telegram\/pending\/link\/complete$/, status: 409 },
    ],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  api.on('POST', MINI_APP_DOOR, unknownTelegram)
  api.on('POST', START, () => ({
    status: 202,
    body: { attempt: 'att-1', expires_at: '2026-11-30T12:10:00Z' },
  }))
  api.on('POST', COMPLETE, () => ({
    status: 409,
    body: { error: 'telegram_set', message: 'This account has another Telegram.' },
  }))
  api.on('POST', NEW, SESSION)
  mockSignedIn(api)

  await page.goto(await stubTelegram(page))
  await page.getByRole('button', { name: 'I have an account by email' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByRole('button', { name: 'Get the code' }).click()
  await page.getByLabel('Code from the letter').fill('123456')
  await page.getByRole('button', { name: 'Confirm' }).click()

  await expect(
    page.getByText('The account with this email already has another Telegram linked', {
      exact: false,
    }),
  ).toBeVisible()
  await page.getByRole('button', { name: "I'm new here" }).click()

  await expect(page).toHaveURL(/\/user\/dashboard/)
  await expectRestored(api)
  // The same held Telegram: nothing was spent by the refused link.
  expect(api.bodies('POST', NEW)).toEqual([{ pending: PENDING }])
  expect(api.bodies('POST', MINI_APP_DOOR)).toHaveLength(1)
})
