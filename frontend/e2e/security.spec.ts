/**
 * The sign-in and security screen (FE-281) on a stand-in backend: the doors of
 * the signed-in account (POST /api/v1/users/me/email/start, ... password/change,
 * BE-270) answer from the mock, so the screen is judged before comms sends any
 * letter. The build has no /config.json here -- the golden build, every
 * instance option on.
 *
 * One scenario in a browser tab, one inside Telegram (the Mini App opens the
 * same screen from the profile).
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi, type MockApi } from './support/api'
import {
  TELEGRAM_USER_ID,
  makeUser,
  mockSignedIn,
  seedSession,
  stubTelegram,
} from './support/fixtures'

const ME = '/api/v1/users/me'
const ADDRESS = 'anna@example.test'
const PASSWORD = 'long enough secret'
const NEW_PASSWORD = 'another long secret'

/**
 * The account as the mocked GET /users/me answers it; the doors change it.
 * `wrongCodes`: how many codes the confirm door refuses (422 code_wrong, two
 * tries left) before it takes one.
 */
function mockAccount(api: MockApi, start: Record<string, unknown>, wrongCodes = 0): void {
  let account = start
  let refused = 0
  mockSignedIn(api, account)
  api.on('GET', ME, () => ({ body: account }))
  api.on('POST', `${ME}/email/start`, { attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' })
  api.on('POST', `${ME}/email/complete`, () => {
    if (refused < wrongCodes) {
      refused += 1
      return {
        status: 422,
        body: { error: 'code_wrong', message: 'The code is not right.', attempts_left: 2 },
      }
    }
    account = { ...account, email: ADDRESS }
    return { body: account }
  })
  api.on('PUT', `${ME}/password`, () => {
    account = { ...account, has_password: true }
    return { status: 204 }
  })
  api.on('POST', `${ME}/password/change`, { closed: 1 })
  // Telegram's page is the app's own return address with a code, as when
  // Telegram sends the browser back.
  api.on('POST', `${ME}/telegram/start`, {
    url: '/auth/telegram/return?code=C1&state=S1',
    state: 'S1',
  })
  api.on('POST', `${ME}/telegram/complete`, () => {
    account = { ...account, telegram_id: TELEGRAM_USER_ID }
    return { body: account }
  })
  api.on('DELETE', `${ME}/telegram`, () => {
    account = { ...account, telegram_id: null }
    return { body: account }
  })
}

/** Add the address: the address, then the code from the letter. */
async function addEmail(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(ADDRESS)
  await page.getByRole('button', { name: 'Get the code' }).click()
  await page.getByLabel('Code from the letter').fill('123456')
  await page.getByRole('button', { name: 'Confirm' }).click()
}

test('browser tab: adds an email with a code, sets a password, then changes it', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockAccount(api, makeUser({ has_password: false }))
  await seedSession(page)

  await page.goto('/user/profile/security')
  await expect(page.getByRole('heading', { name: 'Sign-in and security' })).toBeVisible()
  await expect(page.getByText('No email added.')).toBeVisible()

  await addEmail(page)
  await expect(page.getByText('Email added and confirmed.')).toBeVisible()
  await expect(page.getByTestId('security-email-value')).toHaveText(ADDRESS)
  expect(api.bodies('POST', `${ME}/email/start`)).toEqual([{ address: ADDRESS }])
  expect(api.bodies('POST', `${ME}/email/complete`)).toEqual([{ attempt: 'att_1', code: '123456' }])

  await page.getByRole('button', { name: 'Set a password' }).click()
  await page
    .getByTestId('security-password-form')
    .getByLabel('Password', { exact: true })
    .fill(PASSWORD)
  await page.getByRole('button', { name: 'Save the password' }).click()
  await expect(page.getByText('The password is set.')).toBeVisible()
  expect(api.bodies('PUT', `${ME}/password`)).toEqual([{ password: PASSWORD }])

  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current password').fill(PASSWORD)
  await page.getByLabel('New password').fill(NEW_PASSWORD)
  await page.getByRole('button', { name: 'Save the password' }).click()
  await expect(page.getByText('You were logged out on your other devices.')).toBeVisible()
  expect(api.bodies('POST', `${ME}/password/change`)).toEqual([
    { current: PASSWORD, new: NEW_PASSWORD },
  ])

  // The passwords went into the request bodies only: not the address, not storage.
  expect(page.url()).not.toContain(PASSWORD)
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  expect(stored).not.toContain(PASSWORD)
  expect(stored).not.toContain(NEW_PASSWORD)
  expect(api.unhandled).toEqual([])
})

test('browser tab: a wrong code says so with the tries left, then the right one confirms', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-281: the refused code and its phrase are the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/users\/me\/email\/complete$/, status: 422 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  mockAccount(api, makeUser({ has_password: false }), 1)
  await seedSession(page)

  await page.goto('/user/profile/security')
  await addEmail(page)

  await expect(page.getByText('Wrong code. Attempts left: 2.')).toBeVisible()
  await page.getByLabel('Code from the letter').fill('654321')
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByText('Email added and confirmed.')).toBeVisible()
  expect(api.bodies('POST', `${ME}/email/complete`)).toEqual([
    { attempt: 'att_1', code: '123456' },
    { attempt: 'att_1', code: '654321' },
  ])
})

