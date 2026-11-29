/**
 * The timezone picker on the narrowest phone (FE-285).
 *
 * A row of TimezoneCityPicker is the city with its IANA zone under it, and
 * the local time with the UTC offset on the right. A long zone id has no
 * break point, so it is one line wider than its column on a 320 px screen.
 * The row is as wide as the screen less the rail padding, a skin token
 * (`velo.rail.pad.x`): 24 px on gold, 33 px on goodo (goodo-brand v0.4.0).
 * With the goodo rail the zone ran over the offset, and the nightly layout
 * sweep on goodo at 320 px reported it. The smoke build carries the synthetic
 * skin, so the test sets each skin's rail itself.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import {
  IPHONE_HOST,
  emulateSafeArea,
  freezeClock,
  makeUser,
  mockSignedIn,
  stubTelegram,
} from './support/fixtures'
import { TELEGRAM_BANDS, inspectLayout } from './support/layout'
import { settle, trackApi } from './support/settle'

/** The two zones the sweep caught: one word each, wider than the column. */
const LONG_ZONES = ['America/Argentina/Buenos_Aires', 'America/North_Dakota/New_Salem']

/** Open the timezone settings at 320x568, launched as Telegram on an iPhone. */
async function openPicker(page: Page, rail: string): Promise<void> {
  await page.setViewportSize({ width: 320, height: 568 })
  const api = await mockApi(page)
  const user = makeUser({ timezone: 'Europe/Moscow' })
  mockSignedIn(api, user)
  api.on('POST', '/api/v1/auth/telegram', { session_token: 'tg-token', user })
  api.on('GET', '/api/v1/users/timezones', { names: LONG_ZONES, aliases: {}, labels: {} })
  await freezeClock(page)
  await emulateSafeArea(page, IPHONE_HOST.insets!)
  // The skin's rail, as apply-skin writes it: on :root, over the core value.
  await page.addInitScript((pad) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.setProperty('--velo-rail-pad-x', pad)
    })
  }, rail)
  const tracker = trackApi(page)
  const launch = await stubTelegram(page, undefined, undefined, IPHONE_HOST)
  await page.goto(`/user/profile/timezone${launch.slice(1)}`)
  await settle(page, tracker)
  for (const zone of LONG_ZONES) {
    await expect(page.locator('.tz-picker__zone', { hasText: zone })).toBeVisible()
  }
}

for (const [skin, rail] of [
  ['gold', '24px'],
  ['goodo', '33px'],
] as const) {
  test(`a long zone stays clear of the UTC offset at 320 px, ${skin} rail (FE-285)`, async ({
    page,
  }) => {
    await openPicker(page, rail)
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--velo-rail-pad-x').trim(),
      ),
    ).toBe(rail)

    const findings = (await inspectLayout(page, TELEGRAM_BANDS)).filter((f) =>
      f.element.includes('tz-picker'),
    )
    expect(findings).toEqual([])
  })
}
