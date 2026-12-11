// =============================================================================
// VELO Frontend -- SchoolMembersView Screen Tests (tz-curator.md §1.11)
// =============================================================================
//
// ONE participants screen with the masters/students switcher
// (i18n:user.screens.schoolMembers.tabs.masters /
// i18n:user.screens.schoolMembers.tabs.students; owner
// 2026-09-22): the tab rides ?kind= (default master, unknown values fall
// back), switching resets the search, replaces the query and reloads with
// the new kind (no unfiltered load ever leaves this screen -- §1.11.3), the
// two empties are different, a 404 is the SCHOOL being unavailable (P-08)
// and hides the switcher, every row navigates: masters to the existing
// public profile, students to the school-context profile. A later-page
// failure keeps the list (toast only).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { schoolPageQuery } from '@/composables/queries/schools'
import { coladaOptions } from '@/composables/queries/setup'
import SchoolMembersView from '@/views/user/SchoolMembersView.vue'
import * as cgApi from '@/api/schools'
import * as chatsApi from '@/api/chats'
import { ApiResponseError } from '@/api/client'
import type {
  SchoolMemberItem,
  SchoolPageResponse,
  PaginatedSchoolMembersResponse,
} from '@/api/types'

vi.mock('@/api/schools')
vi.mock('@/api/chats')

const push = vi.fn()
const replace = vi.fn()
// Reactive, behind getters: a test can move the route under a mounted screen
// (router reuse to another school, a history step between ?kind= tabs).
const routeState = reactive({
  name: 'master-school-members',
  id: 'g1',
  query: {} as Record<string, string>,
})
vi.mock('vue-router', () => ({
  useRoute: () => ({
    get params() {
      return { id: routeState.id }
    },
    get name() {
      return routeState.name
    },
    get query() {
      return routeState.query
    },
  }),
  useRouter: () => ({ push, replace }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: toastInfo }),
}))

// One Pinia + Colada per test (beforeEach): a test can seed the cache first,
// as an earlier screen of the session does.
let pinia: Pinia
let app: App | null = null
let host: HTMLElement | null = null

function mountWith(query: Record<string, string> = {}): HTMLElement {
  routeState.query = query
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(SchoolMembersView).use(createTestI18n()).use(pinia)
  app.mount(host)
  return host
}

/** The §1.11 switcher buttons, found by label (the masters / students tab
 *  labels, i18n:user.screens.schoolMembers.tabs.masters /
 *  i18n:user.screens.schoolMembers.tabs.students). */
function rosterTab(label: string): HTMLButtonElement | null {
  return (
    (Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-segment-track__btn') ?? []).find(
      (b) => b.textContent?.trim() === label,
    ) as HTMLButtonElement | undefined) ?? null
  )
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function page(
  items: SchoolMemberItem[],
  total = items.length,
  offset = 0,
): PaginatedSchoolMembersResponse {
  return { items, total, limit: 20, offset }
}

function member(id: string, overrides: Partial<SchoolMemberItem> = {}): SchoolMemberItem {
  return {
    user_id: id,
    name: `Участник ${id}`,
    avatar_url: null,
    kind: 'student',
    joined_at: '2026-09-01T00:00:00Z',
    is_visible: true,
    ...overrides,
  }
}

function viewerIs(relation: 'curator' | 'master' | 'student'): void {
  vi.mocked(cgApi.getSchoolPage)
    .mockReset()
    .mockResolvedValue({ viewer: { relation } } as unknown as SchoolPageResponse)
}

function membersOf(kind: 'master' | 'student', ids: string[]): SchoolMemberItem[] {
  return ids.map((id) => member(id, { kind }))
}

/** Type a value into a field the test must find on screen. */
function typeInto(
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
): void {
  if (!el) throw new Error('the field is not on screen')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

function inputEl(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('.school-members__search input') ?? null
}

function showMore(): HTMLElement | null {
  return (
    (Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Показать ещё'),
    ) as HTMLElement | undefined) ?? null
  )
}

function retryButton(): HTMLButtonElement | null {
  return (
    Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
      b.textContent?.includes('Повторить'),
    ) ?? null
  )
}