test('inside Telegram: opens from the profile and adds an email', async ({ page }) => {
  const api = await mockApi(page)
  const account = makeUser({ has_password: false })
  mockAccount(api, account)
  api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user: account })

  await page.goto(await stubTelegram(page))
  await expect(page).toHaveURL(/\/user\/dashboard/)

  await page.getByRole('button', { name: 'Me' }).click()
  await page.getByRole('button', { name: 'Sign-in and security' }).click()
  await expect(page).toHaveURL(/\/user\/profile\/security$/)

  await addEmail(page)
  await expect(page.getByText('Email added and confirmed.')).toBeVisible()
  // Telegram stays a way in, so the address can be removed again.
  await expect(page.getByRole('button', { name: 'Remove email' })).toBeVisible()
  expect(api.unhandled).toEqual([])
})

test('browser tab: links Telegram -- leaves for Telegram, comes back, and the screen says it is linked', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockAccount(api, makeUser({ telegram_id: null, email: ADDRESS, has_password: true }))
  await seedSession(page)

  await page.goto('/user/profile/security')
  await expect(page.getByText('Telegram is not linked.')).toBeVisible()
  await page.getByRole('button', { name: 'Link Telegram' }).click()

  // The return finishes the LINK before the app starts, then lands where it began.
  await expect(page).toHaveURL(/\/user\/profile\/security$/)
  await expect(page.getByText('Telegram is linked.', { exact: true })).toBeVisible()
  await expect(page.getByText('Telegram is linked to the account.')).toBeVisible()
  const [start] = api.bodies('POST', `${ME}/telegram/start`) as [{ mark: string }]
  expect(start.mark).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(api.bodies('POST', `${ME}/telegram/complete`)).toEqual([
    { code: 'C1', state: 'S1', mark: start.mark },
  ])
  // A link is no sign-in: the sign-in door is never asked, and the mark is spent.
  expect(api.calls).not.toContain('POST /api/v1/auth/telegram/browser/complete')
  expect(await page.evaluate(() => localStorage.getItem('velo:login-mark'))).toBeNull()
  expect(api.unhandled).toEqual([])
})

test("browser tab: a Telegram that is another account's is refused in words, without naming the account", async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-281: the refused link and its phrase are the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/users\/me\/telegram\/complete$/, status: 409 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  mockAccount(api, makeUser({ telegram_id: null, email: ADDRESS, has_password: true }))
  api.on('POST', `${ME}/telegram/complete`, () => ({
    status: 409,
    body: {
      error: 'telegram_taken',
      message: 'This Telegram already signs in to another account.',
    },
  }))
  await seedSession(page)

  await page.goto('/user/profile/security')
  await page.getByRole('button', { name: 'Link Telegram' }).click()

  await expect(
    page.getByText(
      'This Telegram is already linked to another account. It cannot be linked to this one.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Link Telegram' })).toBeVisible()
})

test('browser tab: unlinks Telegram after the warning, while an address and a password stay', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockAccount(api, makeUser({ email: ADDRESS, has_password: true }))
  await seedSession(page)

  await page.goto('/user/profile/security')
  await page.getByRole('button', { name: 'Unlink Telegram' }).click()
  await expect(page.getByText('will no longer open this account')).toBeVisible()
  await page.locator('.v-confirm__actions').getByRole('button', { name: 'Unlink Telegram' }).click()

  await expect(page.getByText('Telegram is unlinked.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Link Telegram' })).toBeVisible()
  expect(api.calls).toContain(`DELETE ${ME}/telegram`)
  expect(api.unhandled).toEqual([])
})

test('inside Telegram: Telegram is the way in, so there is no link button', async ({ page }) => {
  const api = await mockApi(page)
  const account = makeUser({ has_password: false })
  mockAccount(api, account)
  api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user: account })

  await page.goto(await stubTelegram(page))
  await expect(page).toHaveURL(/\/user\/dashboard/)
  await page.goto((await stubTelegram(page)).replace('/#', '/user/profile/security#'))

  await expect(page.getByText('Telegram is linked to the account.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Link Telegram' })).toHaveCount(0)
  // Without an address and a password the only way in stays.
  await expect(page.getByRole('button', { name: 'Unlink Telegram' })).toHaveCount(0)
})
