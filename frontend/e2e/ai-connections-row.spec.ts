/**
 * FE-513: a connection's status badge must not run under its revoke button.
 *
 * The badge keeps its text on one line, so beside the name it could not shrink
 * with the column and slid under the button. The row is measured with the words
 * of every language, at the narrowest and the usual phone width, and with the
 * longest name the backend takes. Boxes on screen: happy-dom has none
 * (docs/testing.md, rule 12).
 */
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession } from './support/fixtures'

/** The names a connection may carry; the backend takes up to 100 characters. */
const NAMES = {
  // One line high: the badge under it is still level with the button.
  'a one-word name': 'Claude',
  'a two-word name': 'ИИ-помощник Анны',
  'a long name':
    'Мой домашний помощник для дневника и записей на практики по вечерам и выходным дням',
  'a name of one unbroken word': 'Connection'.repeat(10),
}

/** A live connection called `name`. */
function connection(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    kind: 'oauth',
    prefix: 'abcd1234',
    scopes: ['diary:read'],
    created_at: '2026-12-09T11:00:00Z',
    last_used_at: null,
    revoked_at: null,
  }
}

for (const language of ['ru', 'uk', 'en']) {
  for (const width of [320, 390]) {
    test(`the badge and the revoke button stand apart: ${language}, ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.addInitScript((l) => localStorage.setItem('velo.locale', l), language)
      const api = await mockApi(page)
      mockSignedIn(api, makeUser({ language }))
      api.on('GET', '/api/v1/users/me/mcp-tokens', {
        items: Object.values(NAMES).map((name, i) => connection(`c${i}`, name)),
        oauth_connect_available: true,
        scope_labels: [{ scope: 'diary:read', label: 'Read the diary' }],
      })
      await seedSession(page)
      await page.goto('/user/profile/ai-connections')

      for (const [kind, name] of Object.entries(NAMES)) {
        const row = page.locator('[data-test="token-row"]').filter({ hasText: name })
        await expect(row.locator('[data-test="connected-badge"]')).toBeVisible()
        const faults = await row.evaluate((el, isUsualWidth) => {
          const text = document.createRange()
          text.selectNodeContents(el.querySelector('.ai-conn__item-name > span')!)
          const boxes = {
            name: text.getBoundingClientRect(),
            badge: el.querySelector('[data-test="connected-badge"]')!.getBoundingClientRect(),
            button: el.querySelector('[data-test="revoke"]')!.getBoundingClientRect(),
          }
          const card = el.getBoundingClientRect()
          const list = Object.entries(boxes)
          const found = list
            .filter(([, b]) => b.left < card.left || b.right > card.right)
            .map(([n]) => `${n} leaves the card`)
          // A name squeezed by the badge breaks inside the word.
          if (el.textContent.includes('Claude') && text.getClientRects().length > 1) {
            found.push('the one-word name is broken')
          }
          // At the usual width the badge fits beside the button, which stays in the corner.
          if (isUsualWidth && boxes.button.top > boxes.name.bottom) {
            found.push('the button left its corner')
          }
          list.forEach(([n, a], i) => {
            for (const [m, b] of list.slice(i + 1)) {
              const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
              const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
              if (x > 0.5 && y > 0.5) found.push(`${n} and ${m} overlap by ${Math.round(x)} px`)
            }
          })
          return found
        }, width === 390)
        expect.soft(faults, kind).toEqual([])
      }
    })
  }
}
