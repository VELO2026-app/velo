/**
 * A call in a practice on meet (FE-197), from the practice screen to the end
 * screen: the real screen and the real adapter in a real browser, the
 * conference library alone is a stand-in (./support/meet-library.ts).
 *
 * The words of this screen live in the brand packages, so the scenarios hold
 * on to test ids and people's names, not to copy.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import type { CrashAllowance } from './support/allowance'
import { mockApi } from './support/api'
import { makePractice, makeUser, mockSignedIn, seedSession } from './support/fixtures'
import { fakeMeetLibrary, type FakePerson, type MeetScript } from './support/meet-library'

const PRACTICE_ID = '00000000-0000-4000-8000-0000000000a1'
const ENTRY_PATH = `/api/v1/practices/${PRACTICE_ID}/meeting/entry`
const MARINA: FakePerson = { id: 'h', name: 'Marina', host: true }
const ANNA: FakePerson = { id: 'a', name: 'Anna', hue: 20 }
const IGOR: FakePerson = { id: 'b', name: 'Igor', camera: false, mic: false }
/** The entry as the server gives it: the connector and what its screen needs. */
const DATA = {
  token: 'one-time',
  expires_at: '2027-01-01T00:00:00Z',
  room: 'room-1',
  service_url: 'https://calls.test/http-bind?room=room-1',
  xmpp_domain: 'xmpp.test',
  muc_domain: 'rooms.test',
  stun_urls: [],
}
const ENTRY = { connector: 'meet', data: DATA }

/** Open the practice and press the way in: the check of the camera is up. */
async function openCall(page: Page, script: MeetScript, kind: 'personal' | 'host' = 'personal') {
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  await seedSession(page)
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ first_name: 'Vera', role: kind === 'host' ? 'master' : 'user' }))
  api.on('GET', `/api/v1/practices/${PRACTICE_ID}`, makePractice({ title: 'Morning breath' }))
  api.on('GET', `/api/v1/practices/${PRACTICE_ID}/entry`, {
    kind,
    connector: 'meet',
    meeting_generation: 1,
    meeting_can_move: true,
  })
  api.on('GET', '/api/v1/bookings/me', { items: [], total: 0, limit: 20, offset: 0 })
  api.on('POST', ENTRY_PATH, ENTRY)
  const meet = await fakeMeetLibrary(page, script)
  await page.goto(`/user/practice-live/${PRACTICE_ID}`)
  await page.getByRole('button', { name: kind === 'host' ? 'Start' : 'Join', exact: true }).click()
  await expect(phase(page, 'check')).toBeVisible()
  return { api, meet }
}

const phase = (page: Page, name: string) =>
  page.locator(`[data-testid="meet-call"][data-phase="${name}"]`)
const enter = (page: Page) => page.getByTestId('meet-enter').click()

test('a participant: sees themselves, enters, sees the host, leaves for the feedback', async ({
  page,
}) => {
  const { api } = await openCall(page, { people: [MARINA, ANNA, IGOR] })
  await expect(page.getByTestId('meet-preview').locator('video')).toBeVisible()
  // Nothing of the server is spent on the check.
  expect(api.calls.filter((c) => c.startsWith(`POST ${ENTRY_PATH}`))).toHaveLength(0)

  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await expect(page.getByTestId('meet-main')).toContainText('Marina')

  // Everybody at once, and back to one large.
  await page.getByTestId('meet-view').click()
  await expect(page.locator('[data-shape="grid"]')).toContainText('Igor')

  await page.getByTestId('meet-leave').click()
  // One way out and one way to stay: a participant cannot end it for others.
  const dialog = page.getByTestId('meet-leave-dialog')
  await expect(dialog.getByRole('button')).toHaveCount(2)
  await dialog.getByRole('button').first().click()
  await expect(page).toHaveURL(new RegExp(`feedback/${PRACTICE_ID}|${PRACTICE_ID}/feedback`))
  await expect(page.getByTestId('meet-call')).toHaveCount(0)
})

test('before the host: waits at the door and gets in without a press', async ({ page }) => {
  const { meet } = await openCall(page, { join: 'waiting', people: [MARINA] })
  await enter(page)
  await expect(phase(page, 'waiting')).toBeVisible()
  await meet.set({ join: 'joined' })
  await expect(phase(page, 'inCall')).toBeVisible({ timeout: 8_000 })
})

test('a lost connection is restored with a new entry, the people stay in sight', async ({
  page,
}) => {
  const { api, meet } = await openCall(page, { people: [MARINA] })
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await meet.set({ join: 'silent' })
  await meet.drop()
  await expect(phase(page, 'reconnecting')).toBeVisible()
  await expect(page.getByTestId('meet-note')).toBeVisible()
  await expect(page.locator('[data-shape]')).toContainText('Marina')
  await expect
    .poll(() => api.calls.filter((c) => c.startsWith(`POST ${ENTRY_PATH}`)).length)
    .toBeGreaterThanOrEqual(2)
})

