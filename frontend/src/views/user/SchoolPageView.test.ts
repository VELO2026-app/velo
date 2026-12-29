// =============================================================================
// VELO Frontend -- SchoolPageView Screen Tests (tz-curator.md §1.6)
// =============================================================================
//
// ONE page, three viewers: member-facing differences key off the server's
// viewer.relation; the CURATOR'S MANAGEMENT blocks key off relation AND zone
// (FE-93 -- in user mode a curator reads the page as an ordinary member,
// because every masters-surface call behind those blocks answers 403 there).
// Per the owner's 2026-09-19 cut the page is:
// hero -> edit school (i18n:user.screens.schoolPage.edit.title) + four nav
// rows -> the create-practice CTA (i18n:user.screens.schoolPage.createPractice)
// -> nearest practices (i18n:user.screens.schoolPage.tabs.upcoming2)
// (≤5, the page's LAST element). The rosters, the
// journal, the header «⋯» menu and the invite/transfer/delete actions are
// GONE from this page -- their tests went with them. Still covered: the
// hero counters, relation/zone gating of rows/CTA, the edit sheet, the LEAVE
// flow (advisory preview + frozen-school 404 path), the transfer banner
// (server-driven accept/decline/cancel) and the analytics row, which since
// §6 MVP (owner 2026-10-02) navigates to the school analytics screen -- the
// zone only picks the route family.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import i18n from '@/locales'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import SchoolPageView from '@/views/user/SchoolPageView.vue'
import * as cgApi from '@/api/schools'
import { ApiResponseError } from '@/api/client'
import type { SchoolPageResponse, PracticeResponse } from '@/api/types'
import { phoneWindow } from '@/platform/testing'

vi.mock('@/api/schools')

const push = vi.fn()
const replace = vi.fn()
// Reactive: FE-78.4's race test flips `id` mid-test and the view's
// computed(watch) chain must react exactly as vue-router's real route would.
const routeState = reactive({
  name: 'user-school',
  params: { id: 'g1' },
  meta: {} as { alone?: boolean },
})
vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push, replace }),
}))

const toastSuccess = vi.fn()
const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: toastInfo }),
}))

// CalendarPracticeCard reads the viewer timezone; mock the composable so
// the suite needs no auth store (the page reads no store of its own).
vi.mock('@/composables/useViewerTimezone', async () => {
  const { ref } = await import('vue')
  return { useViewerTimezone: () => ref('Europe/Moscow') }
})

let app: App | null = null
let host: HTMLElement | null = null

/** Type a value into a field the test must find on screen. */
function typeInto(
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
): void {
  if (!el) throw new Error('the field is not on screen')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

function mount(pinia: Pinia = createPinia()): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(SchoolPageView).use(createTestI18n())
  // FE-157 4F: the page's data are Pinia Colada queries -- a fresh Pinia per
  // mount is a fresh cache, so no test sees another's answers (a test that
  // reopens the page passes the same Pinia to keep the cache).
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  // happy-dom's crypto.subtle settles across a macrotask boundary (the
  // branding hash rides on it) -- nextTick alone does not cross it.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

// VConfirmDialog / VBottomSheet all <Teleport to="body">, so some queries
// must run against document.body, not the mounted host.
function text(): string {
  return document.body.textContent ?? ''
}

function buttonWith(label: string): HTMLElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLElement>('button') ?? []).find(
    (b) => b.textContent?.trim().includes(label) || b.getAttribute('aria-label') === label,
  )
}

/** EXACT text match -- for dialog confirm buttons, where a substring
 *  search would hit the header's leave-school action
 *  (i18n:user.screens.schoolPage.leaveCta) before the dialog's leave
 *  confirm (i18n:user.screens.schoolPage.leave.confirmTitle). */
function buttonExact(label: string): HTMLElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

/** The §1.6 action/nav rows are VMenuRow DIVs (not buttons) -- look them up
 *  by exact label across body (teleported sheets live there too). */
function rowWith(label: string): HTMLElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLElement>('.v-menu-row')).find(
    (r) => r.textContent?.trim() === label,
  )
}

/** An overlay (edit sheet, leave dialog) while it is OPEN: mounted and not on its way out (a closing one lingers with Transition leave classes). */
function openOverlay(selector: '.v-sheet__overlay' | '.v-modal__overlay'): Element | null {
  const overlay = document.body.querySelector(selector)
  return overlay && !overlay.className.includes('leave') ? overlay : null
}

// -- Fixtures ---------------------------------------------------------------

function pageFixture(
  relation: 'curator' | 'master' | 'student',
  transfer: SchoolPageResponse['transfer'] = null,
  avatarUrl: string | null = null,
): SchoolPageResponse {
  return {
    id: 'g1',
    name: 'Тихая школа',
    description: 'Практики тишины',
    avatar_url: avatarUrl,
    curator: { user_id: 'u1', display_name: 'Мария Иванова', avatar_url: null },
    masters_count: 2,
    students_count: 5,
    viewer: { relation },
    transfer,
    created_at: '2026-08-01T00:00:00Z',
  }
}

