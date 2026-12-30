/**
 * The host's background music in a meet call (FE-547): a real file through the
 * real mixer (Web Audio) of a real browser, the conference library alone is a
 * stand-in (./support/meet-library.ts). Listened to is the very track that
 * goes to the others.
 */
import { devices, type Page } from '@playwright/test'
import { expect, test } from './support/test'
import type { CrashAllowance } from './support/allowance'
import { mockApi } from './support/api'
import { makePractice, makeUser, mockSignedIn, seedSession } from './support/fixtures'
import { fakeMeetLibrary } from './support/meet-library'

const PRACTICE_ID = '00000000-0000-4000-8000-0000000000a1'

/** A WAV of one tone, so the scenario carries its own music. */
function tone(seconds: number): Buffer {
  // WebKit gives no sound of a file at 8 kHz; from 16 kHz up it does.
  const rate = 16_000
  const samples = rate * seconds
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + samples * 2, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) {
    wav.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  }
  return wav
}
const song = (seconds: number) => ({
  name: 'Evening rain.wav',
  mimeType: 'audio/wav',
  buffer: tone(seconds),
})

/** The loudest the others were sent within a moment; null: nothing but the bare
 *  microphone. To be polled: the first sound comes a while after the press. */
const sent = (page: Page) =>
  page.evaluate(async () => {
    const meet = (window as unknown as { __meet: { sent?: MediaStream; ears?: Ears } }).__meet
    interface Ears {
      stream: MediaStream
      meter: AnalyserNode
    }
    if (!meet.sent) return null
    // One pair of ears per stream: WebKit needs most of a second to start hearing.
    if (meet.ears?.stream !== meet.sent) {
      const context = new AudioContext()
      await context.resume()
      const meter = context.createAnalyser()
      context.createMediaStreamSource(meet.sent).connect(meter)
      meet.ears = { stream: meet.sent, meter }
    }
    const samples = new Float32Array(meet.ears.meter.fftSize)
    let most = 0
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      meet.ears.meter.getFloatTimeDomainData(samples)
      most = Math.max(most, ...samples.map(Math.abs))
    }
    return most
  })

async function openStage(page: Page, kind: 'host' | 'personal') {
  await page.addInitScript(() => localStorage.setItem('velo.locale', 'en'))
  await seedSession(page)
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ first_name: 'Vera', role: kind === 'host' ? 'master' : 'user' }))
  api.on('GET', `/api/v1/practices/${PRACTICE_ID}`, makePractice({ title: 'Morning breath' }))
  api.on('GET', `/api/v1/practices/${PRACTICE_ID}/entry`, {
    kind,
    connector: 'meet',
    meeting_generation: 1,
    meeting_can_move: false,
  })
  api.on('GET', '/api/v1/bookings/me', { items: [], total: 0, limit: 20, offset: 0 })
  api.on('POST', `/api/v1/practices/${PRACTICE_ID}/meeting/entry`, {
    connector: 'meet',
    data: {
      token: 'one-time',
      expires_at: '2027-01-01T00:00:00Z',
      room: 'room-1',
      service_url: 'https://calls.test/http-bind?room=room-1',
      xmpp_domain: 'xmpp.test',
      muc_domain: 'rooms.test',
      stun_urls: [],
    },
  })
  await fakeMeetLibrary(page, { people: [{ id: 'a', name: 'Anna', hue: 20 }] })
  await page.goto(`/user/practice-live/${PRACTICE_ID}`)
  await page.getByRole('button', { name: kind === 'host' ? 'Start' : 'Join', exact: true }).click()
  await page.getByTestId('meet-enter').click()
  await expect(page.locator('[data-testid="meet-call"][data-phase="inCall"]')).toBeVisible()
}

/** A CI runner has no sound card: Chromium says so in the console and plays on
 *  into nothing. The scenarios listen to the track, not to the speakers. */