test('the host ends the meeting for everybody', async ({ page }) => {
  await openCall(page, { people: [ANNA] }, 'host')
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await page.getByTestId('meet-leave').click()
  const dialog = page.getByTestId('meet-leave-dialog')
  await expect(dialog.getByRole('button')).toHaveCount(3)
  await dialog.getByRole('button').first().click()
  await expect(phase(page, 'ended')).toBeVisible()
  await expect(dialog).toBeHidden()
})

test('no permission for the camera and the microphone: said so, and the way in stays', async ({
  page,
}) => {
  await openCall(page, { devices: 'denied', people: [MARINA] })
  await expect(page.getByTestId('meet-note')).toBeVisible()
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
})

test('a full meeting is told apart from a failure, and can be tried again', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'the refusal is the scenario',
    api: [{ method: 'POST', path: /\/meeting\/entry$/, status: 409 }],
  })
  const { api } = await openCall(page, { people: [MARINA] })
  let refused = false
  api.on('POST', ENTRY_PATH, () => {
    if (refused) return { status: 200, body: ENTRY }
    refused = true
    return { status: 409, body: { error: 'meeting_full', message: 'x', max_participants: 12 } }
  })
  await enter(page)
  await expect(phase(page, 'full')).toBeVisible()
  await page.getByTestId('meet-retry').click()
  await expect(phase(page, 'inCall')).toBeVisible()
  // The camera was let go on the end screen and is back with the call.
  await expect(page.getByTestId('meet-self').locator('video')).toBeVisible()
})

test('removed by the host and let in again: with a working camera and microphone', async ({
  page,
}) => {
  const { meet } = await openCall(page, { people: [MARINA] })
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await meet.fire('KICKED')
  await expect(phase(page, 'removed')).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
  await page.getByTestId('meet-retry').click()
  await expect(phase(page, 'inCall')).toBeVisible()
  const self = page.getByTestId('meet-self').locator('video')
  await expect(self).toBeVisible()
  await page.getByTestId('meet-camera').click()
  await expect(self).toHaveCount(0)
})

test('too early: back at the check when the door opens, with the camera off until a press', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'the refusal is the scenario',
    api: [{ method: 'POST', path: /\/meeting\/entry$/, status: 409 }],
  })
  await page.clock.install()
  const { api } = await openCall(page, { people: [MARINA] })
  const opensAt = new Date(Date.now() + 10 * 60_000).toISOString()
  api.on('POST', ENTRY_PATH, () => ({
    status: 409,
    body: { error: 'meeting_too_early', message: 'x', opens_at: opensAt },
  }))
  await enter(page)
  await expect(phase(page, 'tooEarly')).toBeVisible()
  api.on('POST', ENTRY_PATH, ENTRY)
  await page.clock.fastForward(11 * 60_000)
  await expect(phase(page, 'check')).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
  expect(api.calls.filter((c) => c.startsWith(`POST ${ENTRY_PATH}`))).toHaveLength(1)

  await page.getByTestId('meet-camera').click()
  await expect(page.getByTestId('meet-preview').locator('video')).toBeVisible()
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
})

test('the call page tells PostHog nothing: the mark is on while it is open', async ({ page }) => {
  await openCall(page, { people: [MARINA] })
  await expect(page.locator('html')).toHaveClass(/velo-call/)
  await page.getByTestId('meet-call').getByRole('button').first().click()
  await expect(page.getByTestId('meet-call')).toHaveCount(0)
  await expect(page.locator('html')).not.toHaveClass(/velo-call/)
})

/** The end of the host's time rings, and a CI runner has no sound card. */
const NO_SOUND_CARD: CrashAllowance = {
  reason: 'the machine of the run may have no audio device',
  browsers: ['chromium'],
  console: [/The AudioContext encountered an error from the audio device/],
}

/** The host's timer runs out, and the clock stops there. */
async function letTimeRunOut(page: Page): Promise<void> {
  await page.getByTestId('meet-timer').click()
  await page.getByTestId('meet-timer-start').click()
  // The sheet has to be gone first: a stopped clock would leave it half closed.
  await expect(page.getByTestId('meet-timer-sheet')).toHaveCount(0)
  // Past the end and stopped there: the words keep their five seconds however
  // slow the run is.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 5 * 60_000 + 1000))
}