function practiceFixture(id: string): PracticeResponse {
  return {
    id,
    master_id: 'u2',
    master_name: 'Пётр Сомов',
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-09-10T18:00:00Z',
    duration_minutes: 60,
    timezone: 'Europe/Moscow',
    max_participants: null,
    current_participants: 0,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'RUB',
    created_at: '2026-08-01T00:00:00Z',
    updated_at: null,
  }
}

const transferFixture = {
  to_user_id: 'u2',
  to_display_name: 'Пётр Сомов',
  requested_at: '2026-08-20T00:00:00Z',
}

// Wire the default "everything green, student viewer" load.
function mockHappyLoad(
  relation: 'curator' | 'master' | 'student',
  transfer: SchoolPageResponse['transfer'] = null,
): void {
  vi.mocked(cgApi.getSchoolPage).mockResolvedValue(pageFixture(relation, transfer))
  vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
    items: [practiceFixture('p1')],
    total: 1,
    limit: 20,
    offset: 0,
  })
  vi.mocked(cgApi.getSchoolLeavePreview).mockResolvedValue({
    upcoming_practices_targeting_school: 0,
  })
}

beforeEach(() => {
  routeState.name = 'user-school'
  routeState.params.id = 'g1'
  routeState.meta.alone = false
  Object.values(cgApi).forEach((fn) => vi.mocked(fn).mockReset())
  // §1.6 (owner 2026-09-22): the curator mounts SchoolInviteField under the
  // hero; give it an honest resolved link (the endpoint is get-or-mint).
  vi.mocked(cgApi.createSchoolInvite).mockResolvedValue({
    invite_url: 'https://t.me/velopractice_bot?start=school__tok1',
  })
  push.mockReset()
  replace.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  toastInfo.mockReset()
  mockHappyLoad('student')
})

