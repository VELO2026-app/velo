/**
 * The channel switches of the notification settings (FE-286, BE-276) on a
 * stand-in backend: GET /notifications/prefs names only the outside channels the
 * person has an address on, PUT takes a partial `channels`, and refuses a channel
 * with no address with 422 channel_unavailable. The build has no /config.json
 * here -- the golden build, every instance option on.
 *
 * One scenario in a browser tab (the student's screen), one inside Telegram (the
 * Mini App opens the same screen from the profile).
 */
import { expect, test } from './support/test'
import { mockApi, type MockApi, type MockHandler } from './support/api'
import { makeUser, mockSignedIn, seedSession, stubTelegram } from './support/fixtures'

const PREFS = '/api/v1/notifications/prefs'

/** The categories of the profile, all on. */
const CATEGORIES = {
  bookings: true,
  finance: true,
  msg_participants: true,
  msg_support: true,
  reminders: true,
}

/** The preferences as the facade answers them, with the channels the person has. */
function prefsAnswer(channels?: Record<string, boolean>): Record<string, unknown> {
  return {
    categories: CATEGORIES,
    ...(channels ? { channels } : {}),
    schedule: null,
    timezone: 'UTC',
  }
}

/** Serve the preferences: the channels start as given and follow what PUT writes. */
function mockPrefs(api: MockApi, start: Record<string, boolean>): void {
  const channels = { ...start }
  api.on('GET', PREFS, () => ({ body: prefsAnswer(channels) }))
  const write: MockHandler = ({ body }) => {
    Object.assign(channels, (body as { channels?: Record<string, boolean> }).channels)
    return { body: prefsAnswer(channels) }
  }
  api.on('PUT', PREFS, write)
}

test('browser tab: switches email off, then Telegram, and is told only the bell is left', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockSignedIn(api, makeUser())
  mockPrefs(api, { email: true, telegram: true })
  await seedSession(page)

  await page.goto('/user/profile/notifications')
  const block = page.getByTestId('notification-channels')
  await expect(block.getByRole('heading', { name: 'Where to send' })).toBeVisible()
  await expect(block.getByRole('switch', { name: 'Email' })).toBeChecked()
  await expect(block.getByRole('switch', { name: 'Telegram' })).toBeChecked()
  await expect(page.getByTestId('channels-all-off')).toHaveCount(0)

  await block.getByRole('switch', { name: 'Email' }).click()
  await expect(block.getByRole('switch', { name: 'Email' })).not.toBeChecked()
  expect(api.bodies('PUT', PREFS)).toEqual([{ channels: { email: false } }])
  await expect(page.getByTestId('channels-all-off')).toHaveCount(0)

  await block.getByRole('switch', { name: 'Telegram' }).click()
  await expect(block.getByRole('switch', { name: 'Telegram' })).not.toBeChecked()
  await expect(page.getByTestId('channels-all-off')).toHaveText(
    'All channels are off. Notifications stay in the bell in the app only.',
  )
  expect(api.bodies('PUT', PREFS)).toEqual([
    { channels: { email: false } },
    { channels: { telegram: false } },
  ])

  // The setting is the server's: a reload shows it.
  await page.reload()
  await expect(block.getByRole('switch', { name: 'Email' })).not.toBeChecked()
  await expect(page.getByTestId('channels-all-off')).toBeVisible()
  expect(api.unhandled).toEqual([])
})

test('browser tab: a person with no address on a channel has no switch for it', async ({
  page,
}) => {
  const api = await mockApi(page)
  mockSignedIn(api, makeUser())
  mockPrefs(api, { telegram: true })
  await seedSession(page)

  await page.goto('/user/profile/notifications')
  const block = page.getByTestId('notification-channels')
  await expect(block.getByRole('switch', { name: 'Telegram' })).toBeChecked()
  await expect(block.getByRole('switch')).toHaveCount(1)
  await expect(page.getByRole('switch', { name: 'Email' })).toHaveCount(0)
})

test('browser tab: a channel whose address is gone leaves the screen with the reason (422)', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'FE-286: the refused channel and its phrase are the point of this test',
    api: [{ method: 'PUT', path: /^\/api\/v1\/notifications\/prefs$/, status: 422 }],
    console: [/Failed to load resource/],
  })
  const api = await mockApi(page)
  mockSignedIn(api, makeUser())
  mockPrefs(api, { email: true, telegram: true })
  // The address went away on another device after the screen read it.
  api.on('PUT', PREFS, () => ({
    status: 422,
    body: {
      error: 'channel_unavailable',
      message: 'There is no address of yours on this channel.',
      channels: ['email'],
    },
  }))
  await seedSession(page)

  await page.goto('/user/profile/notifications')
  const block = page.getByTestId('notification-channels')
  await block.getByRole('switch', { name: 'Email' }).click()

  await expect(block.getByRole('alert')).toHaveText(
    'You have no address on this channel, so it cannot be switched',
  )
  await expect(block.getByRole('switch', { name: 'Email' })).toHaveCount(0)
  await expect(block.getByRole('switch', { name: 'Telegram' })).toBeChecked()
})

test('inside Telegram: the same switches in the Mini App', async ({ page }) => {
  const api = await mockApi(page)
  const account = makeUser()
  mockSignedIn(api, account)
  api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user: account })
  mockPrefs(api, { email: true, telegram: true })

  await page.goto(await stubTelegram(page))
  await expect(page).toHaveURL(/\/user\/dashboard/)
  await page.goto((await stubTelegram(page)).replace('/#', '/user/profile/notifications#'))

  const block = page.getByTestId('notification-channels')
  await expect(block.getByRole('switch', { name: 'Telegram' })).toBeChecked()
  await block.getByRole('switch', { name: 'Telegram' }).click()
  await expect(block.getByRole('switch', { name: 'Telegram' })).not.toBeChecked()
  expect(api.bodies('PUT', PREFS)).toEqual([{ channels: { telegram: false } }])
})
