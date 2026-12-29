/**
 * The email sign-in (FE-282) on a stand-in backend: the door
 * (POST /api/v1/auth/email/login, BE-271) answers from the mock, so the
 * screen is judged before comms sends any letter. The build has no
 * /config.json here -- the golden build, every instance option on.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import {
  acceptLegalDocuments,
  LEGAL_CONSENT,
  makeUser,
  mockSignedIn,
  serveLegalDocuments,
} from './support/fixtures'

const ADDRESS = 'anna@example.test'
const PASSWORD = 'long enough secret'

test.beforeEach(async ({ page }) => {
  // No account yet, so the copy language is the device hint.
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  await serveLegalDocuments(page)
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

test('signs up with email: details, the code in the same place, back on the page opened', async ({
  page,
}) => {
  const api = await mockApi(page)
  api.on('POST', '/api/v1/auth/email/register/start', () => ({
    status: 202,
    body: { attempt: 'att-1', expires_at: '2026-11-30T12:10:00Z' },
  }))
  api.on('POST', '/api/v1/auth/email/register/complete', {
    session_token: 'new-token',
    user: makeUser({ onboarding_completed: true }),
  })

  await page.goto('/user/diary')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Sign up' }).click()
  // The rule is on screen before anything is sent.
  await expect(page.getByText('10 to 256 characters.', { exact: false })).toBeVisible()
  await page.getByLabel('Name').fill('Anna')
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Continue' }).click()

  // The letter waits for the documents (FE-195).
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeFocused()
  await expect(
    page.getByTestId('legal-step').getByRole('button', { name: 'Continue' }),
  ).toBeDisabled()
  expect(api.calls).toEqual([])
  await acceptLegalDocuments(page)

  await expect(page.getByText(`we sent a letter to ${ADDRESS}`, { exact: false })).toBeVisible()
  await page.getByLabel('Code from the letter').fill('123456')
  mockSignedIn(api)
  api.on('POST', '/api/v1/users/me/legal-consents', { consents: [] })
  await page.getByRole('button', { name: 'Confirm' }).click()

  await expect(page).toHaveURL(/\/user\/diary$/)
  await expect(page.getByTestId('login')).toHaveCount(0)
  const [start] = api.bodies('POST', '/api/v1/auth/email/register/start') as Array<
    Record<string, unknown>
  >
  expect(start).toMatchObject({
    address: ADDRESS,
    password: PASSWORD,
    first_name: 'Anna',
    language: 'en',
    timezone: 'UTC',
  })
  expect(api.bodies('POST', '/api/v1/auth/email/register/complete')).toEqual([
    { attempt: 'att-1', code: '123456' },
  ])
  expect(api.bodies('POST', '/api/v1/users/me/legal-consents')).toEqual([LEGAL_CONSENT])
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  expect(stored).not.toContain(PASSWORD)
})

// FE-289 / FE-81: a school's invitation address in a browser
// (/schools/join/<token>) is the app's entry for a NEW account: the invitation
// comes first, the onboarding after the join. The Telegram launch has the
// startapp for that; here the address is the link.
const INVITE_TOKEN = 'tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const INVITE_PATH = `/schools/join/${INVITE_TOKEN}`
const INVITE_TITLE = 'You have been invited to a school!'

/** The card behind the link, and the new account both sign-ins end on. */
function mockInvitationFor(api: Awaited<ReturnType<typeof mockApi>>): void {
  api.on('GET', `/api/v1/schools/invites/${INVITE_TOKEN}`, {
    school: {
      id: '00000000-0000-4000-8000-0000000000d1',
      name: 'Lotus School',
      description: null,
      avatar_url: null,
      curator_name: 'Mira Master',
      masters_count: 2,
      students_count: 14,
    },
    can_join: true,
    reason: null,
    relation: 'student',
  })
}

test('a new account signing in by email from an invitation link meets the invitation, not Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', '/api/v1/auth/email/login', { session_token: 'mail-token', user: fresh })
  mockInvitationFor(api)

  await page.goto(INVITE_PATH)
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  mockSignedIn(api, fresh)
  await page.getByRole('button', { name: 'Log in', exact: true }).click()

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

test('a new account signing up by email from an invitation link meets the invitation, not Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', '/api/v1/auth/email/register/start', () => ({
    status: 202,
    body: { attempt: 'att-1', expires_at: '2026-11-30T12:10:00Z' },
  }))
  api.on('POST', '/api/v1/auth/email/register/complete', {
    session_token: 'new-token',
    user: fresh,
  })
  mockInvitationFor(api)

  await page.goto(INVITE_PATH)
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByLabel('Name').fill('Anna')
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Continue' }).click()
  await acceptLegalDocuments(page)
  await page.getByLabel('Code from the letter').fill('123456')
  mockSignedIn(api, fresh)
  api.on('POST', '/api/v1/users/me/legal-consents', { consents: [] })
  await page.getByRole('button', { name: 'Confirm' }).click()

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