afterEach(() => {
  vi.unstubAllGlobals()
  app?.unmount()
  host?.remove()
  app = null
  host = null
  // happy-dom leaves the dialogs' <Teleport to="body"> DOM behind after
  // app.unmount() -- clear it, or a later test's button lookup clicks a dead
  // node from an already-unmounted app.
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

// -- The relation matrix ------------------------------------------------------

describe('SchoolPageView -- relation matrix', () => {
  it('the header reads ONLY the school name (owner 2026-10-05, was «Школа «{name}»»)', async () => {
    mockHappyLoad('student')
    mount()
    await flush()

    expect(text()).toContain('Тихая школа')
    // The School designation prefix is gone from the header; the name
    // appears bare. No other surface on this page emits the "School" prefix.
    expect(text()).not.toContain('Школа «')
  })

  it('STUDENT: header offers «Покинуть школу», no management rows, no student roster', async () => {
    mockHappyLoad('student')
    mount()
    await flush()

    expect(buttonWith('Покинуть школу')).toBeTruthy()
    expect(rowWith('Редактировать школу')).toBeUndefined()
    // §1.11 (owner 2026-09-22): the merged members row
    // (i18n:user.screens.schoolMembers.title) is curator-only.
    expect(rowWith('Участники')).toBeUndefined()
    expect(rowWith('Аналитика')).toBeUndefined()
    // §1.6 (owner 2026-09-22): the invite field is curator-only too.
    expect(text()).not.toContain('Ссылка-приглашение')
    expect(text()).not.toContain('Ученики')
    // The feed is for everyone.
    expect(text()).toContain('Практика p1')
  })

  it('MASTER: same student view of the page, plus the leave action', async () => {
    mockHappyLoad('master')
    mount()
    await flush()

    expect(buttonWith('Покинуть школу')).toBeTruthy()
    expect(rowWith('Удалить школу')).toBeUndefined()
    expect(rowWith('Создать практику')).toBeUndefined()
    // §1.11 / BE-76: in the USER zone the participants row stays the
    // curator's (FE-93 removes these screens); a school master gets it in
    // the master zone only -- see the BE-76 test below.
    expect(rowWith('Участники')).toBeUndefined()
    expect(text()).not.toContain('Ученики')
  })

  it('CURATOR in the USER zone: the school page reads like an ordinary member (FE-93)', async () => {
    mockHappyLoad('curator')
    mount()
    await flush()

    expect(buttonWith('Покинуть школу')).toBeFalsy()
    // FE-93: relation survives the switch to user mode, but every call
    // behind the management blocks (invite, edit, create CTA) goes to the
    // masters surface, which answers 403 there -- so none of them mounts.
    // The shared rows and the feed stay.
    expect(rowWith('Редактировать школу')).toBeUndefined()
    expect(rowWith('Предстоящие практики')).toBeTruthy()
    expect(rowWith('Участники')).toBeUndefined()
    expect(rowWith('Аналитика')).toBeUndefined()
    expect(buttonWith('Создать практику')).toBeUndefined()
    expect(text()).not.toContain('Ссылка-приглашение')
    // The silence is the point: no masters-surface call fired on mount, so
    // no 403 toast can appear (the bug this closing was cut for).
    expect(cgApi.createSchoolInvite).not.toHaveBeenCalled()
    expect(text()).toContain('Практика p1')
  })

  it('CURATOR in the MASTER zone: management rows open the master-zone screens', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    const roster = rowWith('Участники')
    expect(roster).toBeTruthy()
    ;(roster as HTMLElement).click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-members',
      params: { id: 'g1' },
    })

    const analytics = rowWith('Аналитика')
    expect(analytics).toBeTruthy()
    ;(analytics as HTMLElement).click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-analytics',
      params: { id: 'g1' },
    })
  })

  // FE-411: happy-dom is a browser with a large window. The calendar and the
  // practice screen are in the user zone, which a computer does not have.
  it('MASTER zone at a computer: no way to the calendar or to a practice', async () => {
    vi.stubGlobal('__MASTER_WEB__', true)
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    expect(rowWith('Предстоящие практики')).toBeFalsy()
    const card = Array.from(document.querySelectorAll<HTMLElement>('.cgp__still')).find((el) =>
      el.textContent?.includes('Практика p1'),
    )
    expect(card).toBeTruthy()
    card?.click()
    await flush()
    expect(push).not.toHaveBeenCalled()
  })

  // FE-425: an admin's school link at a computer opens this user page alone.
  it('opened alone: no way to the calendar, the practices still open', async () => {
    routeState.meta.alone = true
    mockHappyLoad('student')
    mount()
    await flush()

    expect(rowWith('Предстоящие практики')).toBeFalsy()
    const card = Array.from(document.querySelectorAll<HTMLElement>('.practice-list-card')).find(
      (el) => el.textContent?.includes('Практика p1'),
    )
    card?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
  })

  it('«Предстоящие практики» opens the school-scoped calendar (owner 2026-10-01)', async () => {
    // Was a scroll to the feed below; the owner moved the entry point onto
    // the calendar view, which carries the school's full upcoming list.
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Предстоящие практики')?.click()
    await flush()

    expect(push).toHaveBeenCalledWith({
      name: 'user-calendar-school',
      params: { schoolId: 'g1' },
    })
  })

  it('a frozen/absent school is the honest 404', async () => {
    vi.mocked(cgApi.getSchoolPage).mockRejectedValue(
      new ApiResponseError(404, 'not_found', 'not_found'),
    )
    mount()
    await flush()

    expect(text()).toContain('Школа не найдена')
  })

  it('transient failure: retry reloads', async () => {
    vi.mocked(cgApi.getSchoolPage).mockRejectedValueOnce(new Error('blip'))
    mount()
    await flush()

    expect(text()).toContain('Не удалось загрузить школу')
    buttonWith('Повторить')?.click()
    await flush()
    expect(text()).toContain('Тихая школа')
  })

  it('BE-76: a MASTER in the master zone sees «Участники» and opens the master-zone roster', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('master')
    mount()
    await flush()

    const row = rowWith('Участники')
    expect(row).toBeTruthy()
    ;(row as HTMLElement).click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-members',
      params: { id: 'g1' },
    })
  })

  it('BE-76: a STUDENT in the master zone still has no «Участники»', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('student')
    mount()
    await flush()

    expect(rowWith('Участники')).toBeUndefined()
  })

  it('zone picks only the back target: master route backs into the master list', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('master')
    mount()
    await flush()

    buttonWith('Покинуть школу')?.click()
    await flush()
    buttonExact('Покинуть')?.click()
    await flush()
    expect(cgApi.leaveSchool).toHaveBeenCalledWith('g1')
    expect(replace).toHaveBeenCalledWith({ name: 'master-schools' })
  })
})

// -- Leave (student / master) -------------------------------------------------

