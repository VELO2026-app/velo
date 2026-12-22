/**
 * The viewer of an education document under a real finger and over the real pdf.js (FE-405).
 *
 * A finger's sideways move reaches the app only where `touch-action` keeps the browser off it; a
 * synthetic pointer event knows nothing of that, so the swipe is made with the browser's own
 * touch input (CDP, Chromium). pdf.js is a stand-in in the unit tests: here it draws a page, and
 * loses its worker and its chunk.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, seedSession } from './support/fixtures'

const DOCUMENTS = '/api/v1/masters/me/documents'
/** Taller than the sheet, so the sheet scrolls. */
const SCAN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2400"><rect width="400" height="2400" fill="#cde"/></svg>'
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]/Contents 4 0 R>>endobj
4 0 obj<</Length 27>>stream
1 0 0 rg 0 0 200 300 re f
endstream endobj
trailer<</Root 1 0 R>>
%%EOF`

/** The master's documents screen with a picture, a picture and a PDF, the viewer on `first`. */
async function openViewer(page: Page, first: number): Promise<void> {
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ role: 'master' }))
  const types = ['image/png', 'image/png', 'application/pdf']
  api.on('GET', DOCUMENTS, {
    documents: types.map((content_type, i) => ({
      id: `d${i}`,
      title: `Diploma ${i}`,
      institution: 'KNU',
      year: 2019,
      content_type,
      size_bytes: 10,
      status: 'verified',
      created_at: '2026-11-01T10:00:00Z',
    })),
  })
  await page.route(`**${DOCUMENTS}/*/file`, (route) =>
    route.fulfill(
      route.request().url().includes('/d2/')
        ? { contentType: 'application/pdf', body: PDF }
        : { contentType: 'image/svg+xml', body: SCAN },
    ),
  )
  await seedSession(page)
  await page.goto('/master/profile/education')
  await page.locator('.edu-row button').nth(first).click()
}

const count = (page: Page) => page.locator('.doc-viewer__count')

/** One finger down in the middle of the sheet, moved by (dx, dy) in steps, and up. */
async function drag(page: Page, dx: number, dy: number): Promise<void> {
  const box = (await page.locator('.doc-viewer__sheet').boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const touch = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', part = 0) =>
    touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * part, y: y + dy * part }],
    })
  await send('touchStart')
  for (let step = 1; step <= 10; step += 1) await send('touchMove', step / 10)
  await send('touchEnd')
  await touch.detach()
}

test('a finger on the scan turns the documents sideways and scrolls the scan down', async ({
  page,
}) => {
  await openViewer(page, 0)
  await expect(page.locator('.doc-viewer__image')).toBeVisible()
  await expect(count(page)).toHaveText('1 / 3')

  await drag(page, -150, 10)
  await expect(count(page)).toHaveText('2 / 3')
  await expect(page.locator('.doc-viewer__image')).toBeVisible()

  await drag(page, 0, -200)
  await expect
    .poll(() => page.locator('.doc-viewer__sheet').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(50)
  await expect(count(page)).toHaveText('2 / 3')

  await drag(page, 150, 10)
  await expect(count(page)).toHaveText('1 / 3')
})

for (const lost of ['worker', 'library'] as const) {
  test(`a PDF whose ${lost} did not load offers a Retry, and the Retry draws it`, async ({
    page,
    crashes,
  }) => {
    const noise = /dynamically imported module|MIME type|module script|Unexpected token/
    crashes.allow({
      reason: 'the spec loses a file of pdf.js on purpose',
      console: [noise],
      errors: [noise],
      screen: ['screen-error'],
    })
    let gone = true
    let loads = 0
    page.on('load', () => (loads += 1))
    await page.route(/\/assets\/pdf(\.worker)?-[^/]+\.js$/, (route) => {
      const request = route.request()
      // The worker's script and the module that starts it share a name; a module is asked for
      // with an Origin.
      const script = !request.headers().origin
      const wanted = lost === 'worker' ? script : request.url().includes('/pdf-')
      // The way `vite preview` answers a file it no longer has.
      if (gone && wanted)
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
      return route.continue()
    })
    await openViewer(page, 2)
    const retry = page.locator('.doc-viewer').getByRole('button', { name: 'Retry' })
    await expect(retry).toBeVisible()

    gone = false
    await retry.click()
    const canvas = page.locator('.pdf-pages__page')
    await expect
      .poll(() =>
        canvas.evaluate((el: HTMLCanvasElement) => [
          ...(el.width ? el.getContext('2d')!.getImageData(5, 5, 1, 1).data : []),
        ]),
      )
      .toEqual([255, 0, 0, 255])
    // The page stayed: the viewer had the failure, not a reload.
    expect(loads).toBe(1)
  })
}
