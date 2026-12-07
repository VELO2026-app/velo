/**
 * FE-345: the bell's four tabs are all seen at once, in the student's feed and
 * in the master's -- no sideways scroll, no label cut. The last one used to
 * stick out past the row and read as a layout bug.
 *
 * Russian: its labels are the longest. What a browser shows and happy-dom
 * cannot: where each tab and its label land.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession } from './support/fixtures'

/** One unread row: the tabs are drawn only over a feed that has rows. */
const ROW = {
  id: 'n1',
  type: 'booking.confirmed',
  title: 'Booking confirmed',
  body: 'See you there',
  sent_at: '2026-11-10T08:00:00Z',
  read_at: null,
  action_data: null,
}

/** The bell of `role` in a phone window of `width`, speaking `language`. */
async function openBell(
  page: Page,
  role: 'user' | 'master',
  width: number,
  language: 'ru' | 'en',
): Promise<void> {
  await page.setViewportSize({ width, height: 844 })
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ role, language }))
  api.on('GET', '/api/v1/masters/me', { status: 'verified', display_name: 'Ann', methods: [] })
  api.on('GET', '/api/v1/notifications', { items: [ROW], next_cursor: null, unread: 1 })
  await seedSession(page)
  await page.addInitScript((code) => localStorage.setItem('velo.locale', code), language)
  await page.goto(`/${role}/notifications`)
  await expect(page.getByRole('tablist').getByRole('tab')).toHaveCount(4)
}

/** How the row lays its tabs out: what it hides, what leaves its pill, and the pills' shape. */
function layoutOfTabs(page: Page) {
  return page.getByRole('tablist').evaluate((track) => {
    const row = track.getBoundingClientRect()
    const tabs = [...track.querySelectorAll('[role="tab"]')]
    const spilled = tabs.filter((tab) => {
      const pill = tab.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(tab)
      const label = text.getBoundingClientRect()
      return (
        pill.left < row.left ||
        pill.right > row.right + 0.5 ||
        label.left < pill.left - 0.5 ||
        label.right > pill.right + 0.5
      )
    })
    const boxes = tabs.map((tab) => tab.getBoundingClientRect())
    return {
      hidden: track.scrollWidth - track.clientWidth,
      spilled: spilled.map((tab) => tab.textContent?.trim()),
      // A pill narrower than this has corners that cross the row's rounded rim.
      slivers: boxes.filter((box) => box.width < 36).length,
      lines: new Set(boxes.map((box) => Math.round(box.top))).size,
      heights: [...new Set(boxes.map((box) => Math.round(box.height)))],
      fontSize: [...new Set(tabs.map((tab) => getComputedStyle(tab).fontSize))],
    }
  })
}

for (const role of ['user', 'master'] as const) {
  // The owner's pick (FE-345): one line, 14px labels, 12px on a 320 px screen.
  for (const [width, size] of [
    [320, '12px'],
    [390, '14px'],
  ] as const) {
    test(`${role}: the four tabs are whole on one line at ${width}px`, async ({ page }) => {
      await openBell(page, role, width, 'ru')
      await expect
        .poll(() => layoutOfTabs(page))
        .toEqual({
          hidden: 0,
          spilled: [],
          slivers: 0,
          lines: 1,
          heights: [44],
          fontSize: [size],
        })
    })
  }
}

// An instance may re-word a tab (the texts slot): a word too long for the line
// moves to a second one, it is not cut.
test('a tab too long for the line takes a second one', async ({ page }) => {
  await page.route('**/config.json', (route) => route.fulfill({ json: { locales: 'en' } }))
  await page.route('**/texts/ui/en.json', (route) =>
    route.fulfill({ json: { common: { other: 'Miscellaneousnotifications' } } }),
  )
  await openBell(page, 'user', 320, 'en')
  await expect(page.getByRole('tab', { name: 'Miscellaneousnotifications' })).toBeVisible()
  await expect.poll(() => layoutOfTabs(page)).toMatchObject({ hidden: 0, spilled: [], lines: 2 })
})
