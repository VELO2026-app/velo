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
 * FE-521: the same names as chips and tags on the master's four screens. A group
 * chip wraps and shows the whole name; a student's tag stays on one line, ends
 * with an ellipsis and opens in a card from a button of its own.
 *
 * FE-540: in a group's members the tag stands under the name, which is read
 * whole, and the button of a clipped tag is the right end of its pill.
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
  groups: { memberOf?: unknown[]; all?: unknown[] } = {},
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
  api.on('GET', '/api/v1/masters/me/students/s1/groups', { groups: groups.memberOf ?? [] })
  api.on('GET', '/api/v1/masters/me/groups', { items: groups.all ?? [] })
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

/** A long name with spaces, as long as {@link WORD}. */
const PHRASE = 'Practice group '.repeat(7).slice(0, 100).trim()

/** Custom group `g1` of the master, called `name`. */
function group(name: string): Record<string, unknown> {
  return { id: 'g1', kind: 'custom', name, members_count: 1 }
}

/** The master's custom group with one student, tagged `tag` or not at all. */
async function openGroup(page: Page, width: number, tag: string | null): Promise<MockApi> {
  const api = await signedIn(page, width, 'master')
  api.on('GET', '/api/v1/masters/me/groups', { items: [group('VIP')] })
  api.on(
    'GET',
    '/api/v1/masters/me/groups/g1/members',
    paged([{ id: 's1', name: 'Anna Petrova', avatar_url: null, tag }]),
  )
  await page.goto('/master/groups/g1')
  return api
}

/** The tag sheet of a student, with `tags` in the palette. */
async function openTagSheet(page: Page, width: number, tags: string[]): Promise<void> {
  const api = await openStudent(page, width, { name: 'Anna Petrova' })
  api.on('GET', '/api/v1/masters/me/tags', { tags })
  await page.getByRole('button', { name: 'Student menu' }).click()
  await page.getByRole('menuitem', { name: 'Add a tag' }).click()
}

/** How far a chip's own text spills past the chip: 0 is the whole name shown. */
async function hidden(chip: Locator): Promise<number> {
  await expect(chip).toBeVisible()
  return chip.evaluate((el) => el.scrollWidth - el.clientWidth)
}

const ellipsis = (text: Locator): Promise<string> =>
  text.evaluate((el) => getComputedStyle(el).textOverflow)

/** A block's box on the screen. */
async function box(
  block: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const found = await block.boundingBox()
  if (!found) throw new Error('the block is not on the screen')
  return found
}

/**
 * The button continues its pill: no gap, square corners between them, the same
 * top and height, a tap target wide and tall. Both boxes are read at once: a
 * sheet may still be sliding in.
 */
async function expectJoined(truncated: Locator): Promise<void> {
  const off = await truncated.evaluate((el) => {
    const pillEl = el.firstElementChild!
    const buttonEl = el.querySelector('.truncated-pill__reveal')!
    const pill = pillEl.getBoundingClientRect()
    const button = buttonEl.getBoundingClientRect()
    const pillStyle = getComputedStyle(pillEl)
    const buttonStyle = getComputedStyle(buttonEl)
    return {
      gap: Math.abs(button.left - pill.right),
      top: Math.abs(button.top - pill.top),
      height: Math.abs(button.height - pill.height),
      corners: [
        pillStyle.borderTopRightRadius,
        pillStyle.borderBottomRightRadius,
        buttonStyle.borderTopLeftRadius,
        buttonStyle.borderBottomLeftRadius,
      ],
      wide: button.width,
      tall: button.height,
    }
  })
  expect(off.gap).toBeLessThan(1)
  expect(off.top).toBeLessThan(1)
  expect(off.height).toBeLessThan(1)
  expect(off.corners).toEqual(['0px', '0px', '0px', '0px'])
  expect(off.wide).toBeGreaterThanOrEqual(44)
  expect(off.tall).toBeGreaterThanOrEqual(44)
}

