/**
 * A screen whose code did not load still opens when it is asked for (FE-362).
 *
 * Telegram on macOS: the diary would not open until the app was closed. WebKit keeps a failed
 * module request for the life of the web view, so a reload alone asked the server for nothing;
 * and the idle warm-up of the tabs had spent the one silent reload before anybody asked.
 *
 * The lost file is answered the way `vite preview` answers a chunk it no longer has (200, HTML).
 * WebKit's memory is written into the answer -- once lost, the module loader never gets the file
 * until the app has asked for it itself (`fetch`) -- so Chromium, which would simply ask again,
 * tells the same story. The `smoke-webkit` run meets the real engine.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './support/test'
import type { CrashAllowance } from './support/allowance'
import { mockApi } from './support/api'
import { makeUser, mockSignedIn, paged, seedSession } from './support/fixtures'
import { settle, trackApi } from './support/settle'

const DIARY_CHUNK = /\/assets\/DiaryFeedView-[^/]+\.js$/
const APP_CHUNK = /\/assets\/app-[^/]+\.js$/
/** The master zone: its shell and its first screen, two lazy files of one navigation. */
const MASTER_ZONE = /\/assets\/Master(Shell|DashboardView)-[^/]+\.js$/

/** What the engines and the app's own reporter say about a module that did not load. */
const LOST_MODULE =
  /dynamically imported module|Importing a module script failed|module script|MIME type/

const LOST_CHUNK: CrashAllowance = {
  reason: 'the spec loses a chunk on purpose',
  console: [LOST_MODULE],
  errors: [LOST_MODULE],
}

/**
 * Lose the file `pattern` matches until {@link recover}, or for one request with `once`.
 * A file that was lost stays lost for the module loader until a `fetch` of it succeeds.
 */
async function loseChunk(page: Page, pattern: RegExp, { once = false } = {}) {
  let gone = true
  let remembered = false
  let documents = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents += 1
  })
  await page.route(pattern, (route) => {
    if (!gone && route.request().resourceType() === 'fetch') remembered = false
    if (!gone && !remembered) return route.continue()
    remembered = true
    if (once) gone = false
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      headers: { 'cache-control': 'no-cache' },
      body: '<!doctype html>',
    })
  })
  return {
    /** How many pages the app has loaded. */
    documents: () => documents,
    /** The server has the file again. */
    recover: () => {
      gone = false
    },
  }
}

async function signedIn(page: Page): Promise<void> {
  mockSignedIn(await mockApi(page))
  await seedSession(page)
}

/** On the dashboard, past the warm-up that met the lost diary chunk. */
async function openDashboard(page: Page): Promise<void> {
  await signedIn(page)
  const tracker = trackApi(page)
  const warmUp = page.waitForResponse(DIARY_CHUNK)
  await page.goto('/user/dashboard')
  await warmUp
  await settle(page, tracker)
}

const diaryTab = (page: Page) => page.locator('.v-tabbar button[aria-label="Diary"]')

test.beforeEach(({ crashes }) => crashes.allow(LOST_CHUNK))

test('the file is back: the tap opens the diary as a new page', async ({ page }) => {
  const server = await loseChunk(page, DIARY_CHUNK)
  await openDashboard(page)

  server.recover()
  await diaryTab(page).click()

  await expect(page.locator('.composer')).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/user/diary')
  // The dashboard and the diary: the warm-up reloaded nothing.
  expect(server.documents()).toBe(2)
})

test('the file stays lost: one silent retry, then "try again", no loop', async ({
  page,
  crashes,
}) => {
  crashes.allow({ reason: 'the spec expects the "try again" screen', screen: ['screen-error'] })
  const server = await loseChunk(page, DIARY_CHUNK)
  await openDashboard(page)

  await diaryTab(page).click()

  await expect(page.getByTestId('screen-error')).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/user/diary')
  // The dashboard, the diary asked for, and its one retry.
  expect(server.documents()).toBe(3)

  // The way out, once the file is back.
  server.recover()
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('.composer')).toBeVisible()
})

test('the application chunk is lost once: the app reloads itself and starts', async ({ page }) => {
  await signedIn(page)
  const server = await loseChunk(page, APP_CHUNK, { once: true })

  await page.goto('/user/dashboard')

  await expect(diaryTab(page)).toBeVisible()
  expect(server.documents()).toBe(2)
})

/** The app's own router, for a navigation no control of the screen offers. */
async function navigate(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    type Root = Element & {
      __vue_app__: {
        config: { globalProperties: { $router: { push(path: string): Promise<unknown> } } }
      }
    }
    const root = document.querySelector('#app') as Root
    root.__vue_app__.config.globalProperties.$router.push(to).catch(() => undefined)
  }, path)
}

test('both files of a zone are lost: the screen being left is not reloaded', async ({
  page,
  crashes,
}) => {
  crashes.allow({ reason: 'the spec expects the "try again" screen', screen: ['screen-error'] })
  // An admin who is a verified master: starts in the admin zone and may enter the master's.
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ role: 'admin' }))
  api.on('GET', '/api/v1/masters/me', { status: 'verified', display_name: 'Ann', methods: [] })
  // The window is a phone's: the admin starts on its home (FE-450), which counts the queues.
  api.on('GET', '/api/v1/admin/stats', {
    users_count: 1,
    masters_count: 1,
    practices_count: 0,
    pending_verifications: 0,
    pending_method_changes: 0,
  })
  api.on('GET', '/api/v1/admin/reports', paged([]))
  api.on('GET', '/api/v1/support/tickets', {
    tickets: [],
    next_cursor: null,
    counts: { open: 0, mine: 0, closed: 0 },
  })
  await seedSession(page)
  await loseChunk(page, MASTER_ZONE)
  const documents: string[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      documents.push(new URL(request.url()).pathname)
    }
  })
  const tracker = trackApi(page)
  await page.goto('/user/dashboard')
  await settle(page, tracker)

  await navigate(page, '/master/dashboard')

  await expect(page.getByTestId('screen-error')).toBeVisible()
  expect(documents).toEqual(['/user/dashboard', '/master/dashboard', '/master/dashboard'])
})
