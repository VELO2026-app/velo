/**
 * The working area of the Goodo design (FE-299): 336 px on a 402 px screen.
 *
 * The area is the content rail of the screen frame: `<main>` of MobileLayout takes
 * `--velo-rail-pad-x` on each side. The core's rail is 24 px (a 354 px area); Goodo's package
 * sets 33 px, which is the 336 px of the design. The value lives in the package, so this
 * measures the build of the Goodo package: it runs in the visual job of the goodo-brand cell
 * (VISUAL_SKIN, set by .github/workflows/visual.yml) and is skipped on any other skin.
 *
 * A browser fact (docs/testing.md, rule 12): happy-dom computes no layout, and a token test
 * cannot tell which token the container reads.
 */
import { readFileSync } from 'node:fs'
import { SESSION_TOKEN_KEY } from '../support/fixtures'
import { settle, trackApi } from '../support/settle'
import { test, expect } from '../support/test'
import { harOf, META_FILE, type HarMeta } from './har'
import { rowOf, type VisualScreen } from './screens'

const meta = JSON.parse(readFileSync(META_FILE, 'utf8')) as HarMeta
const SCREEN: VisualScreen = { name: 'user-dashboard', role: 'student' }

test.skip(
  process.env.VISUAL_SKIN !== 'goodo-brand',
  "the 336 px rail is the value of Goodo's package (the core's rail is 24 px)",
)

test('the content area of a screen is 336 px wide on a 402 px screen', async ({
  page,
  crashes,
}) => {
  for (const allowance of rowOf(SCREEN).allow?.(SCREEN.role) ?? []) crashes.allow(allowance)
  const path = meta.paths[SCREEN.name]
  expect(path, `${SCREEN.name} is not in har/meta.json -- re-record`).toBeTruthy()
  // Before the load: the app reads the window size at start.
  await page.setViewportSize({ width: 402, height: 844 })
  await page.routeFromHAR(harOf(SCREEN.role), { url: /\/api\//, notFound: 'abort' })
  await page.clock.setFixedTime(meta.roles?.[SCREEN.role] ?? meta.recordedAt)
  await page.addInitScript(([key]) => localStorage.setItem(key!, 'visual'), [SESSION_TOKEN_KEY])
  const tracker = trackApi(page)
  await page.goto(path ?? '/')
  await settle(page, tracker)
  const area = await page.evaluate(() => {
    const main = document.querySelector('main.mobile-layout__main')
    if (!main) return null
    const style = getComputedStyle(main)
    return {
      frame: main.clientWidth,
      content: main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    }
  })
  expect(area, 'the screen has a MobileLayout main').not.toBeNull()
  expect(area).toEqual({ frame: 402, content: 336 })
})