describe('SchoolPageView -- leave', () => {
  it('leave-preview N>0 renders the advisory inside the confirm dialog', async () => {
    vi.mocked(cgApi.getSchoolLeavePreview).mockResolvedValue({
      upcoming_practices_targeting_school: 2,
    })
    mount()
    await flush()

    buttonWith('Покинуть школу')?.click()
    await flush()

    expect(cgApi.getSchoolLeavePreview).toHaveBeenCalledWith('g1')
    expect(text()).toContain('2 предстоящие практики для этой школы станут скрыты')
  })

  it('preview 404 while the page loads: the advisory stays silent and the leave still works', async () => {
    vi.mocked(cgApi.getSchoolLeavePreview).mockRejectedValue(
      new ApiResponseError(404, 'not_found', 'not_found'),
    )
    mount()
    await flush()

    buttonWith('Покинуть школу')?.click()
    await flush()

    expect(text()).not.toContain('станут скрыты')
    buttonExact('Покинуть')?.click()
    await flush()

    expect(cgApi.leaveSchool).toHaveBeenCalledWith('g1')
    expect(replace).toHaveBeenCalledWith({ name: 'user-my-schools' })
  })

  it('a failed leave toasts the failure and keeps the page; the dialog stays, so a second tap leaves (FE-259)', async () => {
    vi.mocked(cgApi.leaveSchool)
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce(undefined)
    mount()
    await flush()

    buttonWith('Покинуть школу')?.click()
    await flush()
    buttonExact('Покинуть')?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось покинуть школу')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(text()).toContain('Тихая школа')
    expect(text()).not.toContain('Школа не найдена')
    expect(openOverlay('.v-modal__overlay')).not.toBeNull()

    buttonExact('Покинуть')?.click()
    await flush()

    expect(cgApi.leaveSchool).toHaveBeenCalledTimes(2)
    expect(toastSuccess).toHaveBeenCalledWith('Вы покинули школу')
    expect(replace).toHaveBeenCalledWith({ name: 'user-my-schools' })
  })

  it('FROZEN school (review P2 / I-5): the page itself 404s -- the not-found screen still offers the exit', async () => {
    vi.mocked(cgApi.getSchoolPage).mockRejectedValue(
      new ApiResponseError(404, 'not_found', 'not_found'),
    )
    vi.mocked(cgApi.getSchoolLeavePreview).mockRejectedValue(
      new ApiResponseError(404, 'not_found', 'not_found'),
    )
    vi.mocked(cgApi.leaveSchool).mockResolvedValue(undefined)
    mount()
    await flush()

    expect(text()).toContain('Школа не найдена')
    buttonWith('Я состою в этой школе — покинуть её')?.click()
    await flush()

    expect(text()).toContain('даже если школа сейчас не активна')
    expect(text()).not.toContain('станут скрыты')
    buttonExact('Покинуть')?.click()
    await flush()

    expect(cgApi.leaveSchool).toHaveBeenCalledWith('g1')
    expect(replace).toHaveBeenCalledWith({ name: 'user-my-schools' })
  })

  it('after leaving, a reopen of the school does not paint the old member relation from the cache', async () => {
    vi.mocked(cgApi.leaveSchool).mockResolvedValue(undefined)
    const pinia = createPinia()
    mount(pinia)
    await flush()

    buttonWith('Покинуть школу')?.click()
    await flush()
    buttonExact('Покинуть')?.click()
    await flush()
    expect(cgApi.leaveSchool).toHaveBeenCalledWith('g1')

    // The router leaves the screen; the same app session reopens the school
    // while the server's answer is still on its way.
    app?.unmount()
    host?.remove()
    document.body.innerHTML = ''
    vi.mocked(cgApi.getSchoolPage).mockReturnValue(new Promise(() => {}))
    vi.mocked(cgApi.getSchoolPractices).mockReturnValue(new Promise(() => {}))
    mount(pinia)
    await flush()

    expect(buttonWith('Покинуть школу')).toBeUndefined()
    expect(text()).not.toContain('Тихая школа')
  })
})

// -- Window focus (FE-157 s4 review #4) ----------------------------------------

describe('SchoolPageView -- return to the app', () => {
  it('revalidates the page payload only: one GET per return, not two', async () => {
    mount()
    await flush()
    vi.mocked(cgApi.getSchoolPage).mockClear()
    vi.mocked(cgApi.getSchoolPractices).mockClear()

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(cgApi.getSchoolPage).toHaveBeenCalledTimes(1)
    expect(cgApi.getSchoolPractices).not.toHaveBeenCalled()
  })
})

// -- Edit school (curator, master zone -- FE-93) -------------------------------