/** TruncatedPill measures in a frame of its own: ask after it has had two. */
const measured = (page: Page): Promise<unknown> =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )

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

  test(`a long group name wraps inside the profile's chip at ${width} px`, async ({ page }) => {
    const memberOf = [
      { id: 'g1', name: WORD },
      { id: 'g2', name: PHRASE },
      { id: 'g3', name: 'VIP' },
    ]
    await openStudent(page, width, { name: 'Anna Petrova' }, { memberOf })
    const chips = page.locator('.profile__groups .v-tag')
    await expect(chips).toHaveCount(3)
    for (const chip of await chips.all()) expect(await hidden(chip)).toBe(0)
    expect(await spill(page.locator(SCREEN))).toBe(0)
    // A short name stays a one-line chip.
    const short = await chips.nth(2).boundingBox()
    const long = await chips.nth(0).boundingBox()
    expect(long!.height).toBeGreaterThan(short!.height * 1.5)
    expect(short!.height).toBeLessThan(32)
  })

  test(`a long group name wraps inside the remove sheet's chips at ${width} px`, async ({
    page,
  }) => {
    const all = [group(WORD), { ...group(PHRASE), id: 'g2' }, { ...group('VIP'), id: 'g3' }]
    await openStudent(page, width, { name: 'Anna Petrova' }, { all })
    await page.getByRole('button', { name: 'Student menu' }).click()
    await page.getByRole('menuitem', { name: 'Remove from the group' }).click()
    const chips = page.locator('.remove-from-group__chips .v-chip')
    await expect(chips).toHaveCount(3)
    for (const chip of await chips.all()) expect(await hidden(chip)).toBe(0)
    expect(await spill(page.locator('.v-sheet__panel'))).toBe(0)
    // The delete button stays reachable under the tall chips.
    const remove = page.getByRole('button', { name: 'Delete', exact: true })
    await remove.scrollIntoViewIfNeeded()
    await expect(remove).toBeInViewport({ ratio: 1 })
    expect((await chips.nth(2).boundingBox())!.height).toBe(44)
  })

  test(`a long group name wraps inside the add sheet's chips at ${width} px`, async ({ page }) => {
    const all = [group(WORD), { ...group(PHRASE), id: 'g2' }, { ...group('VIP'), id: 'g3' }]
    // `g2` already holds the student: the darker chip wraps like the others.
    const memberOf = [{ id: 'g2', name: PHRASE }]
    await openStudent(page, width, { name: 'Anna Petrova' }, { all, memberOf })
    await page.getByRole('button', { name: 'Student menu' }).click()
    await page.getByRole('menuitem', { name: 'Add to a group' }).click()
    const chips = page.locator('.add-to-group__chips .v-chip')
    await expect(chips).toHaveCount(3)
    expect(await spill(page.locator('.v-sheet__panel'))).toBe(0)
    for (const chip of await chips.all()) expect(await hidden(chip)).toBe(0)
    // A short name stays a one-line chip.
    expect((await chips.nth(2).boundingBox())!.height).toBe(44)
    // The add button stays reachable under the tall chips.
    const add = page.getByRole('button', { name: 'Add', exact: true })
    await add.scrollIntoViewIfNeeded()
    await expect(add).toBeInViewport({ ratio: 1 })
  })

  test(`a long tag in a group's members opens in a card at ${width} px`, async ({
    page,
    browserName,
  }) => {
    await openGroup(page, width, WORD)
    const row = page.locator('.group-detail__row-wrap')
    const reveal = row.getByRole('button', { name: `Expand: ${WORD}` })
    await expect(reveal).toBeInViewport({ ratio: 1 })
    expect(await spill(page.locator(SCREEN))).toBe(0)
    // Under the whole name: one line with an ellipsis, the button at its end.
    const title = row.locator('.v-list-row__title')
    const tag = row.locator('.v-tag')
    expect(await hidden(title)).toBe(0)
    expect((await box(tag)).y).toBeGreaterThanOrEqual(
      (await box(title)).y + (await box(title)).height,
    )
    expect(await ellipsis(row.locator('.truncated-pill__text'))).toBe('ellipsis')
    await expectJoined(row.locator('.truncated-pill'))

    // Tab from the row's own button reaches the tag's, with a ring to see.
    await row.getByRole('button', { name: 'Anna Petrova' }).focus()
    // Safari moves Tab between fields only; Option+Tab reaches the buttons.
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(reveal).toBeFocused()
    expect(await reveal.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid')

    // The card is a dialog named with the whole text (FE-523).
    const dialog = page.getByRole('dialog', { name: WORD, exact: true })
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key)
      await expect(dialog).toContainText(WORD)
      expect(await spill(page.locator('.v-modal__scroll'))).toBe(0)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(reveal).toBeFocused()
    }
    await reveal.click()
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(reveal).toBeFocused()
    await expect(page).toHaveURL(/\/master\/groups\/g1$/)
  })

  test(`long names all over a group's members do not pan at ${width} px`, async ({ page }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/masters/me/groups', { items: [group(WORD)] })
    api.on(
      'GET',
      '/api/v1/masters/me/groups/g1/members',
      paged([{ id: 's1', name: WORD, avatar_url: null, tag: PHRASE }]),
    )
    await page.goto('/master/groups/g1')
    await expect(page.locator('.truncated-pill__reveal')).toBeInViewport({ ratio: 1 })
    expect(await spill(page.locator(SCREEN))).toBe(0)
    await expect(page.getByRole('button', { name: 'Group menu' })).toBeInViewport({ ratio: 1 })
    // The name wraps and is read whole.
    const title = page.locator('.group-detail__row-wrap .v-list-row__title')
    expect(await hidden(title)).toBe(0)
    expect((await box(title)).height).toBeGreaterThan(44)
  })

  test(`a short tag in a group's members has no button at ${width} px`, async ({ page }) => {
    const api = await openGroup(page, width, 'VIP')
    await expect(page.locator('.group-detail__row-wrap .v-tag')).toHaveText('VIP')
    await measured(page)
    await expect(page.locator('.truncated-pill__reveal')).toHaveCount(0)
    expect(await ellipsis(page.locator('.truncated-pill__text'))).toBe('clip')
    // The tap goes through the row, the tag included, to the student's profile.
    api.on('GET', '/api/v1/masters/me/students/s1', {
      name: 'Anna Petrova',
      avatar_url: null,
      practices_count: 1,
      hours: 1,
      satisfaction_pct: null,
      recent_checkins: [],
      feedbacks: [],
      blocked: false,
      can_add_to_group: true,
    })
    api.on('GET', '/api/v1/masters/me/students/s1/groups', { groups: [] })
    // The row's own button lies over the tag: the tap lands on it.
    await page.locator('.group-detail__row-wrap .v-tag').click({ force: true })
    await expect(page).toHaveURL(/\/master\/students\/s1/)
  })

  test(`a short tag stands under the name, as wide as its own text, at ${width} px`, async ({
    page,
  }) => {
    await openGroup(page, width, 'VIP')
    const row = page.locator('.group-detail__row-wrap .v-list-row')
    const tag = row.locator('.v-tag')
    await expect(tag).toHaveText('VIP')
    await measured(page)
    const title = await box(row.locator('.v-list-row__title'))
    const pill = await box(tag)
    expect(pill.y).toBeGreaterThanOrEqual(title.y + title.height)
    expect(Math.abs(pill.x - title.x)).toBeLessThan(1)
    expect(pill.width).toBeLessThan(title.width / 2)
    // The avatar lines up with the name, not with the middle of the two.
    const avatar = await box(row.locator('.v-list-row__lead'))
    expect(Math.abs(avatar.y - title.y)).toBeLessThan(2)
  })

  test(`a member with no tag keeps the name level with the avatar at ${width} px`, async ({
    page,
  }) => {
    await openGroup(page, width, null)
    const row = page.locator('.group-detail__row-wrap .v-list-row')
    await expect(row).toBeVisible()
    const title = await box(row.locator('.v-list-row__title'))
    const avatar = await box(row.locator('.v-list-row__lead'))
    expect(Math.abs(avatar.y + avatar.height / 2 - (title.y + title.height / 2))).toBeLessThan(1)
  })

  test(`a picked chip's button has a focus ring apart from its edge at ${width} px`, async ({
    page,
    browserName,
  }) => {
    await openTagSheet(page, width, [WORD])
    const sheet = page.locator('.v-sheet__panel')
    const chip = sheet.getByRole('button', { name: WORD, exact: true })
    await chip.click()
    await expect(sheet.getByRole('textbox')).toHaveValue(WORD)
    const reveal = sheet.getByRole('button', { name: `Expand: ${WORD}` })
    await chip.focus()
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(reveal).toBeFocused()

    const ring = await reveal.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        line: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
        offset: parseFloat(style.outlineOffset),
        edge: parseFloat(style.borderTopWidth),
        edgeColor: style.borderTopColor,
        chipColor: getComputedStyle(el.previousElementSibling!).borderTopColor,
      }
    })
    // The button's outline is the picked chip's own, so the two read as one.
    expect(ring.edgeColor).toBe(ring.chipColor)
    // The ring is that colour too: it shows only with the button's own fill
    // between it and the edge.
    expect(ring.line).toBe('solid')
    expect(-ring.offset - ring.width - ring.edge).toBeGreaterThanOrEqual(2)
  })

  test(`long tags in the palette are read before the pick at ${width} px`, async ({ page }) => {
    const twins = [`${WORD.slice(0, 99)}A`, `${WORD.slice(0, 99)}B`]
    await openTagSheet(page, width, [...twins, 'VIP', 'I'])
    const sheet = page.locator('.v-sheet__panel')
    await expect(sheet.locator('.truncated-pill__reveal')).toHaveCount(2)
    expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expectJoined(sheet.locator('.truncated-pill--clipped').first())

    // A one-letter chip is still a tap target wide.
    const tiny = await sheet.getByRole('button', { name: 'I', exact: true }).boundingBox()
    expect(tiny!.width).toBeGreaterThanOrEqual(44)

    await sheet.getByRole('button', { name: 'VIP', exact: true }).click()
    const field = sheet.getByRole('textbox')
    await expect(field).toHaveValue('VIP')

    const reveal = sheet.getByRole('button', { name: `Expand: ${twins[1]}` })
    await reveal.click()
    const card = page.locator('.v-modal__container')
    await expect(card).toContainText(twins[1]!)
    await expect(card).toHaveAccessibleName(twins[1]!)
    await page.keyboard.press('Escape')
    // Escape closed the card only; the sheet keeps the pick.
    await expect(card).toHaveCount(0)
    await expect(reveal).toBeFocused()
    await expect(field).toHaveValue('VIP')

    await sheet.getByRole('button', { name: twins[1]!, exact: true }).click()
    await expect(field).toHaveValue(twins[1]!)
  })
}

