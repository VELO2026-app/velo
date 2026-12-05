/**
 * FE-340: a name with no break must not spill out of the shared blocks that quote it.
 *
 * A group, a school or a person's name is text the user typed. One word of it
 * (a link, a hashtag, a long compound) is wider than a phone, and a box that does
 * not break it lets it spill: a toast runs off the screen, a modal or a sheet,
 * which scrolls vertically, pans sideways. The diary's own cases are in
 * `diary-overflow.spec.ts`.
 *
 * What a browser shows and happy-dom cannot: the width a box's content spills by.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi, type MockApi } from './support/api'
import { makeUser, mockSignedIn, paged, seedSession } from './support/fixtures'

/** One word as long as the backend lets a group or school name be (100). */
const WORD = 'Practice'.repeat(13).slice(0, 100)

/** A signed-in `role` in a phone window of `width`. */
async function signedIn(page: Page, width: number, role: 'user' | 'master'): Promise<MockApi> {
  await page.setViewportSize({ width, height: 844 })
  const api = await mockApi(page)
  mockSignedIn(api, makeUser({ role }))
  api.on('GET', '/api/v1/masters/me', { status: 'verified', display_name: 'Ann', methods: [] })
  await seedSession(page)
  return api
}

/** The profile of a student called {@link WORD}, as their master sees it. */
async function openStudent(page: Page, width: number, blocked: boolean): Promise<void> {
  const api = await signedIn(page, width, 'master')
  api.on('GET', '/api/v1/masters/me/students/s1', {
    name: WORD,
    avatar_url: null,
    practices_count: 1,
    hours: 1,
    satisfaction_pct: null,
    recent_checkins: [],
    feedbacks: [],
    blocked,
    can_add_to_group: true,
  })
  api.on('GET', '/api/v1/masters/me/students/s1/groups', { groups: [] })
  api.on('GET', '/api/v1/masters/me/groups', { items: [] })
  await page.goto('/master/students/s1')
}

/** How far the content of the block spills past its box sideways. */
async function spill(block: Locator): Promise<number> {
  await expect(block).toContainText(WORD)
  return block.evaluate((el) => el.scrollWidth - el.clientWidth)
}

for (const width of [390, 430]) {
  test(`a toast with a long group name stays on the screen at ${width} px`, async ({ page }) => {
    const api = await signedIn(page, width, 'user')
    api.on('POST', '/api/v1/masters/groups/join', { group_id: 'g1', group_name: WORD })
    await page.goto('/groups/join/token')
    expect(await spill(page.locator('.v-toast'))).toBe(0)
  })

  test(`a confirm dialog with a long group name does not pan at ${width} px`, async ({ page }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/masters/me/groups', {
      items: [{ id: 'g1', kind: 'custom', name: WORD, members_count: 0 }],
    })
    api.on('GET', '/api/v1/masters/me/groups/g1/members', paged([]))
    await page.goto(`/master/groups/g1?kind=custom&name=${WORD}`)
    await page.getByRole('button', { name: 'Group menu' }).click()
    await page.getByRole('menuitem', { name: 'Delete the group' }).click()
    expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
  })

  test(`a warning panel with a long student name does not pan at ${width} px`, async ({ page }) => {
    await openStudent(page, width, true)
    await page.getByRole('button', { name: 'Unblock the user' }).click()
    await expect(page.locator('.v-confirm__panel')).toBeVisible()
    expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
  })

  test(`a sheet about a student with a long name does not pan at ${width} px`, async ({ page }) => {
    await openStudent(page, width, false)
    await page.getByRole('button', { name: 'Student menu' }).click()
    await page.getByRole('menuitem', { name: 'Remove from the group' }).click()
    expect(await spill(page.locator('.v-sheet__panel'))).toBe(0)
  })

  test(`the message window for a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    const api = await signedIn(page, width, 'master')
    api.on(
      'GET',
      '/api/v1/masters/me/students',
      paged([
        { id: 's1', name: WORD, avatar_url: null, practices_count: 1, needs_attention: false },
      ]),
    )
    await page.goto('/master/students')
    // The list row under the button spills too (a screen's own row, not a shared
    // block), which leaves the button off the screen: send the click to it.
    await page.getByRole('button', { name: 'Write a message' }).dispatchEvent('click')
    expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
  })
}