describe('SchoolPageView -- edit', () => {
  it('the «Редактировать школу» row prefills the sheet; save PATCHes a trimmed name', async () => {
    // FE-93: the edit row mounts in the master zone only -- editing from
    // there PATCHes the masters surface.
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Редактировать школу')?.click()
    await flush()

    const fields = Array.from(
      document.body.querySelectorAll('input, textarea'),
    ) as HTMLInputElement[]
    expect(fields[0]?.value).toBe('Тихая школа')

    typeInto(fields[0], '  Новое имя  ')
    await flush()

    vi.mocked(cgApi.updateSchool).mockResolvedValue({
      ...pageFixture('curator'),
      name: 'Новое имя',
    })
    buttonWith('Сохранить')?.click()
    await flush()

    expect(cgApi.updateSchool).toHaveBeenCalledWith('g1', 'Новое имя', 'Практики тишины', undefined)
    expect(text()).toContain('Новое имя')
  })

  it('BE-20: avatar link is PATCHed when typed, and «сохранено как …» surfaces the normalization', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Редактировать школу')?.click()
    await flush()

    const fields = Array.from(
      document.body.querySelectorAll('input, textarea'),
    ) as HTMLInputElement[]
    typeInto(fields[2], 'https://CDN.Example.COM/school.png')
    await flush()

    vi.mocked(cgApi.updateSchool).mockResolvedValue(
      pageFixture('curator', null, 'https://cdn.example.com/school.png'),
    )
    buttonWith('Сохранить')?.click()
    await flush()

    expect(cgApi.updateSchool).toHaveBeenCalledWith(
      'g1',
      'Тихая школа',
      'Практики тишины',
      'https://CDN.Example.COM/school.png',
    )
    expect(toastInfo).toHaveBeenCalledWith(
      'Ссылка на аватар сохранена как https://cdn.example.com/school.png',
    )
    // The hero renders the school's own logo (not the curator's).
    const img = document.body.querySelector('.school-hero__logo img')
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/school.png')
  })

  it('BE-20: clearing the link on a school that HAS an avatar PATCHes null (remove)', async () => {
    routeState.name = 'master-school'
    vi.mocked(cgApi.getSchoolPage).mockResolvedValue(
      pageFixture('curator', null, 'https://cdn.example.com/old.png'),
    )
    mount()
    await flush()

    expect(document.body.querySelector('.school-hero__logo img')?.getAttribute('src')).toBe(
      'https://cdn.example.com/old.png',
    )

    rowWith('Редактировать школу')?.click()
    await flush()

    const fields = Array.from(
      document.body.querySelectorAll('input, textarea'),
    ) as HTMLInputElement[]
    expect(fields[2]?.value).toBe('https://cdn.example.com/old.png')
    typeInto(fields[2], '')
    await flush()

    vi.mocked(cgApi.updateSchool).mockResolvedValue(pageFixture('curator'))
    buttonWith('Сохранить')?.click()
    await flush()

    expect(cgApi.updateSchool).toHaveBeenCalledWith('g1', 'Тихая школа', 'Практики тишины', null)
    expect(toastInfo).not.toHaveBeenCalled()
    // The logo falls back to the generated mandala: an <img> fed by a
    // data-URL SVG derived from the hash -- never the dead avatar URL.
    // The badge's own root IS the img (the class rides the child root), so
    // the lookup goes through the frame, not the logo class.
    const fallbackSrc = document.body
      .querySelector('.school-hero__logo-frame img')
      ?.getAttribute('src')
    expect(fallbackSrc ?? '').not.toContain('cdn.example.com')
    expect(fallbackSrc ?? '').toContain('data:image/svg')
  })

  it('a failed save toasts the failure, keeps the old name and the typed sheet; a second save lands (FE-259)', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    vi.mocked(cgApi.updateSchool)
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce({ ...pageFixture('curator'), name: 'Новое имя' })
    mount()
    await flush()

    rowWith('Редактировать школу')?.click()
    await flush()
    const nameField = document.body.querySelector('input') as HTMLInputElement
    nameField.value = 'Новое имя'
    nameField.dispatchEvent(new Event('input'))
    await flush()
    buttonWith('Сохранить')?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось обновить школу')
    expect(toastSuccess).not.toHaveBeenCalled()
    // The page still carries the saved name; the sheet is open with what was typed.
    expect(document.body.querySelector('.school-hero__name')?.textContent).toContain('Тихая школа')
    expect(openOverlay('.v-sheet__overlay')).not.toBeNull()
    expect((document.body.querySelector('input') as HTMLInputElement).value).toBe('Новое имя')

    buttonWith('Сохранить')?.click()
    await flush()

    expect(cgApi.updateSchool).toHaveBeenCalledTimes(2)
    expect(toastSuccess).toHaveBeenCalledWith('Школа обновлена')
    expect(document.body.querySelector('.school-hero__name')?.textContent).toContain('Новое имя')
  })
})

// -- Leaving the edit sheet with edits (FE-233) --------------------------------

describe('SchoolPageView -- leaving the edit sheet (FE-233)', () => {
  async function openEditSheet(): Promise<void> {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()
    rowWith('Редактировать школу')?.click()
    await flush()
  }
  function fieldAt(index: number): HTMLInputElement | HTMLTextAreaElement | undefined {
    return Array.from(
      document.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    )[index]
  }
  function pressEscape(): void {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  }
  function asking(): boolean {
    return text().includes('Сбросить изменения?')
  }

  it('untouched, the sheet closes at once', async () => {
    await openEditSheet()

    pressEscape()
    await flush()

    expect(openOverlay('.v-sheet__overlay')).toBeNull()
    expect(asking()).toBe(false)
  })

  it.each([
    { edit: 'the name', index: 0, value: 'Новое имя' },
    { edit: 'the description', index: 1, value: 'Другое описание' },
    { edit: 'the avatar link', index: 2, value: 'https://example.com/a.png' },
  ])(
    'an edited $edit: Escape asks and the sheet stays; discarding closes it, nothing is saved',
    async ({ index, value }) => {
      await openEditSheet()
      typeInto(fieldAt(index), value)
      await flush()

      pressEscape()
      await flush()
      expect(asking()).toBe(true)
      expect(openOverlay('.v-sheet__overlay')).not.toBeNull()

      buttonWith('Сбросить')?.click()
      await flush()
      expect(openOverlay('.v-sheet__overlay')).toBeNull()
      expect(cgApi.updateSchool).not.toHaveBeenCalled()
    },
  )

  it('a save in flight closes the sheet as it always did, without asking', async () => {
    vi.mocked(cgApi.updateSchool).mockReturnValue(new Promise(() => {}))
    await openEditSheet()
    typeInto(fieldAt(0), 'Новое имя')
    await flush()
    buttonWith('Сохранить')?.click()
    await flush()

    pressEscape()
    await flush()

    expect(asking()).toBe(false)
    expect(openOverlay('.v-sheet__overlay')).toBeNull()
  })
})