// FE-289: a started sign-up is kept while the person looks at the email
// sign-in: a new start would cost one of the four codes an hour. This
// scenario holds the browser's side only (the form kept in the DOM, the focus,
// one start); the states and the other ways are in TelegramLoginView.test.ts.
test('a started sign-up survives a look at the sign-in: the code step is there, no second letter', async ({
  page,
}) => {
  const api = await mockApi(page)
  api.on('POST', '/api/v1/auth/email/register/start', () => ({
    status: 202,
    body: { attempt: 'att-1', expires_at: '2026-11-30T12:10:00Z' },
  }))

  await page.goto('/')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByLabel('Name').fill('Anna')
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Continue' }).click()
  await acceptLegalDocuments(page)
  await page.getByLabel('Code from the letter').fill('1234')

  await page.getByRole('button', { name: 'Log in with email' }).click()
  await expect(page.getByTestId('email-login')).toBeVisible()
  await page.getByRole('button', { name: 'Sign up' }).click()

  await expect(page.getByLabel('Code from the letter')).toHaveValue('1234')
  await expect(page.getByLabel('Code from the letter')).toBeFocused()
  expect(api.bodies('POST', '/api/v1/auth/email/register/start')).toHaveLength(1)
})

test('too many sign-up starts: the wait the server names is said', async ({ page, crashes }) => {
  crashes.allow({
    reason: 'FE-282: the refused start and its wait are the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/email\/register\/start$/, status: 429 }],
    console: [/Failed to load resource/],
  })
  await page.route('**/api/v1/auth/email/register/start', (route) =>
    route.fulfill({
      status: 429,
      headers: { 'Retry-After': '1200' },
      json: { error: 'too_many_requests', message: 'Too many attempts. Try again later.' },
    }),
  )

  await page.goto('/')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByLabel('Name').fill('Anna')
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Continue' }).click()
  await acceptLegalDocuments(page)

  await expect(page.getByText('Too many attempts. Try again in 20 min.')).toBeVisible()
})

test('resets the password: address, code and a new password, then log in with it', async ({
  page,
}) => {
  const api = await mockApi(page)
  api.on('POST', '/api/v1/auth/email/reset/start', () => ({
    status: 202,
    body: { attempt: 'att-r', expires_at: '2026-11-30T12:10:00Z' },
  }))
  api.on('POST', '/api/v1/auth/email/reset/complete', () => ({ status: 204 }))
  api.on('POST', '/api/v1/auth/email/login', { session_token: 'mail-token', user: makeUser() })
  const NEW_PASSWORD = 'a brand new secret'

  await page.goto('/user/diary')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Forgot your password?' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByRole('button', { name: 'Get the code' }).click()

  await expect(page.getByText(`If ${ADDRESS} has an account`, { exact: false })).toBeVisible()
  await page.getByLabel('Code from the letter').fill('123456')
  await page.getByLabel('New password').fill(NEW_PASSWORD)
  await page.getByRole('button', { name: 'Save the password' }).click()

  // No session comes of a reset: the person logs in, the address filled in.
  await expect(page.getByText('The password is changed.', { exact: false })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('velo_token'))).toBeNull()
  await page.getByRole('button', { name: 'Log in with the new password' }).click()
  await expect(page.getByLabel('Email')).toHaveValue(ADDRESS)
  await page.getByLabel('Password').fill(NEW_PASSWORD)
  mockSignedIn(api)
  await page.getByRole('button', { name: 'Log in', exact: true }).click()

  await expect(page).toHaveURL(/\/user\/diary$/)
  await expect(page.getByTestId('login')).toHaveCount(0)
  expect(api.bodies('POST', '/api/v1/auth/email/reset/complete')).toEqual([
    { attempt: 'att-r', code: '123456', password: NEW_PASSWORD },
  ])
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  expect(stored).not.toContain(NEW_PASSWORD)
})

test('too many reset starts: the wait the server names is said', async ({ page, crashes }) => {
  crashes.allow({
    reason: 'FE-282: the refused reset start and its wait are the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/email\/reset\/start$/, status: 429 }],
    console: [/Failed to load resource/],
  })
  await page.route('**/api/v1/auth/email/reset/start', (route) =>
    route.fulfill({
      status: 429,
      headers: { 'Retry-After': '600' },
      json: { error: 'too_many_requests', message: 'Too many attempts. Try again later.' },
    }),
  )

  await page.goto('/')
  await page.getByRole('button', { name: 'Log in with email' }).click()
  await page.getByRole('button', { name: 'Forgot your password?' }).click()
  await page.getByLabel('Email').fill(ADDRESS)
  await page.getByRole('button', { name: 'Get the code' }).click()

  await expect(page.getByText('Too many attempts. Try again in 10 min.')).toBeVisible()
})

/**
 * FE-550: leaving an unfinished address opens its error row, and the row moves
 * everything under it. A press that starts on the top edge of a link must
 * still be a click on that link: the row waits for the release.
 */
const LINKS = [
  { name: 'Forgot your password?', opens: 'email-reset' },
  { name: 'Sign up', opens: 'email-register' },
]

for (const { name, opens } of LINKS) {
  test(`the top edge of «${name}» takes a click with an unfinished address`, async ({ page }) => {
    await mockApi(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'Log in with email' }).click()
    await page.getByLabel('Email').fill('anna')

    // Held longer than the row takes to open.
    await page.getByRole('button', { name }).click({ position: { x: 12, y: 3 }, delay: 500 })

    await expect(page.getByTestId(opens)).toBeVisible()
  })
}
