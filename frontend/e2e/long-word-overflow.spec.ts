/**
 * FE-340, FE-352: a word with no break must not spill out of the box that quotes it.
 *
 * A group, a school or a person's name is text the user typed. One word of it
 * (a link, a hashtag, a long compound) is wider than a phone, and a box that does
 * not break it lets it spill: a toast runs off the screen; a modal, a sheet or a
 * screen, which scrolls vertically, pans sideways. FE-340 covers the shared
 * blocks, FE-352 the master's screens that print a student's name or words. The
 * diary's own cases are in `diary-overflow.spec.ts`.
 *
 * What a browser shows and happy-dom cannot: the width a box's content spills by.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './support/test'
import { mockApi, type MockApi } from './support/api'
import { makePractice, makeUser, mockSignedIn, paged, seedSession } from './support/fixtures'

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

/** A student's profile as their master sees it; `detail` overrides the answer. */
async function openStudent(
  page: Page,
  width: number,
  detail: Record<string, unknown> = {},
): Promise<MockApi> {
  const api = await signedIn(page, width, 'master')
  api.on('GET', '/api/v1/masters/me/students/s1', {
    name: WORD,
    avatar_url: null,
    practices_count: 1,
    hours: 1,
    satisfaction_pct: null,
    recent_checkins: [],
    feedbacks: [],
    blocked: false,
    can_add_to_group: true,
    ...detail,
  })
  api.on('GET', '/api/v1/masters/me/students/s1/groups', { groups: [] })
  api.on('GET', '/api/v1/masters/me/groups', { items: [] })
  await page.goto('/master/students/s1')
  return api
}

/** A row of the master's students called {@link WORD}. */
const STUDENT = {
  id: 's1',
  name: WORD,
  avatar_url: null,
  practices_count: 1,
  needs_attention: false,
}

/** A review by a student called {@link WORD}, one word long as well. */
const REVIEW = {
  user_id: 's1',
  reviewer_name: WORD,
  avatar_url: null,
  rating: 'low',
  comment: WORD,
  practice_title: 'Breathwork',
  created_at: '2026-11-01T10:00:00Z',
}

/** The master's list of students: one, called {@link WORD}. */
async function openStudents(page: Page, width: number): Promise<void> {
  const api = await signedIn(page, width, 'master')
  api.on('GET', '/api/v1/masters/me/students', paged([STUDENT]))
  // FE-443: the invite above the list reads the master's link as it opens.
  api.on('POST', '/api/v1/masters/me/students/invite', {
    invite_url: 'https://example.invalid/i/students__00000000000000000000000000000000',
  })
  await page.goto('/master/students')
}

/** Practice `p1` of the signed-in master, with one participant and their check-in. */
async function masterPractice(
  page: Page,
  width: number,
  status: 'scheduled' | 'completed',
  name: string,
  comment?: string,
): Promise<MockApi> {
  const api = await signedIn(page, width, 'master')
  api.on('GET', '/api/v1/practices/p1', makePractice({ id: 'p1', status }))
  api.on('GET', '/api/v1/practices/p1/attendance', {
    practice_id: 'p1',
    total: 1,
    attended: 1,
    no_show: 0,
    pending: 0,
    items: [
      {
        booking_id: 'b1',
        user_id: 's1',
        status: 'attended',
        joined_at: null,
        left_at: null,
        user_display_name: name,
        user_avatar_url: null,
        checkin: comment === undefined ? null : { mood: 3, comment },
      },
    ],
  })
  return api
}

/** A score distribution with one low answer. */
const ZONES = { bad: 0, low: 1, neutral: 0, good: 0, fire: 0 }