// -- Transfer banner (FE-21, server-driven) ------------------------------------

describe('SchoolPageView -- transfer banner', () => {
  it('addressee accepts: the accept response REPLACES the page -- curator mode without a reload', async () => {
    // The accept itself works in any zone (member surface); the assertion
    // that the management rows appear afterwards is a master-zone claim
    // (FE-93), so the test runs there.
    routeState.name = 'master-school'
    mockHappyLoad('master', transferFixture)
    vi.mocked(cgApi.acceptSchoolTransfer).mockResolvedValue(pageFixture('curator'))
    mount()
    await flush()

    expect(text()).toContain('Вам предлагают стать куратором')
    buttonWith('Принять')?.click()
    await flush()

    expect(cgApi.acceptSchoolTransfer).toHaveBeenCalledWith('g1')
    // Flipped into curator mode in place: the management rows appeared, the
    // banner went.
    expect(rowWith('Редактировать школу')).toBeTruthy()
    expect(text()).not.toContain('Вам предлагают стать куратором')
  })

  it('addressee declines: the banner clears, view stays a member view', async () => {
    mockHappyLoad('master', transferFixture)
    vi.mocked(cgApi.declineSchoolTransfer).mockResolvedValue(undefined)
    mount()
    await flush()

    buttonWith('Отклонить')?.click()
    await flush()

    expect(cgApi.declineSchoolTransfer).toHaveBeenCalledWith('g1')
    expect(text()).not.toContain('Вам предлагают стать куратором')
    expect(buttonWith('Покинуть школу')).toBeTruthy()
  })

  it('FE-93: the curator who SENT the offer sees no banner in the user zone', async () => {
    mockHappyLoad('curator', transferFixture)
    mount()
    await flush()

    // Sending/cancelling an offer rides the masters surface -- the banner
    // waits for the master zone like the rest of the management blocks.
    expect(text()).not.toContain('Предложение передать школу отправлено')
  })

  it('curator cancels: the banner clears without a reload', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator', transferFixture)
    vi.mocked(cgApi.cancelSchoolTransfer).mockResolvedValue(undefined)
    mount()
    await flush()

    expect(text()).toContain('Предложение передать школу отправлено')
    buttonWith('Отменить')?.click()
    await flush()

    expect(cgApi.cancelSchoolTransfer).toHaveBeenCalledWith('g1')
    expect(text()).not.toContain('Предложение передать школу отправлено')
  })

  it('a member with no offer sees no banner at all (transfer is two-people-only)', async () => {
    mockHappyLoad('student')
    mount()
    await flush()

    expect(text()).not.toContain('Вам предлагают стать куратором')
    expect(text()).not.toContain('Предложение передать школу отправлено')
  })
})

// -- §1.6 hero + rows + feed (tz-curator.md, revision 13/14 text contract) ---

