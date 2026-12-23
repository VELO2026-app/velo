/**
 * A school's invitation link and the Telegram sign-in (FE-296, the twin of the
 * email scenarios of FE-289 in email-login.spec.ts) on a stand-in backend. The
 * build has no /config.json here -- the golden build, every instance option on.
 *
 * A NEW account is the point: the entry gate (App.vue) puts its Welcome and
 * onboarding before everything, except before an invitation, which comes first
 * and runs the onboarding itself after the join (FE-81, FE-83). The browser
 * knows the invitation only by the address it was opened on, and the return
 * from Telegram is a page load at /auth/telegram/return, not at that address:
 * the mark this browser kept before leaving carries the address back.
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import {
  acceptLegalDocuments,
  LEGAL_CONSENT,
  makeUser,
  mockSignedIn,
  serveLegalDocuments,
  stubTelegram,
} from './support/fixtures'

const INVITE_TOKEN = 'tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const INVITE_PATH = `/schools/join/${INVITE_TOKEN}`
const INVITE_TITLE = 'You have been invited to a school!'
const BROWSER_DOOR = '/api/v1/auth/telegram/browser/complete'
const MINI_APP_DOOR = '/api/v1/auth/telegram'

test.beforeEach(async ({ page }) => {
  // No account yet, so the copy language is the device hint.
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
})

/** The card behind the link. */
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

/** The browser comes back from Telegram: the mark this browser kept, and the return address. */
async function returnFromTelegram(page: import('@playwright/test').Page, destination?: string) {
  await page.addInitScript(
    (mark) => localStorage.setItem('velo:login-mark', JSON.stringify(mark)),
    { state: 'S1', mark: 'M1', ...(destination ? { destination } : {}) },
  )
  await page.goto('/auth/telegram/return?code=C1&state=S1')
}

test('browser: a new account back from Telegram on an invitation link meets the invitation, not Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', BROWSER_DOOR, { session_token: 'tg-token', user: fresh, bot_access_granted: true })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)

  await returnFromTelegram(page, INVITE_PATH)

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
  expect(api.bodies('POST', BROWSER_DOOR)).toEqual([
    { code: 'C1', state: 'S1', mark: 'M1', language: 'en-US' },
  ])
})

test('browser: the invitation keeps its query through the Telegram round trip', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', BROWSER_DOOR, { session_token: 'tg-token', user: fresh, bot_access_granted: true })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)

  await returnFromTelegram(page, `${INVITE_PATH}?utm=mail`)

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}\\?utm=mail$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

// With login_email on a Telegram the instance does not know is not signed up
// at once: the person is asked (FE-283), and the sign-in that follows ends on
// a fresh page load at the destination, the way of the email sign-in.
test('browser: an unknown Telegram that chooses "I\'m new here" on an invitation link meets the invitation, not Welcome', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-283: the door asking who the person is (409) is the point of this test',
    api: [{ method: 'POST', path: /^\/api\/v1\/auth\/telegram\/browser\/complete$/, status: 409 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', BROWSER_DOOR, () => ({
    status: 409,
    body: {
      error: 'telegram_unknown',
      message: 'This Telegram has no account here yet.',
      pending: 'e2e-pending-token',
      expires_at: '2026-11-30T12:10:00+00:00',
      telegram: { first_name: 'Anna', username: 'anna' },
    },
  }))
  api.on('POST', '/api/v1/auth/telegram/pending/new', {
    session_token: 'chosen-token',
    user: fresh,
    bot_access_granted: true,
  })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)

  await returnFromTelegram(page, INVITE_PATH)
  await page.getByRole('button', { name: "I'm new here" }).click()

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

test('browser, login_email off: the same return meets the invitation, not Welcome', async ({
  page,
}) => {
  // The instance without the email sign-in: the door makes the account at
  // once (no held Telegram, no choice), the case FE-296 names.
  await page.route('**/config.json', (route) =>
    route.fulfill({
      json: { options: { login_email: 'false', schools: 'true', telegram: 'true' } },
    }),
  )
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', BROWSER_DOOR, { session_token: 'tg-token', user: fresh, bot_access_granted: true })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)

  await returnFromTelegram(page, INVITE_PATH)

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`${INVITE_PATH}$`))
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

test('browser: a new account back from Telegram on any other address still meets Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', BROWSER_DOOR, { session_token: 'tg-token', user: fresh, bot_access_granted: true })
  mockSignedIn(api, fresh)

  await returnFromTelegram(page, '/user/diary')

  await expect(page.getByTestId('welcome')).toBeVisible()
  await expect(page.getByText(INVITE_TITLE)).toHaveCount(0)
})

test('Mini App: a new account launched with a school startapp meets the invitation, not Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', MINI_APP_DOOR, {
    session_token: 'mini-token',
    user: fresh,
    bot_access_granted: true,
  })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)

  await page.goto(await stubTelegram(page, `school__${INVITE_TOKEN}`))

  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await expect(page.getByTestId('welcome')).toHaveCount(0)
})

test('Mini App: a new account launched without a startapp still meets Welcome', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', MINI_APP_DOOR, {
    session_token: 'mini-token',
    user: fresh,
    bot_access_granted: true,
  })
  mockSignedIn(api, fresh)

  await page.goto(await stubTelegram(page))

  await expect(page.getByTestId('welcome')).toBeVisible()
})

// FE-195: the invitation is open ahead of the onboarding, the app behind it is
// not: a new account that declines goes through the onboarding and its legal
// documents first.
test('Mini App: a new account that declines the invitation meets the onboarding, then the app', async ({
  page,
}) => {
  const api = await mockApi(page)
  const fresh = makeUser({ onboarding_completed: false })
  api.on('POST', MINI_APP_DOOR, {
    session_token: 'mini-token',
    user: fresh,
    bot_access_granted: true,
  })
  mockInvitationFor(api)
  mockSignedIn(api, fresh)
  api.on('GET', '/api/v1/topics', { topics: [] })
  api.on('GET', '/api/v1/users/me/legal-consents', { consents: [] })
  api.on('POST', '/api/v1/users/me/legal-consents', { consents: [] })
  api.on('PATCH', '/api/v1/users/me', makeUser({ onboarding_completed: true }))
  await serveLegalDocuments(page)

  await page.goto(await stubTelegram(page, `school__${INVITE_TOKEN}`))
  await expect(page.getByText(INVITE_TITLE)).toBeVisible()
  await page.getByRole('button', { name: 'Decline' }).click()

  const slides = page.getByRole('slider', { name: 'Slides' })
  await expect(slides).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await slides.press('End')
  const next = page.getByRole('button', { name: 'Next' })
  await page.getByRole('button', { name: 'Choose a date' }).click()
  await page.getByRole('button', { name: 'Save' }).click()
  await next.click()
  await next.click()
  await acceptLegalDocuments(page)

  await expect(page.getByRole('navigation')).toBeVisible()
  await expect(page).toHaveURL(/\/user\/dashboard/)
  expect(api.bodies('POST', '/api/v1/users/me/legal-consents')).toEqual([LEGAL_CONSENT])
})