beforeEach(() => {
  pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  setActivePinia(pinia)
  routeState.name = 'master-school-members'
  routeState.id = 'g1'
  routeState.query = {}
  vi.mocked(cgApi.getSchoolMembers).mockReset().mockResolvedValue(page([]))
  vi.mocked(cgApi.getSchoolRoster).mockReset().mockResolvedValue(page([]))
  vi.mocked(cgApi.getSchoolBlocks).mockReset()
  vi.mocked(cgApi.unblockSchoolMember).mockReset()
  // BE-76: the screen asks the server who is looking before the first page.
  // Every test above the BE-76 block is the CURATOR's screen, as before.
  viewerIs('curator')
  push.mockReset()
  replace.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  // A test that fails on fake timers must not leave them to the next one.
  vi.useRealTimers()
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

/** A phone's window: no media query matches (happy-dom's own is a computer, FE-411). */
function phoneWindow(): void {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

describe('SchoolMembersView', () => {
  it('defaults to the Мастера tab and loads kind=master without ?kind', async () => {
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['m1', 'm2'])))
    mountWith()
    await flush()

    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledWith('g1', {
      kind: 'master',
      search: undefined,
      limit: 20,
      offset: 0,
    })
    expect(rosterTab('Мастера')?.getAttribute('aria-selected')).toBe('true')
    expect(rosterTab('Ученики')?.getAttribute('aria-selected')).toBe('false')
    expect(text()).toContain('Участник m1')
    expect(text()).toContain('Участник m2')
  })

  it('?kind=student opens the Ученики roster; an unknown value falls back to Мастера', async () => {
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('student', ['s1'])))
    mountWith({ kind: 'student' })
    await flush()

    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ kind: 'student' }),
    )
    expect(rosterTab('Ученики')?.getAttribute('aria-selected')).toBe('true')
    expect(text()).toContain('Участник s1')

    app?.unmount()
    host?.remove()
    vi.mocked(cgApi.getSchoolMembers).mockClear()
    mountWith({ kind: 'banana' })
    await flush()
    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ kind: 'master' }),
    )
  })

  it('switching tabs resets the search, replaces the query and reloads with the new kind', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('student', ['s1'])))
      mountWith({ kind: 'student' })
      await vi.advanceTimersByTimeAsync(0) // initial load

      const input = inputEl()
      typeInto(input, 'анна')
      await vi.advanceTimersByTimeAsync(300)
      expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenLastCalledWith(
        'g1',
        expect.objectContaining({ kind: 'student', search: 'анна' }),
      )

      vi.mocked(cgApi.getSchoolMembers).mockClear()
      rosterTab('Мастера')?.click()
      await vi.advanceTimersByTimeAsync(0)

      // One fresh load per switch -- the programmatic search reset must not
      // race the switch's own refresh through the debounced watcher.
      expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledWith('g1', {
        kind: 'master',
        search: undefined,
        limit: 20,
        offset: 0,
      })
      // The tab is server truth in the URL -- replace, not history push.
      expect(replace).toHaveBeenCalledWith({
        name: 'master-school-members',
        params: { id: 'g1' },
        query: { kind: 'master' },
      })
      expect(rosterTab('Мастера')?.getAttribute('aria-selected')).toBe('true')
    } finally {
      vi.useRealTimers()
    }
  })

  it('switching to the active tab is a no-op', async () => {
    mountWith()
    await flush()

    rosterTab('Мастера')?.click()
    await flush()

    expect(replace).not.toHaveBeenCalled()
    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledTimes(1)
  })

  it('no members vs no search hits: two different empties (§1.11.3)', async () => {
    mountWith()
    await flush()
    expect(text()).toContain('В школе пока нет мастеров')

    // A search that returns nothing is a DIFFERENT sentence. It follows the
    // typed text at once (the trimmed search, not the answer); the 300ms
    // debounce is run out on the fake clock only so the empty answer of the
    // re-query is in before the check and cannot flip the sentence back.
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page([]))
    vi.useFakeTimers()
    const input = inputEl()
    typeInto(input, 'гриб')
    await vi.advanceTimersByTimeAsync(300)
    vi.useRealTimers()
    await flush()
    expect(text()).toContain('Никого не найдено')
    expect(text()).not.toContain('В школе пока нет мастеров')
  })

  it('search re-queries the same endpoint, trimmed, with kind (§1.11.3)', async () => {
    vi.useFakeTimers()
    try {
      mountWith({ kind: 'student' })
      await vi.advanceTimersByTimeAsync(0) // initial load

      const input = inputEl()
      typeInto(input, '  анна  ')
      await vi.advanceTimersByTimeAsync(300)

      expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenLastCalledWith('g1', {
        kind: 'student',
        search: 'анна',
        limit: 20,
        offset: 0,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a roster 404 is the SCHOOL being unavailable (P-08), not an empty list', async () => {
    vi.mocked(cgApi.getSchoolMembers).mockRejectedValue(
      new ApiResponseError(404, 'not found', 'not_found'),
    )
    mountWith()
    await flush()

    expect(text()).toContain('Школа недоступна')
    expect(text()).not.toContain('В школе пока нет мастеров')
    // The switcher has nothing to switch on an unavailable school.
    expect(rosterTab('Мастера')).toBeNull()
    expect(rosterTab('Ученики')).toBeNull()

    // A revalidation of the 404'd school (a return to the app, an
    // invalidation) shows the loader, not "unavailable", while it runs.
    vi.mocked(cgApi.getSchoolMembers).mockReturnValueOnce(new Promise(() => {}))
    void useQueryCache()
      .invalidateQueries({ key: ['schools'] })
      .catch(() => {})
    await flush()
    expect(text()).not.toContain('Школа недоступна')
    expect(host?.querySelector('.school-members__state')).not.toBeNull()
    vi.mocked(cgApi.getSchoolMembers).mockRejectedValue(
      new ApiResponseError(404, 'not found', 'not_found'),
    )
    void useQueryCache()
      .invalidateQueries({ key: ['schools'] })
      .catch(() => {})
    await flush()
    expect(text()).toContain('Школа недоступна')

    // The honest exit is going back to the school page -- there is nothing
    // to retry: the school itself is gone for this viewer (P-08).
    const back = (Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('К школе'),
    ) ?? null) as HTMLButtonElement | null
    back?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({ name: 'master-school', params: { id: 'g1' } })
  })

  it('a first-page failure that is not a 404 is an error with Retry, not an empty roster or «unavailable»; Retry recovers (FE-259)', async () => {
    vi.mocked(cgApi.getSchoolMembers)
      .mockRejectedValueOnce(new ApiResponseError(500, 'boom', 'internal'))
      .mockResolvedValueOnce(page(membersOf('master', ['m1'])))
    mountWith()
    await flush()

    expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
    expect(text()).toContain('Не удалось загрузить мастеров')
    expect(text()).not.toContain('В школе пока нет мастеров')
    expect(text()).not.toContain('Школа недоступна')
    // The school is fine: the switcher stays (the 404 rung hides it).
    expect(rosterTab('Ученики')).not.toBeNull()

    retryButton()?.click()
    await flush()

    expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
    expect(text()).toContain('Участник m1')
  })

  it('a failed school read (the viewer relation) is the same error with Retry; Retry then loads the roster (FE-259)', async () => {
    vi.mocked(cgApi.getSchoolPage).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['m1'])))
    mountWith()
    await flush()

    // No relation means no roster request: the screen must say so, not spin or claim "empty".
    expect(cgApi.getSchoolMembers).not.toHaveBeenCalled()
    expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
    expect(text()).not.toContain('В школе пока нет мастеров')
    expect(text()).not.toContain('Школа недоступна')

    retryButton()?.click()
    await flush()

    expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
    expect(text()).toContain('Участник m1')
  })

  it("router reuse: another school's roster is asked, the previous school's rows never stay", async () => {
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['a1'])))
    mountWith()
    await flush()
    expect(text()).toContain('Участник a1')

    vi.mocked(cgApi.getSchoolMembers).mockReturnValue(new Promise(() => {}))
    routeState.id = 'g2'
    await flush()

    expect(cgApi.getSchoolMembers).toHaveBeenLastCalledWith(
      'g2',
      expect.objectContaining({ kind: 'master' }),
    )
    expect(text()).not.toContain('Участник a1')
  })

  it('a history step to another ?kind= syncs the tab, clears the search, asks once', async () => {
    vi.useFakeTimers()
    try {
      mountWith({ kind: 'master' })
      await vi.advanceTimersByTimeAsync(0)
      const input = inputEl()
      typeInto(input, 'анна')
      await vi.advanceTimersByTimeAsync(300)
      vi.mocked(cgApi.getSchoolMembers).mockClear()

      routeState.query = { kind: 'student' }
      await vi.advanceTimersByTimeAsync(400)

      expect(cgApi.getSchoolMembers).toHaveBeenCalledTimes(1)
      expect(cgApi.getSchoolMembers).toHaveBeenCalledWith('g1', {
        kind: 'student',
        search: undefined,
        limit: 20,
        offset: 0,
      })
      expect(inputEl()?.value).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('student rows push the school-context profile with the row data in query', async () => {
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(
      page([member('s9', { name: 'Пётр Сидоров', avatar_url: 'https://x/y.png' })]),
    )
    mountWith({ kind: 'student' })
    await flush()

    const rows = Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-list-row') ?? [])
    rows[0]?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'master-school-student',
      params: { schoolId: 'g1', userId: 's9' },
      query: { name: 'Пётр Сидоров', avatar: 'https://x/y.png' },
    })
  })

  // FE-411: happy-dom is a browser with a large window. The master's public page
  // is in the user zone, which a computer does not have.
  it('master roster rows open nothing at a computer', async () => {
    vi.stubGlobal('__MASTER_WEB__', true)
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['m9'])))
    mountWith()
    await flush()

    const row = host?.querySelector<HTMLElement>('.v-list-row')
    expect(row?.textContent).toContain('Участник m9')
    row?.click()
    await flush()
    expect(push).not.toHaveBeenCalled()
  })

  it('master roster rows push the public master profile WITH the school marker (owner 2026-09-30: the curator actions live in its menu)', async () => {
    phoneWindow()
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['m9'])))
    mountWith()
    await flush()

    const rows = Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-list-row') ?? [])
    rows[0]?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'user-master-public',
      params: { id: 'm9' },
      query: { schoolId: 'g1', name: 'Участник m9', avatar: '' },
    })
  })

  it('«Показать ещё» pulls the next page and appends (§1.11.3)', async () => {
    vi.mocked(cgApi.getSchoolMembers)
      .mockResolvedValueOnce(page(membersOf('student', ['s1']), 25))
      .mockResolvedValueOnce({
        items: membersOf('student', ['s21']),
        total: 25,
        limit: 20,
        offset: 20,
      })
    mountWith({ kind: 'student' })
    await flush()

    expect(text()).toContain('Участник s1')
    expect(showMore()).toBeTruthy()

    showMore()?.click()
    await flush()
    // The next page's offset is the number of LOADED rows (1 after
    // a first page of one fixture row), not the server-echoed offset.
    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenLastCalledWith(
      'g1',
      expect.objectContaining({ kind: 'student', offset: 1 }),
    )
    expect(text()).toContain('Участник s21')
    // 2 of 25 loaded -- still more to pull.
    expect(showMore()).toBeTruthy()
  })

  it('a later-page failure keeps the list and reports through the toast', async () => {
    vi.mocked(cgApi.getSchoolMembers)
      .mockResolvedValueOnce(page(membersOf('student', ['s1']), 25))
      .mockRejectedValueOnce(new ApiResponseError(500, 'boom', 'internal'))
    mountWith({ kind: 'student' })
    await flush()

    showMore()?.click()
    await flush()

    expect(text()).toContain('Участник s1')
    expect(toastError).toHaveBeenCalled()
  })

  // -- The removed tab (BE-79 placeholder; "Removed" since FE-97) -------------

  // BE-79 (2): these two pinned the PLACEHOLDER (the removed tab
  // (i18n:user.screens.schoolMembers.tabs.blocked) never fetches) --
  // right while no endpoint listed blocked members. GET …/blocks replaced it:
  // the tab now reads it, paged like the roster, and has no search (the
  // endpoint takes limit/offset only).
  function blocked(i: number, kind: 'master' | 'student' = 'student') {
    return {
      user_id: `b${i}`,
      name: `Заблокированный ${i}`,
      avatar_url: null,
      kind,
      joined_at: '2026-09-01T10:00:00Z',
      blocked_at: '2026-10-02T10:00:00Z',
    }
  }
  function blocksPage(items: ReturnType<typeof blocked>[]) {
    return { items, total: items.length, limit: 20, offset: 0 }
  }
  function unblockButtons(): HTMLButtonElement[] {
    return Array.from(document.body.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('Разблокировать'),
    )
  }

  it('the «Удалённые» tab carries the lock glyph; switching reads GET …/blocks, not the roster', async () => {
    vi.mocked(cgApi.getSchoolBlocks).mockResolvedValue(blocksPage([blocked(1, 'master')]))
    mountWith()
    await flush()

    const blockTab = rosterTab('Удалённые')
    expect(blockTab?.querySelector('svg')).not.toBeNull()
    const rosterCalls = vi.mocked(cgApi.getSchoolMembers).mock.calls.length
    blockTab?.click()
    await flush()

    expect(cgApi.getSchoolBlocks).toHaveBeenCalledWith('g1', { limit: 20, offset: 0 })
    expect(vi.mocked(cgApi.getSchoolMembers).mock.calls.length).toBe(rosterCalls)
    expect(replace).toHaveBeenCalledWith(expect.objectContaining({ query: { kind: 'blocked' } }))
    expect(text()).toContain('Заблокированный 1')
    expect(text()).toContain('Мастер')
    expect(inputEl()).toBeNull()
  })

  it('?kind=blocked deep link reads the blocks; an empty list says so', async () => {
    vi.mocked(cgApi.getSchoolBlocks).mockResolvedValue(blocksPage([]))
    mountWith({ kind: 'blocked' })
    await flush()

    expect(cgApi.getSchoolBlocks).toHaveBeenCalledTimes(1)
    expect(vi.mocked(cgApi.getSchoolMembers)).not.toHaveBeenCalled()
    expect(rosterTab('Удалённые')?.getAttribute('aria-selected')).toBe('true')
    expect(text()).toContain('Пока нет удалённых')
  })

  it('«Разблокировать»: DELETE for THAT person, then the re-read list no longer has them', async () => {
    vi.mocked(cgApi.getSchoolBlocks)
      .mockResolvedValueOnce(blocksPage([blocked(1), blocked(2)]))
      .mockResolvedValueOnce(blocksPage([blocked(2)]))
    mountWith({ kind: 'blocked' })
    await flush()

    unblockButtons()[0]?.click()
    await flush()

    expect(cgApi.unblockSchoolMember).toHaveBeenCalledWith('g1', 'b1')
    expect(toastSuccess).toHaveBeenCalledWith('Участник разблокирован')
    expect(text()).not.toContain('Заблокированный 1')
    expect(text()).toContain('Заблокированный 2')
  })

  it('after an unblock another tab opens from the loader, not from a cached roster without the person', async () => {
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['a1'])))
    vi.mocked(cgApi.getSchoolBlocks).mockResolvedValue(blocksPage([blocked(1)]))
    mountWith()
    await flush()
    expect(text()).toContain('Участник a1')
    rosterTab('Удалённые')?.click()
    await flush()

    unblockButtons()[0]?.click()
    await flush()
    vi.mocked(cgApi.getSchoolMembers).mockReturnValue(new Promise(() => {}))
    rosterTab('Мастера')?.click()
    await flush()

    expect(text()).not.toContain('Участник a1')
    expect(host?.querySelector('.school-members__state')).not.toBeNull()
  })

  it('«Разблокировать» 404 (already unblocked): the list is re-read, no error toast', async () => {
    vi.mocked(cgApi.getSchoolBlocks)
      .mockResolvedValueOnce(blocksPage([blocked(1)]))
      .mockResolvedValueOnce(blocksPage([]))
    vi.mocked(cgApi.unblockSchoolMember).mockRejectedValueOnce(
      new ApiResponseError(404, 'not blocked', 'not_found'),
    )
    mountWith({ kind: 'blocked' })
    await flush()

    unblockButtons()[0]?.click()
    await flush()

    expect(cgApi.getSchoolBlocks).toHaveBeenCalledTimes(2)
    expect(toastError).not.toHaveBeenCalled()
    expect(text()).toContain('Пока нет удалённых')
  })

  it('«Разблокировать» failing otherwise: the error toast, the row stays', async () => {
    vi.mocked(cgApi.getSchoolBlocks).mockResolvedValue(blocksPage([blocked(1)]))
    vi.mocked(cgApi.unblockSchoolMember).mockRejectedValueOnce(new TypeError('net'))
    mountWith({ kind: 'blocked' })
    await flush()

    unblockButtons()[0]?.click()
    await flush()

    expect(toastError).toHaveBeenCalled()
    expect(text()).toContain('Заблокированный 1')
  })

  it('switching back to Мастера fetches with kind=master again', async () => {
    mountWith({ kind: 'blocked' })
    await flush()
    expect(vi.mocked(cgApi.getSchoolMembers)).not.toHaveBeenCalled()

    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue(page(membersOf('master', ['m1'])))
    rosterTab('Мастера')?.click()
    await flush()

    expect(vi.mocked(cgApi.getSchoolMembers)).toHaveBeenCalledWith('g1', {
      kind: 'master',
      search: undefined,
      limit: 20,
      offset: 0,
    })
    expect(text()).toContain('Участник m1')
  })
})