describe('SchoolPageView -- §1.6 page body', () => {
  it('the hero counters read the page payload -- students first, then masters', async () => {
    mockHappyLoad('student')
    mount()
    await flush()

    const counts = text()
    expect(counts).toContain('5 учеников')
    expect(counts).toContain('2 мастера')
    // The mockup's order: students pair before the masters pair.
    expect(counts.indexOf('5 учеников')).toBeLessThan(counts.indexOf('2 мастера'))
  })

  it('the curator page carries the edit row, the nav rows and the create CTA (master zone, FE-93)', async () => {
    phoneWindow()
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    // VMenuRow renders a div, so these are text-level assertions.
    expect(text()).toContain('Редактировать школу')
    // In the MASTER zone the curator gets the full §1.6 set: the roster and
    // analytics rows mount here (FE-93 removed them from the user zone
    // only, where this same relation renders the member's page).
    expect(text()).toContain('Участники')
    expect(text()).not.toContain('Список мастеров')
    expect(text()).not.toContain('Список учеников')
    expect(text()).toContain('Предстоящие практики')
    expect(text()).toContain('Аналитика')

    buttonWith('Создать практику')?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-practice-new',
      query: { schoolId: 'g1' },
    })
  })

  it('a non-curator gets no edit row, no participants row and no create CTA', async () => {
    mockHappyLoad('master')
    mount()
    await flush()

    expect(text()).not.toContain('Редактировать школу')
    // §1.11 (owner 2026-09-22): the merged members row
    // (i18n:user.screens.schoolMembers.title) is the curator's
    // privilege -- the rosters are the curator handle on the server, which
    // already answered non-curators with the masked 404.
    expect(text()).not.toContain('Участники')
    expect(text()).not.toContain('Список мастеров')
    expect(text()).not.toContain('Список учеников')
    expect(rowWith('Аналитика')).toBeUndefined()
    expect(buttonWith('Создать практику')).toBeUndefined()
    // The rows every member shares still render.
    expect(text()).toContain('Предстоящие практики')
  })

  it('§1.11: the participants row opens the merged roster screen (master zone, FE-93)', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Участники')?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-members',
      params: { id: 'g1' },
    })
  })

  it('§1.11: the zone picks the participants route family (master zone)', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Участники')?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-members',
      params: { id: 'g1' },
    })
  })

  it('§6 MVP: the analytics row opens the school analytics screen (master zone, FE-93)', async () => {
    routeState.name = 'master-school'
    mockHappyLoad('curator')
    mount()
    await flush()

    rowWith('Аналитика')?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-analytics',
      params: { id: 'g1' },
    })
  })

  it("the feed shows at most five practices and is the page's last section", async () => {
    const seven = Array.from({ length: 7 }, (_, i) => practiceFixture(`p${i + 1}`))
    mockHappyLoad('curator')
    vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
      items: seven,
      total: 7,
      limit: 20,
      offset: 0,
    })
    mount()
    await flush()

    expect(text()).toContain('Практика p5')
    expect(text()).not.toContain('Практика p6')
    expect(text()).not.toContain('Практика p7')
    // Nothing follows the feed: the journal and the rosters are gone.
    expect(text()).not.toContain('Журнал школы')
    expect(text()).not.toContain('Мастеров пока нет')
    expect(text()).not.toContain('Учеников пока нет')
  })
})

describe('SchoolPageView -- practices feed request', () => {
  it('asks for the practices once, one page of 100 (no page walking)', async () => {
    mockHappyLoad('student')
    vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
      items: Array.from({ length: 5 }, (_, i) => practiceFixture(`p${i + 1}`)),
      total: 60,
      limit: 5,
      offset: 0,
    })
    mount()
    await flush()

    expect(cgApi.getSchoolPractices).toHaveBeenCalledTimes(1)
    expect(cgApi.getSchoolPractices).toHaveBeenCalledWith('g1', 100, 0)
    expect(text()).toContain('Практика p5')
  })

  it.each([
    ['user-school', false],
    ['master-school', true],
  ])('a one-person session taken by another: %s shows it -- %s (FE-453)', async (name, shown) => {
    routeState.name = name
    mockHappyLoad('student')
    vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
      items: [
        { ...practiceFixture('taken'), max_participants: 1, current_participants: 1 },
        practiceFixture('free'),
      ],
      total: 2,
      limit: 100,
      offset: 0,
    })
    mount()
    await flush()

    expect(text()).toContain('Практика free')
    expect(text().includes('Практика taken')).toBe(shown)
  })

  it('renders the header without waiting for the practices', async () => {
    mockHappyLoad('student')
    vi.mocked(cgApi.getSchoolPractices).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()

    expect(text()).toContain(pageFixture('student').name)
  })

  it('asks for the practices without waiting for the page payload', async () => {
    mockHappyLoad('student')
    vi.mocked(cgApi.getSchoolPage).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()

    expect(cgApi.getSchoolPractices).toHaveBeenCalledWith('g1', 100, 0)
  })

  it('a failed practices request keeps the header and marks only the feed as failed', async () => {
    mockHappyLoad('student')
    vi.mocked(cgApi.getSchoolPractices).mockRejectedValue(new Error('boom'))
    mount()
    await flush()

    expect(text()).toContain(pageFixture('student').name)
    expect(text()).toContain('Ошибка загрузки')
    expect(text()).not.toContain('Ближайших практик нет')
    expect(text()).not.toContain('Упс, что-то пошло не так')
  })

  it('claims "no upcoming practices" only after the feed answered empty, never while loading', async () => {
    mockHappyLoad('student')
    let answer!: (res: { items: never[]; total: number; limit: number; offset: number }) => void
    vi.mocked(cgApi.getSchoolPractices).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    mount()
    await flush()
    expect(text()).not.toContain('Ближайших практик нет')

    answer({ items: [], total: 0, limit: 5, offset: 0 })
    await flush()
    expect(text()).toContain('Ближайших практик нет')
  })
})

