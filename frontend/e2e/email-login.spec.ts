/**
 * The email sign-in (FE-282) on a stand-in backend: the door
 * (POST /api/v1/auth/email/login, BE-271) answers from the mock, so the
 * screen is judged before comms sends any letter. The build has no
 * /config.json here -- the golden build, every instance option on.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn } from './support/fixtures'

const ADDRESS = 'anna@example.test'
const PASSWORD = 'long enough secret'

test.beforeEach(async ({ page }) => {
  // No account yet, so the copy language is the device hint.
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
})

test('signs in with email and lands on the page the person opened', async ({ page }) => {
  const api = await mockApi(page)
  api.on('POST', '/api/v1/auth/email/login', { session_token: 'mail-token', user: makeUser() })

  await page.goto('/user/diary')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  // The fresh page restores the session the sign-in kept.
  mockSignedIn(api)
  await page.getByRole('button', { name: 'Log in', exact: true }).click()

  await expect(page).toHaveURL(/\/user\/diary$/)
  await expect(page.getByTestId('login')).toHaveCount(0)
  expect(api.bodies('POST', '/api/v1/auth/email/login')).toEqual([
    { address: ADDRESS, password: PASSWORD },
  ])
  // The password went into the request body only: not the address, not storage.
  expect(page.url()).not.toContain(PASSWORD)
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  expect(stored).not.toContain(PASSWORD)
  expect(stored).toContain('mail-token')
})

test('a wrong address or password says so and keeps the person on the form', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-282: the refused sign-in and its phrase are the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/email\/login$/, status: 401 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  api.on('POST', '/api/v1/auth/email/login', () => ({
    status: 401,
    body: { error: 'invalid_credentials', message: 'Wrong address or password.' },
  }))

  await page.goto('/')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill('not the password')
  await page.getByLabel('Password').press('Enter')

  await expect(page.getByText('Wrong email or password.')).toBeVisible()
  await expect(page.getByLabel('Email')).toHaveValue(ADDRESS)
  expect(api.calls).not.toContain('GET /api/v1/users/me')
})