// =============================================================================
// BE-76: the roster for a MASTER of the school (master zone)
// =============================================================================
//
// The viewer is the server's answer (getSchoolPage -> viewer.relation).
// A school master in the master zone reads /roster (no curator fields), sees
// no removed tab (i18n:user.screens.schoolMembers.tabs.blocked), messages
// a student straight away and opens a master's public
// page WITHOUT the curator's ?schoolId= marker. The user zone is untouched.

function rosterRow(id: string, kind: 'master' | 'student', name: string) {
  return { user_id: id, name, avatar_url: null, kind, joined_at: '2026-09-01T00:00:00Z' }
}

describe('SchoolMembersView -- a master of the school (BE-76)', () => {
  beforeEach(() => {
    routeState.name = 'master-school-members'
    viewerIs('master')
  })

  it('reads /roster (not the curator /members) with the same kind / search / paging', async () => {
    vi.mocked(cgApi.getSchoolRoster).mockResolvedValue({
      items: [rosterRow('m1', 'master', 'Борис')],
      total: 1,
      limit: 20,
      offset: 0,
    })
    mountWith()
    await flush()

    expect(cgApi.getSchoolPage).toHaveBeenCalledWith('g1')
    expect(cgApi.getSchoolRoster).toHaveBeenCalledWith('g1', {
      kind: 'master',
      search: undefined,
      limit: 20,
      offset: 0,
    })
    expect(cgApi.getSchoolMembers).not.toHaveBeenCalled()
    expect(text()).toContain('Борис')
  })

  it('has no «Удалённые» tab, and ?kind=blocked lands on the masters tab', async () => {
    mountWith({ kind: 'blocked' })
    await flush()

    expect(rosterTab('Мастера')).toBeTruthy()
    expect(rosterTab('Ученики')).toBeTruthy()
    expect(rosterTab('Удалённые')).toBeNull()
    expect(cgApi.getSchoolRoster).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ kind: 'master' }),
    )
    expect(replace).toHaveBeenCalledWith(expect.objectContaining({ query: { kind: 'master' } }))
    // The removed tab is the curator's: never asked for a school master.
    expect(cgApi.getSchoolBlocks).not.toHaveBeenCalled()
  })

  it('?kind=blocked with the relation ALREADY cached (the school page just read it) still lands on the masters tab', async () => {
    const queryCache = useQueryCache()
    queryCache.setQueryData(queryCache.ensure(schoolPageQuery('g1')).key, {
      viewer: { relation: 'master' },
    } as unknown as SchoolPageResponse)
    mountWith({ kind: 'blocked' })
    await flush()

    expect(cgApi.getSchoolRoster).toHaveBeenCalledWith(
      'g1',
      expect.objectContaining({ kind: 'master' }),
    )
    expect(host?.querySelector('.school-members__state')).toBeNull()
    expect(cgApi.getSchoolBlocks).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith(expect.objectContaining({ query: { kind: 'master' } }))
  })

  it('a tap on a student opens the message sheet and writes through openStudentChat -- no navigation', async () => {
    vi.mocked(cgApi.getSchoolRoster).mockResolvedValue({
      items: [rosterRow('s9', 'student', 'Пётр Сидоров')],
      total: 1,
      limit: 20,
      offset: 0,
    })
    vi.mocked(chatsApi.openStudentChat).mockResolvedValue({ id: 't1' } as never)
    vi.mocked(chatsApi.sendChatMessage).mockResolvedValue({} as never)
    mountWith({ kind: 'student' })
    await flush()

    host?.querySelector<HTMLButtonElement>('.v-list-row')?.click()
    await flush()
    expect(push).not.toHaveBeenCalled()
    expect(document.body.querySelector('.send-msg__name')?.textContent).toContain('Пётр Сидоров')

    typeInto(document.body.querySelector<HTMLTextAreaElement>('.send-msg textarea'), 'Здравствуйте')
    await flush()
    const send = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Отправить',
    )
    send?.click()
    await flush()
    expect(chatsApi.openStudentChat).toHaveBeenCalledWith('s9')
    expect(chatsApi.openChat).not.toHaveBeenCalled()
  })

  it('a tap on a master opens his public page WITHOUT the curator marker', async () => {
    phoneWindow()
    vi.mocked(cgApi.getSchoolRoster).mockResolvedValue({
      items: [rosterRow('m9', 'master', 'Борис')],
      total: 1,
      limit: 20,
      offset: 0,
    })
    mountWith()
    await flush()

    host?.querySelector<HTMLButtonElement>('.v-list-row')?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({
      name: 'user-master-public',
      params: { id: 'm9' },
      query: { name: 'Борис', avatar: '' },
    })
  })
})