test("the host's time is out: the words take the middle of the screen, a press goes through", async ({
  page,
  crashes,
}) => {
  crashes.allow(NO_SOUND_CARD)
  await page.clock.install()
  await openCall(page, { people: [ANNA, IGOR] }, 'host')
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await letTimeRunOut(page)

  const words = page.getByTestId('meet-timer-done').locator('> div')
  await expect(words).toBeVisible()
  const box = await words.boundingBox()
  const view = page.viewportSize()
  if (!box || !view) throw new Error('nothing on screen to measure')
  expect(Math.abs(box.x + box.width / 2 - view.width / 2)).toBeLessThan(1)
  expect(Math.abs(box.y + box.height / 2 - view.height / 2)).toBeLessThan(1)

  // A tile lies under the dimmed screen and still takes the press.
  await page.locator('[data-shape="grid"] button').first().click()
  await expect(page.getByTestId('meet-main')).toBeVisible()
  // The press did not wait for the words to go.
  await expect(page.getByTestId('meet-timer-done')).toHaveCount(1)
})

test("the host's time is out: the counter and the controls alone stand above the screen", async ({
  page,
  crashes,
}) => {
  crashes.allow(NO_SOUND_CARD)
  await page.clock.install()
  // Two in the call: the own picture floats over the stage.
  await openCall(page, { people: [ANNA] }, 'host')
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await expect(page.locator('.meet-pip')).toBeVisible()
  await letTimeRunOut(page)

  // The layer takes no press, so it is made to for the length of the look.
  const painted = await page.getByTestId('meet-timer-done').evaluate((layer: HTMLElement) => {
    layer.style.pointerEvents = 'auto'
    const sharp = new Set<string>()
    const leaks = new Set<string>()
    for (let x = 4; x < window.innerWidth; x += 8) {
      for (let y = 4; y < window.innerHeight; y += 8) {
        const hit = document.elementFromPoint(x, y)
        if (!hit || layer.contains(hit)) continue
        const raised = hit.closest('.meet-timer, .meet__lines, .meet__footer')
        if (raised) sharp.add(raised.classList[0] ?? '')
        else leaks.add(hit.outerHTML.slice(0, 80))
      }
    }
    return { sharp: [...sharp].sort(), leaks: [...leaks] }
  })
  expect(painted).toEqual({ sharp: ['meet-timer', 'meet__footer'], leaks: [] })
})

// -- The session goes on at the next service (FE-505, BE-422) --

const ENTRY_WAY = `/api/v1/practices/${PRACTICE_ID}/entry`
const MOVE_PATH = `/api/v1/practices/${PRACTICE_ID}/meeting/move`
/** The next service here is another meet: the second meeting of the practice. */
const MOVED = {
  connector: 'meet',
  meeting_fallback: true,
  meeting_generation: 2,
  meeting_can_move: false,
}

test('the host: the call is gone for half a minute, moves it and is taken to the new one', async ({
  page,
  crashes,
}) => {
  crashes.allow({
    reason: 'the next service is busy at first',
    api: [{ method: 'POST', path: /\/meeting\/move$/, status: 409 }],
  })
  await page.clock.install()
  const { api, meet } = await openCall(page, { people: [ANNA] }, 'host')
  let busy = true
  api.on('POST', MOVE_PATH, () => {
    if (!busy) return { status: 200, body: { kind: 'host', ...MOVED } }
    busy = false
    return { status: 409, body: { error: 'service_busy', message: 'x' } }
  })
  await enter(page)
  await expect(phase(page, 'inCall')).toBeVisible()
  await meet.set({ join: 'silent' })
  await meet.drop()
  await expect(phase(page, 'reconnecting')).toBeVisible()
  const dialog = page.getByTestId('move-meeting')
  await page.clock.runFor(20_000)
  await expect(dialog).toHaveCount(0)
  await page.clock.runFor(11_000)
  await expect(dialog).toBeVisible()

  const confirm = dialog.getByRole('button').last()
  await confirm.click()
  await expect.poll(() => api.calls.filter((c) => c.includes(MOVE_PATH)).length).toBe(1)
  await expect(dialog).toBeVisible()
  await expect(confirm).toBeEnabled()
  await confirm.click()
  // The old call is closed, the screen of the new one stands in its place.
  await expect(phase(page, 'check')).toBeVisible()
})

test('a participant: the host moved the practice, the screen says so and leads there', async ({
  page,
}) => {
  const { api } = await openCall(page, { people: [ANNA] })
  api.on('GET', ENTRY_WAY, { kind: 'personal', ...MOVED })
  await enter(page)
  await expect(phase(page, 'moved')).toBeVisible()
  await page.getByTestId('meet-to-moved').click()
  await expect(phase(page, 'check')).toBeVisible()
})