// =============================================================================
// FE-78.4: route reuse under the same record -- a slow answer for the
// PREVIOUS school must never repaint the current one (it lands in that
// school's own cache entry since FE-157 4F; was the loadEpoch guard).
// =============================================================================
describe('FE-78.4 -- a superseded load is a no-op', () => {
  it('a slow answer for the previous school never repaints the current one', async () => {
    // Navigation #1 resolves slowly; navigation #2 (same instance, id flipped)
    // resolves fast and wins.
    let resolveSlow: (page: SchoolPageResponse) => void = () => {}
    vi.mocked(cgApi.getSchoolPage)
      .mockImplementationOnce(
        () =>
          new Promise<SchoolPageResponse>((resolve) => {
            resolveSlow = resolve
          }),
      )
      .mockImplementationOnce(async () => ({
        ...pageFixture('curator'),
        name: 'Вторая школа',
      }))

    mount()
    await flush()
    // Load #1 is still in flight (its page promise hangs).
    routeState.params.id = 'g2'
    await flush()
    expect(text()).toContain('Вторая школа')

    // The stale answer lands AFTER the newer one -- it must be dropped.
    resolveSlow({ ...pageFixture('curator'), name: 'Тихая школа' })
    await flush()

    expect(text()).toContain('Вторая школа')
    expect(text()).not.toContain('Тихая школа')
    expect(text()).not.toContain('Упс, что-то пошло не так')
  })
})

// -- What the edit fields take (FE-550) ----------------------------------------

describe('SchoolPageView -- what the edit fields take (FE-550)', () => {
  // The words are the brand packages'; stand-ins that show which one is said.
  beforeAll(() =>
    i18n.global.mergeLocaleMessage('ru', {
      common: { fieldTooLong: '{have}/{max}' },
      user: { screens: { schoolPage: { edit: { avatarLinkInvalid: 'not a link' } } } },
    }),
  )

  async function openSheet(avatar: string | null = null): Promise<void> {
    routeState.name = 'master-school'
    vi.mocked(cgApi.getSchoolPage).mockResolvedValue(pageFixture('curator', null, avatar))
    vi.mocked(cgApi.updateSchool).mockResolvedValue(pageFixture('curator', null, avatar))
    mount()
    await flush()
    rowWith('Редактировать школу')?.click()
    await flush()
  }

  /** The sheet's fields: name, description, avatar link. */
  const field = (index: 0 | 1 | 2): HTMLInputElement => {
    const el = document.body.querySelectorAll<HTMLInputElement>('input, textarea')[index]
    if (!el) throw new Error(`no field ${index} in the sheet`)
    return el
  }
  const shownError = (): string =>
    document.body.querySelector('.v-field-error--open')?.textContent?.trim() ?? ''

  async function save(): Promise<void> {
    buttonWith('Сохранить')?.click()
    await flush()
  }

  it('holds the name to 100 and the description to 500, and spares the link the keyboard help', async () => {
    await openSheet()

    expect(field(0).maxLength).toBe(100)
    expect(field(1).maxLength).toBe(500)
    // No native maxlength on the link: a cut link is a broken one.
    expect(field(2).hasAttribute('maxlength')).toBe(false)
    expect(field(2).getAttribute('autocomplete')).toBe('off')
    expect(field(2).getAttribute('autocapitalize')).toBe('none')
    expect(field(2).getAttribute('autocorrect')).toBe('off')
    expect(field(2).getAttribute('spellcheck')).toBe('false')
  })

  it.each(['school.png', 'http://example.com/school.png'])(
    'does not send the avatar link %j, and says why only on save',
    async (link) => {
      await openSheet()

      typeInto(field(2), link)
      await flush()
      expect(shownError()).toBe('')

      await save()
      expect(shownError()).toBe('not a link')
      expect(cgApi.updateSchool).not.toHaveBeenCalled()

      typeInto(field(2), 'https://example.com/school.png')
      await flush()
      expect(shownError()).toBe('')
    },
  )

  // The server limits both the link it gets and the link it keeps, normalised.
  it.each([
    // 120 characters typed, 20 + 100 * 6 once percent-encoded.
    { side: 'kept', link: `https://example.com/${'я'.repeat(100)}`, have: 620 },
    // 525 characters typed, 25 once the dot segments are gone.
    { side: 'typed', link: `https://example.com/${'./'.repeat(250)}a.png`, have: 525 },
  ])('says how far over 500 characters a link is, as $side', async ({ link, have }) => {
    await openSheet()

    typeInto(field(2), link)
    await save()

    expect(shownError()).toBe(`${have}/500`)
    expect(cgApi.updateSchool).not.toHaveBeenCalled()
  })

  it('does not judge the link the school already has: the name is saved with it as it is', async () => {
    await openSheet('http://example.com/old.png')

    typeInto(field(0), 'Новое имя')
    await save()

    expect(cgApi.updateSchool).toHaveBeenCalledWith(
      'g1',
      'Новое имя',
      'Практики тишины',
      'http://example.com/old.png',
    )
  })

  it('opens without the error of the last attempt', async () => {
    await openSheet()
    typeInto(field(2), 'school.png')
    await save()
    expect(shownError()).toBe('not a link')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    buttonWith('Сбросить')?.click()
    await flush()
    rowWith('Редактировать школу')?.click()
    await flush()

    expect(shownError()).toBe('')
  })
})
