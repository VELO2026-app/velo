/**
 * A button with an icon and a label draws them in one row (FE-365).
 *
 * The app's reset draws every svg as a block (src/styles/global.css). VButton
 * wrapped its slot in a plain inline span, so an icon put next to the label
 * took a line of its own: the copy button of the AI-connections screen stood
 * 64 px tall with the icon above the word. The kit now lays the slot out as a
 * row; the spec reads the boxes in a real browser, which happy-dom cannot
 * (docs/testing.md, rule 12).
 *
 * The host is the button of the report: the copy button under the MCP address
 * (the address shows only with an API base; BE-325: the door is on every
 * instance, the option `oauth` is required).
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession } from './support/fixtures'

test('the copy button of the AI-connections screen: icon and label in one row', async ({
  page,
}) => {
  await page.route('**/config.json', (route) =>
    route.fulfill({
      json: { apiBaseUrl: 'https://api.example.test', options: { oauth: 'true' } },
    }),
  )
  const api = await mockApi(page)
  mockSignedIn(api, makeUser())
  api.on('GET', '/api/v1/users/me/mcp-tokens', {
    items: [],
    oauth_connect_available: true,
    scope_labels: [{ scope: 'diary:read', label: 'Read the diary' }],
  })
  await seedSession(page)
  await page.goto('/user/profile/ai-connections')

  const button = page.getByRole('button', { name: 'Copy', exact: true })
  await expect(button).toBeVisible()
  const geometry = await button.evaluate((el) => {
    const icon = el.querySelector('svg')!.getBoundingClientRect()
    const range = document.createRange()
    // The label: the text node's box, not the icon's.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    })
    range.selectNodeContents(walker.nextNode()!)
    const label = range.getBoundingClientRect()
    return {
      iconRight: icon.right,
      labelLeft: label.left,
      centerShift: Math.abs((icon.top + icon.bottom) / 2 - (label.top + label.bottom) / 2),
    }
  })
  // The icon sits left of the label, centred on it (before the fix: 18 px above it).
  expect(geometry.iconRight).toBeLessThanOrEqual(geometry.labelLeft)
  expect(geometry.centerShift).toBeLessThanOrEqual(1)
})
