/**
 * FE-339, FE-340: a long word in the diary must not pan the feed sideways.
 *
 * The feed's scroll box (`.diary-feed__body`) scrolls vertically, which makes
 * its horizontal axis scrollable too (a box with one `overflow` axis other than
 * `visible` cannot keep the other one `visible`). Anything in a card that
 * spills past the card's own box therefore becomes a horizontal pan of the whole
 * feed on a phone. The cards with one-line text clip it with an ellipsis; the
 * booking banners wrap their text, and a word with no break (a link, a hashtag,
 * a long compound) cannot wrap. The same holds for the kit's empty state
 * (`VEmptyState`), which quotes the search query back when nothing matched. The
 * layout detector does not see this: the spilled text is not an element with a
 * rectangle of its own.
 *
 * What a browser shows and happy-dom cannot: the width the feed can be panned
 * by. The build's skin picks the card (the classic card in the CI smoke build,
 * the alt card on a Goodo build), so the same checks run on both.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi, type MockHandler } from './support/api'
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

/**
 * Open the diary as a signed-in Telegram user. `feed` is the feed answer: a body,
 * or a handler that reads the request.
 */
async function openDiary(page: Page, width: number, feed: unknown): Promise<void> {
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

/** How far the feed can be panned sideways, and the page itself. */
async function sidewaysPan(page: Page): Promise<{ feed: number; page: number }> {
  return page.evaluate(() => {
    const feed = document.querySelector<HTMLElement>('.diary-feed__body')!
    const root = document.scrollingElement!
    return {
      feed: feed.scrollWidth - feed.clientWidth,
      page: root.scrollWidth - root.clientWidth,
    }
  })
}

/** Search the diary for `query`, which matches nothing: the feed shows the empty state. */
async function searchForNothing(page: Page, width: number, query: string): Promise<void> {
  const thread = bannerFeed({ name: '', kind: 'booking_confirmed', snapshot: {} })
  const answer: MockHandler = (request) => ({
    body: request.query.has('search') ? { items: [], next_cursor: null } : thread,
  })
  await openDiary(page, width, answer)
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('menuitem', { name: 'Search' }).click()
  await page.getByLabel('Search the diary').fill(query)
  await expect(page.getByText('Nothing found')).toBeVisible()
}

for (const width of [390, 430]) {
  for (const c of CASES) {
    test(`${c.name} does not pan the diary sideways at ${width} px`, async ({ page }) => {
      await openDiary(page, width, bannerFeed(c))
      expect(await sidewaysPan(page)).toEqual({ feed: 0, page: 0 })
    })
  }

  test(`a search for a link that matches nothing does not pan the diary at ${width} px`, async ({
    page,
  }) => {
    await searchForNothing(page, width, UNBROKEN)
    // The description quotes the query back.
    await expect(page.locator('.v-empty__desc')).toContainText(UNBROKEN)
    expect(await sidewaysPan(page)).toEqual({ feed: 0, page: 0 })
  })

  test(`a long word in an empty state title does not pan the diary at ${width} px`, async ({
    page,
  }) => {
    await searchForNothing(page, width, 'yoga')
    // The title is the caller's text too. No diary screen puts user text in it
    // today, so the test writes the word into the node the kit renders.
    await page.locator('.v-empty__title').evaluate((title, word) => {
      title.textContent = word
    }, UNBROKEN)
    expect(await sidewaysPan(page)).toEqual({ feed: 0, page: 0 })
  })
}
