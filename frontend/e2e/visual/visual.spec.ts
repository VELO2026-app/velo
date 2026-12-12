/**
 * Visual shots (FE-162): every screen of ./screens.ts, API answered from the
 * HAR of its role (no backend), the clock stood at the recording time. No
 * baselines: the shots go to VISUAL_OUT (e.g. visual-out/head) and
 * ./compare.ts sets two such folders side by side.
 *
 * A request that is not in the HAR is aborted, which the crash detector
 * reports as a failure: the app now asks for something the recording lacks --
 * re-record (docs/agents/e2e.md).
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { SESSION_TOKEN_KEY } from '../support/fixtures'
import { GOODO_INSTANCE_CONFIG, serveInstanceConfig } from '../support/instance'
import { settle, trackApi } from '../support/settle'
import { test, expect } from '../support/test'
import { harOf, META_FILE, type HarMeta } from './har'
import {
  SCREENS,
  pathKeyOf,
  rowOf,
  shotOf,
  viewportOf,
  VIEWPORT,
  type VisualScreen,
} from './screens'
import { STATES } from './states'
import { readFileSync } from 'node:fs'

const OUT = resolve(process.env.VISUAL_OUT ?? 'visual-out/head')
const meta = JSON.parse(readFileSync(META_FILE, 'utf8')) as HarMeta

test.use({ viewport: VIEWPORT })
mkdirSync(OUT, { recursive: true })

for (const screen of SCREENS) {
  if (!screen.computer) shoot(screen)
  // FE-425: the config's default device is a phone; a computer shot has a mouse
  // and no mobile emulation.
  else
    test.describe(() => {
      test.use({ hasTouch: false, isMobile: false })
      shoot(screen)
    })
}

function shoot(screen: VisualScreen): void {
  test(`[${screen.role}] ${shotOf(screen)}`, async ({ page, crashes }) => {
    for (const allowance of rowOf(screen).allow?.(screen.role) ?? []) crashes.allow(allowance)
    const path = meta.paths[pathKeyOf(screen)]
    expect(path, `${pathKeyOf(screen)} is not in har/meta.json -- re-record`).toBeTruthy()
    const state = screen.state ? STATES[screen.state] : undefined
    // Before the load: the app reads the window size at start.
    await page.setViewportSize(viewportOf(screen))
    await page.routeFromHAR(harOf(screen.role), { url: /\/api\//, notFound: 'abort' })
    if (screen.instance === 'goodo') await serveInstanceConfig(page, GOODO_INSTANCE_CONFIG)
    // After the HAR route: the later route answers first.
    await state?.prepare?.(page, screen)
    await page.clock.setFixedTime(meta.roles?.[screen.role] ?? meta.recordedAt)
    // Any token: the HAR answers /users/me. (The real one is not needed, and
    // not stored.)
    await page.addInitScript(([key]) => localStorage.setItem(key!, 'visual'), [SESSION_TOKEN_KEY])
    const tracker = trackApi(page)
    await page.goto(path!)
    await settle(page, tracker)
    if (state) {
      await state.enter(page, 'replay')
      await settle(page, tracker)
    }
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: resolve(OUT, `${shotOf(screen)}.png`),
      animations: 'disabled',
      caret: 'hide',
    })
  })
}