const NO_SOUND_CARD: CrashAllowance = {
  reason: 'the machine of the run may have no audio device',
  browsers: ['chromium'],
  console: [/The AudioContext encountered an error from the audio device/],
}

test('a file: silent until the press, goes on with the microphone off, one press stops it', async ({
  page,
  crashes,
}) => {
  crashes.allow(NO_SOUND_CARD)
  await openStage(page, 'host')
  await page.getByTestId('meet-music').click()
  await page.locator('input[type="file"]').setInputFiles(song(20))
  await expect(page.getByTestId('meet-music-source')).toContainText('Evening rain')
  expect(await sent(page)).toBeNull()

  await page.getByTestId('meet-music-start').click()
  await expect(page.getByTestId('meet-music-stop')).toBeVisible()
  await expect.poll(() => sent(page)).toBeGreaterThan(0.02)
  await page.getByTestId('meet-music-volume').fill('0')
  await expect.poll(() => sent(page)).toBeLessThan(0.001)
  await page.getByTestId('meet-music-volume').fill('100')

  // The others are told what the track carries: its mute and loudness do not say it.
  const said = () =>
    page.evaluate(() => (window as unknown as { __meet: { said?: string[] } }).__meet.said?.at(-1))
  await expect.poll(said).toBe('velo_voice=mixed')
  // The panel is no dialog: the controls of the call answer under it.
  await page.getByTestId('meet-mic').click()
  await expect.poll(() => sent(page)).toBeGreaterThan(0.1)
  await expect.poll(said).toBe('velo_voice=off')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('meet-music-panel')).toHaveCount(0)

  // Closed, the music is stopped in one press from the card under the header.
  await page.getByTestId('meet-music-strip-stop').click()
  await expect(page.getByTestId('meet-music-strip-stop')).toHaveCount(0)
  // The bare microphone is back in the call.
  await expect.poll(() => sent(page)).toBeLessThan(0.001)
  await expect.poll(said).toBe('velo_voice=on')
})

test('the file is over: the music ends by itself; a broken file is told of', async ({
  page,
  crashes,
}) => {
  crashes.allow(NO_SOUND_CARD)
  await openStage(page, 'host')
  await page.getByTestId('meet-music').click()
  await page.locator('input[type="file"]').setInputFiles(song(1))
  await page.getByTestId('meet-music-start').click()
  await expect(page.getByTestId('meet-music-stop')).toBeVisible()
  await expect(page.getByTestId('meet-music-start')).toBeVisible()
  await expect(page.getByTestId('meet-music-trouble')).toHaveCount(0)

  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'x.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not a song') })
  await page.getByTestId('meet-music-start').click()
  await expect(page.getByTestId('meet-music-trouble')).toBeVisible()
  await expect.poll(() => sent(page)).toBeLessThan(0.001)
})

test.describe('on a computer', () => {
  test.use({
    viewport: { width: 1440, height: 900 },
    userAgent: devices['Desktop Chrome'].userAgent,
    isMobile: false,
    hasTouch: false,
  })

  test('the panel stands beside the people and dims nothing', async ({ page, browserName }) => {
    await openStage(page, 'host')
    await page.getByTestId('meet-music').click()
    const panel = page.getByTestId('meet-music-panel')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('meet-music-scrim')).toHaveCount(0)
    const [people, beside] = await Promise.all([
      page.locator('.meet__place').boundingBox(),
      panel.boundingBox(),
    ])
    expect(beside!.x).toBeGreaterThanOrEqual(people!.x + people!.width)
    // A browser that shares a tab (Chromium) says what to do in its window before
    // it asks; the others say they cannot.
    await page.getByTestId('meet-music-tab').click()
    await expect(
      page.getByTestId(browserName === 'chromium' ? 'meet-music-pick-tab' : 'meet-music-trouble'),
    ).toBeVisible()
  })
})

test('a participant has no music of their own', async ({ page }) => {
  await openStage(page, 'personal')
  await expect(page.getByTestId('meet-music')).toHaveCount(0)
})
