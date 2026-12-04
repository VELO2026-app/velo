/**
 * FE-339: a long word in a diary banner must not pan the feed sideways.
 *
 * The feed's scroll box (`.diary-feed__body`) scrolls vertically, which makes
 * its horizontal axis scrollable too (a box with one `overflow` axis other than
 * `visible` cannot keep the other one `visible`). Anything in a card that
 * spills past the card's own box therefore becomes a horizontal pan of the whole
 * feed on a phone. The cards with one-line text clip it with an ellipsis; the
 * booking banners wrap their text, and a word with no break (a link, a hashtag,
 * a long compound) cannot wrap. The layout detector does not see this: the
 * spilled text is not an element with a rectangle of its own.
 *
 * What a browser shows and happy-dom cannot: the width the feed can be panned
 * by. The build's skin picks the card (the classic card in the CI smoke build,
 * the alt card on a Goodo build), so the same checks run on both.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import {
  IPHONE_HOST,
  NOW,
  SESSION_TOKEN,
  SESSION_TOKEN_KEY,
  freezeClock,
  launchParams,
  makeUser,
  mockSignedIn,
  routeTelegramScript,
  stubInitData,
  telegramScript,
} from './support/fixtures'

/** A word the browser cannot break: no space, no hyphen, wider than a card. */
const UNBROKEN = `https://example.com/${'practice'.repeat(8)}`

/** One banner on the feed: `kind` with the snapshot that puts `UNBROKEN` in its text. */
interface Case {
  name: string
  kind: string
  snapshot: Record<string, unknown>
}

const CASES: Case[] = [
  {
    name: 'a confirmed booking with a long practice title',
    kind: 'booking_confirmed',
    snapshot: { practice_title: UNBROKEN, master_name: 'Ann' },
  },
  {
    name: 'a confirmed booking with a long master name',
    kind: 'booking_confirmed',
    snapshot: { practice_title: 'Yoga', master_name: UNBROKEN },
  },
  {
    name: 'a booking cancelled by the user',
    kind: 'booking_cancelled_by_user',
    snapshot: { practice_title: UNBROKEN },
  },
  {
    name: 'a practice cancelled by the master',
    kind: 'practice_cancelled_by_master',
    snapshot: { practice_title: UNBROKEN },
  },
]

/** The feed answer for one banner. */
function bannerFeed({ kind, snapshot }: Case): Record<string, unknown> {
  const at = new Date(NOW.getTime() - 5 * 60_000).toISOString()
  return {
    items: [
      {
        id: '00000000-0000-4000-8000-00000000f001',
        kind,
        occurred_at: at,
        source_type: 'booking',
        source_id: '00000000-0000-4000-8000-00000000e001',
        snapshot,
        created_at: at,
      },
    ],
    next_cursor: null,
  }
}

/** Open the diary as a signed-in Telegram user, with `feed` as the feed answer. */
async function openDiary(page: Page, width: number, feed: Record<string, unknown>): Promise<void> {
  await page.setViewportSize({ width, height: 844 })
  const api = await mockApi(page)
  const user = makeUser()
  mockSignedIn(api, user)
  api.on('GET', '/api/v1/diary/feed', feed)
  await freezeClock(page)
  const initData = stubInitData({ id: 424242, first_name: 'Ada' })
  await routeTelegramScript(
    page,
    telegramScript(initData, { user: { id: 424242, first_name: 'Ada' } }, IPHONE_HOST),
  )
  await page.addInitScript(
    ([key, token, params]) => {
      sessionStorage.setItem(key!, token!)
      sessionStorage.setItem('velo:telegram-launch', '1')
      sessionStorage.setItem('tapps/launchParams', JSON.stringify(params))
    },
    [SESSION_TOKEN_KEY, SESSION_TOKEN, launchParams(initData, IPHONE_HOST)],
  )
  await page.goto('/user/diary')
  await expect(page.locator('.timeline__row').first()).toBeVisible()
}

for (const width of [390, 430]) {
  for (const c of CASES) {
    test(`${c.name} does not pan the diary sideways at ${width} px`, async ({ page }) => {
      await openDiary(page, width, bannerFeed(c))

      // How far the feed can be panned, and the page itself.
      const pan = await page.evaluate(() => {
        const feed = document.querySelector<HTMLElement>('.diary-feed__body')!
        const page = document.scrollingElement!
        return {
          feed: feed.scrollWidth - feed.clientWidth,
          page: page.scrollWidth - page.clientWidth,
        }
      })
      expect(pan).toEqual({ feed: 0, page: 0 })
    })
  }
}