/** The scroll box of a screen in the app shell: what pans under the thumb. */
const SCREEN = '.mobile-layout__main'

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
    await openStudent(page, width, { blocked: true })
    await page.getByRole('button', { name: 'Unblock the user' }).click()
    await expect(page.locator('.v-confirm__panel')).toBeVisible()
    expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
  })

  test(`a sheet about a student with a long name does not pan at ${width} px`, async ({ page }) => {
    await openStudent(page, width)
    await page.getByRole('button', { name: 'Student menu' }).click()
    await page.getByRole('menuitem', { name: 'Remove from the group' }).click()
    expect(await spill(page.locator('.v-sheet__panel'))).toBe(0)
  })

  test(`the tag sheet for a student with a long name does not pan at ${width} px`, async ({
    page,
  }) => {
    const api = await openStudent(page, width)
    api.on('GET', '/api/v1/masters/me/tags', { tags: [] })
    await page.getByRole('button', { name: 'Student menu' }).click()
    await page.getByRole('menuitem', { name: 'Add a tag' }).click()
    expect(await spill(page.locator('.v-sheet__panel'))).toBe(0)
  })

  test(`the message window for a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    await openStudents(page, width)
    await page.getByRole('button', { name: 'Write a message' }).click()
    expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
  })

  test(`the students list with a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    await openStudents(page, width)
    expect(await spill(page.locator(SCREEN))).toBe(0)
    await expect(page.getByRole('button', { name: 'Write a message' })).toBeInViewport({ ratio: 1 })
  })

  test(`the profile of a student with a long name does not pan at ${width} px`, async ({
    page,
  }) => {
    await openStudent(page, width)
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`a long word in a check-in or a review does not pan the profile at ${width} px`, async ({
    page,
  }) => {
    const created_at = '2026-11-01T10:00:00Z'
    await openStudent(page, width, {
      name: 'Anna Petrova',
      recent_checkins: [{ mood: 3, comment: WORD, created_at }],
      feedbacks: [{ rating: 3, comment: WORD, created_at }],
    })
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`the master's summary with a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/masters/me/students', paged([{ ...STUDENT, needs_attention: true }]))
    api.on('GET', '/api/v1/masters/me/reviews', paged([REVIEW]))
    await page.goto('/master/summary')
    // Two requests draw two blocks: wait for both before measuring.
    await expect(page.locator('.summary__attn-name')).toBeVisible()
    await expect(page.locator('.summary__feedback-name')).toBeVisible()
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`the attendance list with a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    await masterPractice(page, width, 'completed', WORD)
    await page.goto('/master/practices/p1/roster')
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`the check-ins of a practice by a long student name do not pan at ${width} px`, async ({
    page,
  }) => {
    await masterPractice(page, width, 'completed', WORD, WORD)
    await page.goto('/master/practices/p1/attendance')
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`a practice's booked list with a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    await masterPractice(page, width, 'scheduled', WORD)
    await page.goto('/master/practices/p1/detail')
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`a past practice's review by a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    const api = await masterPractice(page, width, 'completed', 'Anna Petrova')
    api.on('GET', '/api/v1/practices/p1/insights', {
      practice_id: 'p1',
      participants: 1,
      checkins: ZONES,
      feedbacks: ZONES,
      comments_count: 1,
    })
    api.on('GET', '/api/v1/practices/p1/reviews', paged([REVIEW]))
    await page.goto('/master/practices/p1/detail')
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`a review to attend to by a long student name does not pan at ${width} px`, async ({
    page,
  }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/masters/me/analytics', {
      practices_count: 1,
      practices_delta_pct: null,
      bookings_count: 1,
      bookings_delta_pct: null,
      checkins_count: 1,
      checkins_delta_pct: null,
      feedbacks_count: 1,
      feedbacks_delta_pct: null,
      checkin_rate_pct: 100,
      checkin_rate_delta_pp: null,
      feedback_rate_pct: 100,
      feedback_rate_delta_pp: null,
      checkins: ZONES,
      feedbacks: ZONES,
      conducted_practices: [],
    })
    api.on('GET', '/api/v1/masters/me/reviews', paged([REVIEW]))
    await page.goto('/master/analytics')
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })

  test(`a long student name leaves a review's date on one line at ${width} px`, async ({
    page,
  }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/practices/p1/analytics', {
      practice_id: 'p1',
      title: 'Breathwork',
      direction: null,
      scheduled_at: '2026-11-01T10:00:00Z',
      timezone: 'UTC',
      attended: 1,
      before: ZONES,
      after: ZONES,
      pairs_total: 0,
      reviews_total: 1,
      viewer_role: 'leader',
      school_id: null,
      master_name: 'Ann',
      master_avatar_url: null,
    })
    api.on('GET', '/api/v1/practices/p1/analytics/pairs', paged([]))
    api.on(
      'GET',
      '/api/v1/practices/p1/analytics/reviews',
      paged([
        {
          user_id: 's1',
          name: WORD,
          avatar_url: null,
          comment: 'Fine',
          created_at: '2026-11-01T10:00:00Z',
          is_school_student: false,
        },
      ]),
    )
    await page.goto('/master/analytics/practice/p1')
    // The screen breaks any word, the date included: count its line boxes.
    const lines = await page.locator('.practice-analytics__review-date').evaluate((el) => {
      const text = document.createRange()
      text.selectNodeContents(el)
      return text.getClientRects().length
    })
    expect(lines).toBe(1)
    expect(await spill(page.locator(SCREEN))).toBe(0)
  })
}