// 372 px gives a member's row the width Goodo leaves it on a 390 px screen: its
// side rails are 33px against the core's 24px.
for (const width of [372, 390, 430]) {
  test(`ordinary names and tags are whole in a member's row at ${width} px`, async ({ page }) => {
    const api = await signedIn(page, width, 'master')
    api.on('GET', '/api/v1/masters/me/groups', { items: [group('VIP')] })
    api.on(
      'GET',
      '/api/v1/masters/me/groups/g1/members',
      paged([
        { id: 's1', name: 'Анна', avatar_url: null, tag: 'Постоянные клиенты' },
        { id: 's2', name: 'Anna', avatar_url: null, tag: 'Йога для начинающих' },
        {
          id: 's3',
          name: 'Александра Константинопольская',
          avatar_url: null,
          tag: 'Постоянные клиенты',
        },
      ]),
    )
    await page.goto('/master/groups/g1')
    const tags = page.locator('.group-detail__row-wrap .truncated-pill__text')
    await expect(tags).toHaveCount(3)
    await measured(page)
    for (const tag of await tags.all()) expect(await hidden(tag)).toBe(0)
    for (const name of await page.locator('.v-list-row__title').all()) {
      expect(await hidden(name)).toBe(0)
    }
    await expect(page.locator('.truncated-pill__reveal')).toHaveCount(0)
  })
}
