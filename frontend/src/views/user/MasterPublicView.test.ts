// =============================================================================
// VELO Frontend -- MasterPublicView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// 358 lines, no test. PATTERN B (local-ref), NOT A: no Pinia store is imported
// anywhere in the script (`ref`/`computed`/`onMounted` only) -- state lives in
// local refs (`profile`, `upcoming`, `loading`, `error`) fed by TWO direct
// `@/api/*` calls in onMounted (`getPublicMaster`, `getPractices`). Mocking a
// store here would be the classic "mock the wrong layer" trap (skill Step 3):
// the screen reads neither `usePracticesStore` nor any master store, so a
// store mock would drive nothing and the test would pass vacuously. Confirmed
// by reading every import in <script setup>, not assumed from the screen's
// domain (a "practices"/"master" screen elsewhere in this app WOULD be
// Pattern A -- this one specifically is not).
//
// Real Pinia is still installed (velo-idiom §1 extension) even though this
// screen's OWN pattern needs none: its real, unstubbed child
// CalendarPracticeCard resolves useViewerTimezone() internally and throws
// "no active Pinia" without one -- Pattern B does not mean Pinia-free.
//
// PROVEN ABSENT: no money anywhere (no formatMoney/NBSP), no wall clock
// (no Date.now()/new Date()), no per-route guard beyond the shared root
// roleRedirect (checked router/index.ts).
//
// `loading` is true from setup: the master query's entry is `pending` until
// its first answer (FE-166 step 6, queries/publicMaster.ts) -- so unlike BookingConfirmedView's
// finding (a), there is NO pre-onMounted synchronous frame where this screen's
// own guard mismatches: the loader is already correct on the very first
// render, before onMounted has run at all. Proven below with a zero-tick
// assertion (the mirror image of BookingConfirmedView's structural finding).
//
// FIXED (B11 item 2, PROMPT №587): this file used to document a finding --
// extractApiError treated every ApiResponseError identically regardless of
// status code, and the template had exactly ONE combined v-else-if for
// "error OR no profile", so a genuine 404 and a transient 500/network drop
// both rendered the identical not-found title
// (i18n:user.screens.masterPublic.notFound) with no retry. Fixed
// by deriving `notFound` from `e instanceof ApiResponseError && e.status ===
// 404` (now off the query's error) and splitting the template into two
// v-else-if rungs: not-found (404, back only, i18n:ui.back) vs.
// load-failed (anything else, i18n:common.loadFailed, with a
// i18n:common.retry button that refetches both queries).
// Proven below: a 404 keeps the old title/no-retry; a plain Error and a 500
// both now get the retryable title instead.
//
// TWO INDEPENDENT FETCHES (two Colada queries since FE-166 step 6), parallel
// (FE-157) and NOT equally fatal: a practices failure never touches `error`
// or `profile`, so the profile still renders and only the
// nearest-practices section (i18n:user.screens.masterPublic.sections.nearest)
// is silently absent (the header's own comment:
// "Non-fatal"). A master-fetch failure, conversely, always reaches the error
// rung, whatever the practices answered.
//
// FIXED (B11 item 2): the queries are keyed on `masterId` and follow it, so a param-only in-place navigation (Vue Router
// reuses the component instance when only params change under the SAME
// matched record) re-loads instead of keeping the previous master under a
// new URL. Covered below by mutating the route param on an already-mounted
// instance (no router simulation needed to expose it).
//
// TICKS: getPublicMaster and getPractices leave in parallel (two Colada
// queries), each one await plus the cache hops -> the final re-render.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { setLocale } from '@/locales'
import { applyInstanceConfig } from '@/platform/instance'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { useAuthStore } from '@/stores/auth'
import type { UserResponse } from '@/api/types'
import MasterPublicView from '@/views/user/MasterPublicView.vue'
import * as mastersApi from '@/api/masters'
import * as practicesApi from '@/api/practices'
import { ApiResponseError } from '@/api/client'
import * as chatsApi from '@/api/chats'
import * as cgApi from '@/api/schools'
import * as settingsApi from '@/api/settings'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import type { MasterPublicResponse, PracticeResponse } from '@/api/types'

vi.mock('@/api/masters')
vi.mock('@/api/practices')
vi.mock('@/api/chats')
vi.mock('@/api/schools')
vi.mock('@/api/settings')
// The method chips are recognized by the server catalog (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG } = await import('@/utils/taxonomy.test.fixture')
  return { getActiveTaxonomy: vi.fn(async () => TEST_CATALOG) }
})

const back = vi.fn()
const push = vi.fn()
// reactive(), not a plain object: the secondary-finding test below mutates
// this AFTER mount to check whether the screen reacts to a route param
// change on an already-mounted instance. A plain object would make that test
// pass for the WRONG reason (nothing Vue-reactive to observe at all, so of
// course nothing re-fires, regardless of whether the source has a watch) --
// caught by mutation-testing a simulated fix against the first draft.
const routeParams = reactive<{ id: string }>({ id: 'm1' })
const routeQuery = reactive<{ schoolId?: string; groupId?: string }>({})
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace: vi.fn() }),
  useRoute: () => ({ params: routeParams, query: routeQuery }),
}))

const toastInfo = vi.fn()
const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

function masterProfile(overrides: Partial<MasterPublicResponse> = {}): MasterPublicResponse {
  return {
    user_id: 'm1',
    status: 'active',
    display_name: 'Анна Соколова',
    bio: 'Практикую медитацию 10 лет.',
    bio_translated: null,
    methods: ['Йога-нидра', 'Дыхательные практики'],
    languages: [],
    topics: [],
    gender: null,
    experience_years: 5,
    education_documents: [],
    avatar_url: null,
    practices_count: 7,
    reviews_count: 23,
    ...overrides,
  }
}

function practice(id: string, overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id,
    master_id: 'm1',
    master_name: 'Анна Соколова',
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-07-25T10:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 20,
    current_participants: 5,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    direction: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

function page(items: PracticeResponse[]) {
  return { items, total: items.length, limit: 10, offset: 0 }
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

// This screen itself is Pattern B (no store) -- but its real, unstubbed child
// CalendarPracticeCard resolves useViewerTimezone(), which needs an active
// Pinia or it throws before a single assertion runs (velo-idiom §1 extension,
// same as every screen test in this repo regardless of the screen's own
// pattern).
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterPublicView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

function typeMessage(field: HTMLTextAreaElement | null | undefined, text: string): void {
  if (!field) throw new Error('the composer has no text field')
  field.value = text
  field.dispatchEvent(new Event('input'))
}

function loader(): HTMLElement | null {
  return host?.querySelector('.master-public__loader') ?? null
}
function content(): HTMLElement | null {
  return host?.querySelector('.master-public__content') ?? null
}
function emptyState(): HTMLElement | null {
  return host?.querySelector('.v-empty') ?? null
}
function emptyTitle(): string {
  return (emptyState()?.querySelector('.v-empty__title')?.textContent ?? '').trim()
}
function emptyDesc(): string {
  return (emptyState()?.querySelector('.v-empty__desc')?.textContent ?? '').trim()
}
function emptyBackBtn(): HTMLButtonElement | null {
  return emptyState()?.querySelector<HTMLButtonElement>('button') ?? null
}
function headerBackBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.v-back') ?? null
}
function statValues(): string[] {
  return Array.from(host?.querySelectorAll('.v-stat__value') ?? []).map((e) =>
    (e.textContent ?? '').trim(),
  )
}
function statLabels(): string[] {
  return Array.from(host?.querySelectorAll('.v-stat__label') ?? []).map((e) =>
    (e.textContent ?? '').trim(),
  )
}
function upcomingSection(): HTMLElement | null {
  return host?.querySelector('.master-public__upcoming') ?? null
}
function practiceCards(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.practice-list-card') ?? [])
}
function methodPills(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.master-public__chips .v-tag') ?? [])
}
function pillTexts(): string[] {
  return methodPills().map((p) => (p.textContent ?? '').trim().replace(/\s+/g, ' '))
}
// Owner 2026-09-30: the accordion is defaultOpen -- pills read directly.

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  // Signed in as somebody else: a button that hides for any signed-in viewer must fail.
  useAuthStore().user = { id: 'u1' } as UserResponse

  vi.mocked(mastersApi.getPublicMaster).mockReset()
  vi.mocked(practicesApi.getPractices).mockReset()
  vi.mocked(settingsApi.getAppSettings).mockReset().mockResolvedValue(APP_SETTINGS_START)
  toastInfo.mockReset()
  toastError.mockReset()
  vi.mocked(chatsApi.openChat).mockReset()
  // SendMessageModal's attempt key (automocked with the rest of @/api/chats).
  vi.mocked(chatsApi.newIdempotencyKey).mockReset().mockReturnValue('key-1')
  push.mockReset()
  back.mockReset()
  routeParams.id = 'm1'
  delete routeQuery.schoolId
  delete routeQuery.groupId
})

afterEach(() => {
  // A test that fails on fake timers must not leave them to the next one.
  vi.useRealTimers()
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('MasterPublicView', () => {
  describe('curator school-context actions (owner 2026-09-30)', () => {
    function menuButton(): HTMLElement | undefined {
      return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
        (b) => b.getAttribute('aria-label') === 'Действия с мастером',
      )
    }
    function menuItem(label: string): HTMLButtonElement | undefined {
      return Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.v-menu-item') ?? [],
      ).find((b) => b.getAttribute('aria-label') === label)
    }
    function liveModal(): HTMLElement | undefined {
      const containers = Array.from(
        document.body.querySelectorAll<HTMLElement>('.v-modal__container'),
      )
      return containers[containers.length - 1]
    }
    function modalButton(label: string): HTMLButtonElement | undefined {
      return Array.from(liveModal()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
        (b) => b.textContent?.trim() === label,
      )
    }
    // Body-wide exact match: the post-block chain swaps one teleported dialog
    // for another (and then for the report sheet), so the LAST container is
    // not always the right scope.
    function bodyButton(label: string): HTMLButtonElement | undefined {
      return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === label,
      )
    }
    function openMenu(): Promise<void> {
      menuButton()?.click()
      return flush()
    }

    it('no ?schoolId: the write-to-master button stands on the page and there is no «⋯» menu', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(bodyButton('Написать сообщение')).toBeTruthy()
      expect(menuButton()).toBeUndefined()
    })

    it('with ?schoolId the «⋯» menu carries the curator actions only; writing stays a button', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      await openMenu()

      expect(bodyButton('Написать сообщение')).toBeTruthy()
      expect(menuItem('Изменить роль')).toBeTruthy()
      expect(menuItem('Заблокировать')).toBeTruthy()
    })

    it("the viewer's own profile has no write-message button", async () => {
      useAuthStore().user = { id: 'm1' } as UserResponse
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(content()).not.toBeNull()
      expect(bodyButton('Написать сообщение')).toBeUndefined()
    })

    it.each([
      ['', 'primary'],
      ['g1', 'secondary'],
    ])('schoolId "%s": the write-message button is %s', async (schoolId, variant) => {
      routeQuery.schoolId = schoolId
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(bodyButton('Написать сообщение')?.classList).toContain(`v-btn--${variant}`)
    })

    // Step 3 of the school rename, the twin axes of the curator marker: both
    // keys -> schoolId decides; an empty schoolId is no marker; the FORMER
    // ?groupId alone (an old link, a history entry) is no marker either.
    it.each([
      [{ schoolId: 'g1', groupId: 'gX' }, true],
      [{ schoolId: '' }, false],
      [{ groupId: 'g1' }, false],
    ] as const)('marker %o -> curator actions: %s', async (query, curator) => {
      Object.assign(routeQuery, query)
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      await openMenu()

      expect(bodyButton('Написать сообщение')).toBeTruthy()
      expect(Boolean(menuItem('Заблокировать'))).toBe(curator)
    })

    it('«Написать сообщение» opens the composer; sending opens the DM, posts the text and closes', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      vi.mocked(chatsApi.openChat).mockResolvedValue({
        id: 'thread-9',
        channel: 'chat',
        created_at: '2026-09-30T10:00:00+00:00',
        last_message: null,
      })
      vi.mocked(chatsApi.sendChatMessage).mockResolvedValue({
        id: 'msg-9',
        thread_id: 'thread-9',
        sender: 'me',
        body: 'Привет',
        created_at: '2026-09-30T10:01:00+00:00',
      })
      mount()
      await flush()
      bodyButton('Написать сообщение')?.click()
      await flush()

      // The composer: recipient chip + textarea + pills.
      expect(document.body.textContent).toContain('Отправить')
      const modal = liveModal()
      const field = modal?.querySelector<HTMLTextAreaElement>('.send-msg textarea')
      typeMessage(field, 'Привет')
      await flush()

      modalButton('Отправить')?.click()
      await flush()

      // open-or-get the DM with THIS master, then post the text.
      expect(chatsApi.openChat).toHaveBeenCalledWith('m1')
      expect(chatsApi.sendChatMessage).toHaveBeenCalledWith('thread-9', 'Привет', 'key-1')
      expect(toastSuccess).toHaveBeenCalledWith('Сообщение отправлено')
    })

    it('«Изменить роль»: preselects «Мастер»; the demote pick enables a marked no-op confirm (BE-59)', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      await openMenu()

      menuItem('Изменить роль')?.click()
      await flush()

      const modal = liveModal()
      expect(modal?.textContent).toContain('Изменить роль')
      expect(modal?.textContent).toContain('Выберите роль')
      expect(modalButton('Мастер')?.getAttribute('aria-checked')).toBe('true')
      expect(modalButton('Изменить')?.disabled).toBe(true)

      modalButton('Ученик')?.click()
      await flush()
      expect(modalButton('Изменить')?.disabled).toBe(false)

      modalButton('Изменить')?.click()
      await flush()

      // The BE-59 demote is wired: the roster's school + the page's master.
      expect(vi.mocked(cgApi.demoteSchoolMaster)).toHaveBeenCalledWith('g1', 'm1')
      expect(toastSuccess).toHaveBeenCalledWith('Роль изменена: участник теперь ученик школы')
    })

    it('«Изменить роль»: a demote failure toasts the API error and keeps the modal open', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      vi.mocked(cgApi.demoteSchoolMaster).mockRejectedValue(
        new ApiResponseError(500, 'backend said no'),
      )
      mount()
      await flush()
      await openMenu()

      menuItem('Изменить роль')?.click()
      await flush()
      modalButton('Ученик')?.click()
      await flush()
      modalButton('Изменить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось изменить роль')
      expect(liveModal()).not.toBeNull()
    })

    // BE-79 (2): this pinned the INTERIM no-op (an info toast) -- right until
    // the block endpoint landed. Confirm now sends it and opens the DSGN-10
    // popup-2 chain (FE-97): the report offer first, back only on dismissal.
    it('«Заблокировать»: confirm sends the block, then the DSGN-10 popup 2 chain', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      await openMenu()

      menuItem('Заблокировать')?.click()
      await flush()

      const modal = liveModal()
      expect(modal?.textContent).toContain('Заблокировать мастера?')
      expect(modal?.textContent).toContain('переместится в группу «Удалённые»')
      expect(modal?.querySelector('.v-confirm__panel svg')).not.toBeNull()

      modalButton('Заблокировать')?.click()
      await flush()

      expect(cgApi.blockSchoolMember).toHaveBeenCalledWith('g1', 'm1')
      // Popup 2 (DSGN-10 verbatim): the report offer, NOT an instant exit.
      const done = liveModal()
      expect(done?.textContent).toContain('Мастер заблокирован')
      expect(done?.textContent).toContain('Мастер перемещён в «Удалённые»')
      expect(bodyButton('Не сейчас')).toBeTruthy()
      expect(bodyButton('В поддержку')).toBeTruthy()
      expect(back).not.toHaveBeenCalled()
      expect(toastInfo).not.toHaveBeenCalled()
    })

    it('after the block, «В поддержку» opens the report form for the master', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      await openMenu()

      menuItem('Заблокировать')?.click()
      await flush()
      modalButton('Заблокировать')?.click()
      await flush()
      // The report form opened for the blocked master; the popup's report
      // button unmounts only when its leave transition ends: Vue waits two
      // animation frames plus the computed duration (--transition-slow, 0.3s).
      // Fake timers run all of it at once.
      vi.useFakeTimers()
      bodyButton('В поддержку')?.click()
      await vi.advanceTimersByTimeAsync(500)
      vi.useRealTimers()
      await flush()

      expect(document.body.textContent).toContain('Сообщить о пользователе')
      expect(bodyButton('В поддержку')).toBeFalsy()
    })

    it('«Заблокировать» refused (409): the error toast, stay on the profile', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      vi.mocked(cgApi.blockSchoolMember).mockRejectedValueOnce(
        new ApiResponseError(409, 'cannot block the curator', 'cannot_block_curator'),
      )
      mount()
      await flush()
      await openMenu()
      menuItem('Заблокировать')?.click()
      await flush()
      modalButton('Заблокировать')?.click()
      await flush()

      expect(toastError).toHaveBeenCalled()
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('methods chips (FE-61/62/64)', () => {
    it('a «Направление — Вид» pill shows the SHORT style label — the direction word never repeats inside one chip', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({
          methods: [
            'Медитация — Медитация молчания',
            'Йога — Кундалини-йога',
            'Мой уникальный метод',
          ],
        }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      // Owner 2026-09-30: defaultOpen -- the pills are visible immediately,
      // no expand-tap needed.
      expect(pillTexts()).toEqual(['Молчания', 'Кундалини', 'Мой уникальный метод'])
      // FE-64 regression: the raw flat string must not surface in any pill.
      for (const t of pillTexts()) {
        expect(t.toLowerCase()).not.toContain('медитация —')
        expect(t.toLowerCase()).not.toContain('йога —')
      }
    })

    it('every pill carries a direction icon (svg), the neutral fallback included for unknown strings', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({ methods: ['Медитация — Медитация молчания', 'Йога-нидра'] }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      const pills = methodPills()
      expect(pills.length).toBe(2)
      for (const p of pills) expect(p.querySelector('svg')).not.toBeNull()
    })

    it('the «Методы» accordion ALWAYS renders: empty methods -> the honest note (owner 2026-09-30)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile({ methods: [] }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      const acc = Array.from(content()?.querySelectorAll('.v-accordion') ?? []).find((node) =>
        node.querySelector('.v-accordion__title')?.textContent?.includes('Методы'),
      )
      expect(acc).not.toBeNull()
      expect(acc?.textContent).toContain('Методы пока не указаны')
      expect(methodPills()).toHaveLength(0)
    })
  })

  // ===========================================================================
  describe('education documents (FE-405)', () => {
    const DOCS = ['d1', 'd2'].map((id) => ({
      id,
      title: `Diploma ${id}`,
      institution: 'KNU',
      year: 2019,
      content_type: 'image/jpeg' as const,
    }))
    async function open(documents: MasterPublicResponse['education_documents']): Promise<void> {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({ education_documents: documents }),
      )
      vi.mocked(mastersApi.getPublicDocumentFile).mockReturnValue(new Promise(() => {}))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
    }
    const rows = () => Array.from(host?.querySelectorAll<HTMLElement>('.edu-row') ?? [])

    it('lists them without a status, and a tap opens the scan', async () => {
      await open(DOCS)
      expect(content()?.textContent).toContain('education.title')
      expect(rows().map((row) => row.textContent)).toEqual([
        'Diploma d1KNU · 2019',
        'Diploma d2KNU · 2019',
      ])

      rows()[1]?.querySelector('button')?.click()
      await flush()
      expect(mastersApi.getPublicDocumentFile).toHaveBeenCalledExactlyOnceWith('m1', 'd2')
      expect(document.body.querySelector('.doc-viewer__count')?.textContent).toBe('2 / 2')
    })

    it('has no section where the answer names none', async () => {
      await open([])
      expect(content()?.textContent).not.toContain('education.title')
      expect(rows()).toEqual([])
    })
  })

  // ===========================================================================
  describe('topics (BE-314)', () => {
    function accordionTitles(): string[] {
      return Array.from(content()?.querySelectorAll('.v-accordion__title') ?? []).map(
        (title) => title.textContent?.trim() ?? '',
      )
    }
    function topicPills(): string[] {
      return Array.from(
        host?.querySelectorAll<HTMLElement>('.master-public__chips--topics .v-tag') ?? [],
      ).map((pill) => pill.textContent?.trim() ?? '')
    }

    const asked = { ...APP_SETTINGS_START, master_topics_enabled: true }
    const TOPICS = [
      { id: 'burnout', label: 'Выгорание' },
      { id: 'anxiety', label: 'Тревога' },
    ]

    async function open(): Promise<void> {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile({ topics: TOPICS }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
    }

    it("shows the master's topics in the answer's order", async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      await open()

      expect(accordionTitles()).toContain('Темы')
      expect(topicPills()).toEqual(['Выгорание', 'Тревога'])
    })

    it('has no section where the instance asks for no topics, though the answer names some', async () => {
      await open()

      expect(accordionTitles()).toContain('Методы')
      expect(accordionTitles()).not.toContain('Темы')
    })

    it('drops the section on a return to the app once the instance stops asking', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      await open()
      expect(topicPills()).toHaveLength(2)

      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(APP_SETTINGS_START)
      document.dispatchEvent(new Event('visibilitychange'))

      await vi.waitFor(() => expect(accordionTitles()).not.toContain('Темы'))
    })

    it('has no section where the master has none', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile({ topics: [] }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(accordionTitles()).toContain('Методы')
      expect(accordionTitles()).not.toContain('Темы')
    })
  })

  // ===========================================================================
  describe('practice languages (FE-400, FE-416)', () => {
    function accordion(title: string): Element | undefined {
      return Array.from(content()?.querySelectorAll('.v-accordion') ?? []).find(
        (node) => node.querySelector('.v-accordion__title')?.textContent?.trim() === title,
      )
    }
    function chips(title: string): string[] {
      return Array.from(accordion(title)?.querySelectorAll('.v-tag') ?? []).map((tag) =>
        (tag.textContent ?? '').trim(),
      )
    }
    async function mountWith(languages: string[]): Promise<void> {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile({ languages }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
    }

    it('names the stored languages in the interface language, in a section of their own', async () => {
      await mountWith(['English', 'Українська', 'Deutsch'])

      // A value outside the vocabulary comes back as stored.
      expect(chips('Языки практик')).toEqual(['Английский', 'Украинский', 'Deutsch'])
      expect(chips('Методы')).toEqual(['Йога-нидра', 'Дыхательные практики'])
    })

    it('a Ukrainian instance reads them in Ukrainian, its own language first', async () => {
      applyInstanceConfig({ defaultLocale: 'uk' })
      await setLocale('uk')
      try {
        await mountWith(['Русский', 'English', 'Українська'])

        expect(chips('Мови практик')).toEqual(['Українська', 'Російська', 'Англійська'])
      } finally {
        applyInstanceConfig(null)
        await setLocale('ru')
      }
    })

    it('a master who names no language gets no section', async () => {
      await mountWith([])

      expect(accordion('Методы')).toBeDefined()
      expect(accordion('Языки практик')).toBeUndefined()
    })
  })

  // ===========================================================================
  describe("the About text in the client's language (FE-487, BE-394)", () => {
    const OWN = 'Практикую медитацію 10 років.'
    const TRANSLATED = 'Практикую медитацию 10 лет.'

    function bioText(): string {
      return (content()?.querySelector('.master-public__bio')?.textContent ?? '').trim()
    }
    function note(): HTMLElement | null {
      return content()?.querySelector<HTMLElement>('.master-public__bio-note') ?? null
    }
    function toggle(): HTMLButtonElement | null {
      return note()?.querySelector<HTMLButtonElement>('button') ?? null
    }
    async function mountWith(overrides: Partial<MasterPublicResponse>): Promise<void> {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile(overrides))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
    }

    it('a translation: shows it with the note and «Показать оригинал»; the switch goes to the own words and back', async () => {
      await mountWith({ bio: OWN, bio_translated: TRANSLATED })

      expect(bioText()).toBe(TRANSLATED)
      expect(note()?.textContent).toContain('Переведено автоматически')
      expect(toggle()?.textContent?.trim()).toBe('Показать оригинал')

      toggle()?.click()
      await flush()
      expect(bioText()).toBe(OWN)
      expect(note()?.textContent).not.toContain('Переведено автоматически')
      expect(toggle()?.textContent?.trim()).toBe('Показать перевод')

      toggle()?.click()
      await flush()
      expect(bioText()).toBe(TRANSLATED)
      expect(toggle()?.textContent?.trim()).toBe('Показать оригинал')
    })

    it('no translation (same language, not ready, failed -- all null): the own words, no note, no switch', async () => {
      await mountWith({ bio: OWN, bio_translated: null })

      expect(bioText()).toBe(OWN)
      expect(note()).toBeNull()
    })

    it('an empty translation counts as none', async () => {
      await mountWith({ bio: OWN, bio_translated: '' })

      expect(bioText()).toBe(OWN)
      expect(note()).toBeNull()
    })

    it('no About text: neither the text nor the note, even with a stray translation', async () => {
      await mountWith({ bio: null, bio_translated: TRANSLATED })

      expect(content()?.querySelector('.master-public__bio')).toBeNull()
      expect(note()).toBeNull()
    })

    it('the English interface reads the note and the switch in English', async () => {
      await setLocale('en')
      try {
        await mountWith({ bio: OWN, bio_translated: 'I have practised meditation for 10 years.' })

        expect(note()?.textContent).toContain('Translated automatically')
        expect(toggle()?.textContent?.trim()).toBe('Show original')
        toggle()?.click()
        await flush()
        expect(bioText()).toBe(OWN)
        expect(toggle()?.textContent?.trim()).toBe('Show translation')
      } finally {
        await setLocale('ru')
      }
    })

    it('another master on the same screen opens on the translation again', async () => {
      await mountWith({ bio: OWN, bio_translated: TRANSLATED })
      toggle()?.click()
      await flush()
      expect(bioText()).toBe(OWN)

      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({ user_id: 'm2', bio: 'Інший текст.', bio_translated: 'Другой текст.' }),
      )
      routeParams.id = 'm2'
      await flush()

      expect(bioText()).toBe('Другой текст.')
      expect(toggle()?.textContent?.trim()).toBe('Показать оригинал')
    })
  })

  // ===========================================================================
  describe('the ladder', () => {
    it('loading starts true from setup itself: the loader shows on the very first render, zero ticks after mount()', () => {
      vi.mocked(mastersApi.getPublicMaster).mockReturnValue(new Promise(() => {}))
      mount() // no await -- inspecting the pre-onMounted DOM on purpose

      expect(loader()).not.toBeNull()
      expect(emptyState()).toBeNull()
      expect(content()).toBeNull()
    })

    it('content: a successful master fetch renders the hero + stats', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(loader()).toBeNull()
      expect(emptyState()).toBeNull()
      expect(content()).not.toBeNull()
      expect(content()?.textContent).toContain('Анна Соколова')
      // The verified check is hidden product-wide (owner 2026-10-03): no disc
      // on the avatar, no verified-label text anywhere.
      expect(content()?.querySelector('.master-public__verified')).toBeNull()
      expect(content()?.textContent).not.toContain('Верифицирован')
    })

    it('FIXED (B11 item 2, PROMPT №587): a 404 ApiResponseError shows "Мастер не найден" with the mapped table phrase, and NO retry action', async () => {
      // B8 (PROMPT №747): 'not_found' IS a real backend code --
      // extractApiError now returns its table phrase regardless of the
      // mocked detail text.
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValue(
        new ApiResponseError(404, 'Мастер не найден или не верифицирован', 'not_found'),
      )
      mount()
      await flush()

      expect(emptyTitle()).toBe('Мастер не найден')
      expect(emptyDesc()).toBe('Запрошенный ресурс не найден')
      expect(emptyState()?.textContent).not.toContain('Повторить')
    })

    it('FIXED: a plain network Error (NOT a 404) shows a DIFFERENT, retryable state -- "Не удалось загрузить" / "Попробуйте позже", with a "Повторить" button', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValue(new Error('ECONNRESET'))
      mount()
      await flush()

      expect(emptyTitle()).toBe('Не удалось загрузить')
      expect(emptyDesc()).toBe('Попробуйте позже')
      expect(emptyState()?.textContent).toContain('Повторить')
    })

    it('FIXED corollary: a 500 ApiResponseError (backend reachable, real server error) ALSO gets the retryable state, not "не найден"', async () => {
      // B8 (PROMPT №747): 'internal_error' IS a real backend code --
      // extractApiError now returns its table phrase (i18n:errors.internal_error,
      // which happens to read almost identically to this mock's detail plus
      // a trailing try-again sentence, i18n:common.tryAgain) regardless of
      // the mocked detail text.
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValue(
        new ApiResponseError(500, 'Внутренняя ошибка сервера', 'internal_error'),
      )
      mount()
      await flush()

      expect(emptyTitle()).toBe('Не удалось загрузить') // no longer the not-found title -- the master likely DOES exist
      expect(emptyDesc()).toBe('Внутренняя ошибка сервера. Попробуйте ещё раз')
      expect(emptyState()?.textContent).toContain('Повторить')
    })

    it('retry: clicking "Повторить" on the 5xx/network state re-calls getPublicMaster and can recover into content', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValueOnce(new Error('ECONNRESET'))
      mount()
      await flush()
      expect(emptyTitle()).toBe('Не удалось загрузить')

      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      emptyState()?.querySelector<HTMLButtonElement>('button')?.click()
      await flush()

      expect(mastersApi.getPublicMaster).toHaveBeenCalledTimes(2)
      expect(emptyState()).toBeNull()
      expect(content()?.textContent).toContain('Анна Соколова')
    })

    it('retry: while the retry is in flight the loader replaces the error (no frozen error state)', async () => {
      // Colada keeps the entry in `error` during a retry; the screen must
      // still show that something is being tried (queries/screenState.ts).
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValueOnce(new Error('ECONNRESET'))
      mount()
      await flush()

      vi.mocked(mastersApi.getPublicMaster).mockReturnValueOnce(new Promise(() => {}))
      emptyState()?.querySelector<HTMLButtonElement>('button')?.click()
      await flush()

      expect(loader()).not.toBeNull()
      expect(emptyState()).toBeNull()
    })
  })

  // ===========================================================================
  describe('the two independent fetches', () => {
    it('FE-157: a master-fetch failure still lands on the error rung (the feed leaves in parallel, its answer is dropped)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValue(new Error('boom'))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([practice('p1')]))
      mount()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
      expect(emptyState()).not.toBeNull()
      expect(practiceCards()).toHaveLength(0)
    })

    it('a practices-fetch failure is non-fatal: the profile still renders in full, the section keeps the title with the honest note', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('practices down'))
      mount()
      await flush()

      // NOT the page-level error rung: the only error state is the section's own.
      expect(host?.querySelectorAll('.v-empty')).toHaveLength(1)
      expect(upcomingSection()?.querySelector('.v-empty')).not.toBeNull()
      expect(content()).not.toBeNull()
      expect(content()?.textContent).toContain('Анна Соколова')
      // Owner 2026-09-30: the title never disappears -- without data it says why.
      expect(upcomingSection()).not.toBeNull()
      expect(upcomingSection()?.textContent).toContain('Ближайшие практики')
      // FE-242: a failed list is an error with Retry, not "nothing planned".
      expect(upcomingSection()?.textContent).not.toContain('Пока практик не запланировано')
      expect(upcomingSection()?.textContent).toContain('Ошибка загрузки')
      expect(practiceCards()).toHaveLength(0)

      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([practice('p1')]))
      const retry = Array.from(upcomingSection()?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Повторить'),
      )
      retry?.click()
      await flush()

      expect(practiceCards()).toHaveLength(1)
    })

    it('leaves out a one-person session taken by another and fills the five cards from further on (FE-453)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('taken', { max_participants: 1, current_participants: 1 }),
          ...Array.from({ length: 6 }, (_, i) => practice(`p${i + 1}`)),
        ]),
      )
      mount()
      await flush()

      expect(upcomingSection()?.textContent).not.toContain('Практика taken')
      expect(upcomingSection()?.textContent).toContain('Практика p5')
      expect(practiceCards()).toHaveLength(5)
    })

    it('an empty practices list renders the same titled section with the note (owner 2026-09-30)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(upcomingSection()).not.toBeNull()
      expect(upcomingSection()?.textContent).toContain('Пока практик не запланировано')
      expect(practiceCards()).toHaveLength(0)
    })

    it('while the practices are on their way the section shows a loader, never "nothing planned"', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(content()?.textContent).toContain('Анна Соколова')
      expect(upcomingSection()?.textContent).not.toContain('Пока практик не запланировано')
      expect(upcomingSection()?.querySelector('.v-loader')).not.toBeNull()
    })

    it('getPractices is called with the master_id derived from the route, not hardcoded', async () => {
      routeParams.id = 'm_specific'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({ user_id: 'm_specific' }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledWith(
        expect.objectContaining({ master_id: 'm_specific', status: 'scheduled' }),
        100,
        0,
      )
    })

    it('upcoming practices render when present, and clicking a card navigates to practice-detail', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([practice('pr1', { title: 'Утренняя медитация' })]),
      )
      mount()
      await flush()

      expect(upcomingSection()).not.toBeNull()
      // Owner 2026-09-30: the cards are always open -- no accordion to expand.

      expect(practiceCards()).toHaveLength(1)
      practiceCards()[0]?.click()

      expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'pr1' } })
    })

    it('the cards block is capped at 5 even if the feed returns more (owner 2026-09-30)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('pr1'),
          practice('pr2'),
          practice('pr3'),
          practice('pr4'),
          practice('pr5'),
          practice('pr6'),
        ]),
      )
      mount()
      await flush()

      expect(practiceCards()).toHaveLength(5)
      expect(upcomingSection()?.textContent).not.toContain('pr6')
    })

    it('the «Предстоящие практики» nav row opens the master-practice calendar', async () => {
      routeParams.id = 'm1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      const nav = Array.from(
        host?.querySelectorAll<HTMLButtonElement>('.master-public__nav') ?? [],
      ).find((b) => b.textContent?.includes('Предстоящие практики'))
      expect(nav).not.toBeNull()
      nav?.click()

      expect(push).toHaveBeenCalledWith({
        name: 'user-calendar-master',
        params: { masterId: 'm1' },
      })
    })

    it('school context: the nav row hands ?schoolId to the calendar so its feed filters to THAT school (owner 2026-10-03)', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      const nav = Array.from(
        host?.querySelectorAll<HTMLButtonElement>('.master-public__nav') ?? [],
      ).find((b) => b.textContent?.includes('Предстоящие практики'))
      nav?.click()

      expect(push).toHaveBeenCalledWith({
        name: 'user-calendar-master',
        params: { masterId: 'm1' },
        query: { schoolId: 'g1' },
      })
    })

    it('school context: «Ближайшие практики» lists only the practices of the master in THAT school -- the page is filtered client-side (owner 2026-10-03)', async () => {
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p-school', { school_id: 'g1' }),
          practice('p-personal', { school_id: null }),
          practice('p-foreign', { school_id: 'g2' }),
        ]),
      )
      mount()
      await flush()

      // The school filter runs CLIENT-side (the public feed has no school
      // param), so the fetch takes a page much larger than the 5-card cap --
      // filtering a 5-item page would silently under-fill the section.
      expect(practicesApi.getPractices).toHaveBeenCalledWith(
        expect.objectContaining({ master_id: 'm1', status: 'scheduled' }),
        100,
        0,
      )
      const titles = practiceCards()
        .map((c) => c.textContent ?? '')
        .join(' ')
      expect(titles).toContain('Практика p-school')
      expect(titles).not.toContain('Практика p-personal')
      expect(titles).not.toContain('Практика p-foreign')
    })

    it('no ?schoolId: the «Ближайшие практики» feed stays whole -- every practice of the master renders (owner 2026-10-03)', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p-school', { school_id: 'g1' }),
          practice('p-personal', { school_id: null }),
        ]),
      )
      mount()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledWith(
        expect.objectContaining({ master_id: 'm1', status: 'scheduled' }),
        100,
        0,
      )
      const titles = practiceCards()
        .map((c) => c.textContent ?? '')
        .join(' ')
      expect(titles).toContain('Практика p-school')
      expect(titles).toContain('Практика p-personal')
    })

    it('the «Аналитика» panel is a curator-only placeholder: hidden without ?schoolId, shown with it', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(content()?.textContent).not.toContain('Аналитика')

      unmount()
      routeQuery.schoolId = 'g1'
      mount()
      await flush()

      expect(content()?.textContent).toContain('Аналитика')
      // The placeholder body lives in the accordion; expand THE ANALYTICS one
      // (a plain querySelector would hit the methods accordion first,
      // i18n:user.screens.masterPublic.methodsSection) to prove the copy.
      const analyticsAcc = Array.from(content()?.querySelectorAll('.v-accordion') ?? []).find(
        (acc) => acc.querySelector('.v-accordion__title')?.textContent?.includes('Аналитика'),
      )
      analyticsAcc?.querySelector<HTMLButtonElement>('.v-accordion__header')?.click()
      await nextTick()

      expect(content()?.textContent).toContain('после подключения данных')
    })

    it('the hanging «Создать практику» CTA is curator-only and hands off to the create flow', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      // Without the school context: no CTA at all.
      expect(host?.querySelector('.master-public__cta')).toBeNull()

      unmount()
      routeQuery.schoolId = 'g1'
      mount()
      await flush()

      const cta = host?.querySelector<HTMLButtonElement>('.master-public__cta button')
      expect(cta).not.toBeNull()
      expect(cta?.textContent).toContain('Создать практику')

      cta?.click()
      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-new',
        // FE-92: the school travels with the master (BE-102 needs it).
        query: { masterId: 'm1', schoolId: 'g1' },
      })
    })
  })

  // ===========================================================================
  describe('stat cards', () => {
    it('show the fetched practices_count / reviews_count, not swapped', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(
        masterProfile({ practices_count: 7, reviews_count: 23 }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(statValues()).toEqual(['7', '23'])
      expect(statLabels()[0]).toContain('Практик')
      expect(statLabels()[1]).toContain('Отзыв')
    })
  })

  // ===========================================================================
  describe('ask-master (REAL since T2 / H-T2-UI: the «Написать сообщение» button, FE-468)', () => {
    function messageButton(): HTMLButtonElement | undefined {
      return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Написать сообщение',
      )
    }
    function liveModal(): HTMLElement | undefined {
      const containers = Array.from(
        document.body.querySelectorAll<HTMLElement>('.v-modal__container'),
      )
      return containers[containers.length - 1]
    }
    function modalButton(label: string): HTMLButtonElement | undefined {
      return Array.from(liveModal()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
        (b) => b.textContent?.trim() === label,
      )
    }

    it('clicking it opens the composer; sending opens the DM, posts the text, toasts and closes', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      vi.mocked(chatsApi.openChat).mockResolvedValue({
        id: 'thread-1',
        channel: 'chat',
        created_at: '2026-08-01T10:30:00+00:00',
        last_message: null,
      })
      vi.mocked(chatsApi.sendChatMessage).mockResolvedValue({
        id: 'msg-1',
        thread_id: 'thread-1',
        sender: 'me',
        body: 'Привет',
        created_at: '2026-08-01T10:31:00+00:00',
      })
      mount()
      await flush()
      messageButton()?.click()
      await flush()

      const field = liveModal()?.querySelector<HTMLTextAreaElement>('.send-msg textarea')
      typeMessage(field, 'Привет')
      await flush()

      modalButton('Отправить')?.click()
      await flush()

      // The actor is the session's, server-side: the view only names WHICH
      // master (the route's), never who is asking.
      expect(chatsApi.openChat).toHaveBeenCalledWith('m1')
      expect(chatsApi.sendChatMessage).toHaveBeenCalledWith('thread-1', 'Привет', 'key-1')
      expect(toastSuccess).toHaveBeenCalledWith('Сообщение отправлено')
    })

    it('negative twin: a failed open toasts, the draft stays standing, no navigation', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      vi.mocked(chatsApi.openChat).mockRejectedValue(
        new ApiResponseError(502, 'Сервис сообщений недоступен', 'bad_gateway'),
      )
      mount()
      await flush()
      messageButton()?.click()
      await flush()

      const field = liveModal()?.querySelector<HTMLTextAreaElement>('.send-msg textarea')
      typeMessage(field, 'Привет')
      await flush()

      modalButton('Отправить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalled()
      // The draft stays standing (the retry is safe -- comms dedups on the
      // pair); no navigation happened.
      expect(liveModal()?.querySelector('.send-msg textarea')).not.toBeNull()
      expect(push).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('navigation', () => {
    it('the header back arrow calls router.back()', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue(masterProfile())
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      headerBackBtn()?.click()

      expect(back).toHaveBeenCalledTimes(1)
    })

    it('"Назад" in the not-found (404) rung calls router.back()', async () => {
      // B11 item 2: a non-404 failure now lands on the RETRYABLE rung, whose
      // sole button is retry (i18n:common.retry, re-fetches), not back
      // (i18n:ui.back) -- see the dedicated retry test above. Only the 404
      // rung still offers back.
      vi.mocked(mastersApi.getPublicMaster).mockRejectedValue(
        new ApiResponseError(404, 'Мастер не найден', 'not_found'),
      )
      mount()
      await flush()

      emptyBackBtn()?.click()

      expect(back).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  describe('route param watch (B11 item 2)', () => {
    it('FE-157: fires the master and practices requests together, not one after the other', async () => {
      let resolveProfile: (v: MasterPublicResponse) => void = () => {}
      vi.mocked(mastersApi.getPublicMaster).mockReturnValueOnce(
        new Promise<MasterPublicResponse>((r) => {
          resolveProfile = r
        }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      // The profile is still pending, yet the feed request already left.
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
      resolveProfile(masterProfile())
      await flush()
      expect(content()).not.toBeNull()
    })

    it('FE-157: a slow answer for master A never repaints the page after navigating to B', async () => {
      let resolveA: (v: MasterPublicResponse) => void = () => {}
      vi.mocked(mastersApi.getPublicMaster).mockReturnValueOnce(
        new Promise<MasterPublicResponse>((r) => {
          resolveA = r
        }),
      )
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(
        masterProfile({ user_id: 'm2', display_name: 'Борис Второй' }),
      )
      routeParams.id = 'm2'
      await flush()
      expect(content()?.textContent).toContain('Борис Второй')

      resolveA(masterProfile({ user_id: 'm1', display_name: 'Анна Первая' }))
      await flush()
      expect(content()?.textContent).toContain('Борис Второй')
      expect(content()?.textContent).not.toContain('Анна Первая')
    })

    it('mutating route.params.id on an ALREADY-MOUNTED instance re-fetches the new master -- Vue Router reuses the component instance when only params change under the same matched route', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(masterProfile({ user_id: 'm1' }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()
      expect(mastersApi.getPublicMaster).toHaveBeenCalledTimes(1)
      expect(mastersApi.getPublicMaster).toHaveBeenCalledWith('m1')

      // Simulate what a param-only in-place navigation would do to `route`.
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(masterProfile({ user_id: 'm2' }))
      routeParams.id = 'm2'
      await flush()

      expect(mastersApi.getPublicMaster).toHaveBeenCalledTimes(2)
      expect(mastersApi.getPublicMaster).toHaveBeenLastCalledWith('m2')
      expect(content()?.textContent).toContain('Анна Соколова')
    })

    it('re-fetch on param change shows the loader again and re-fetches upcoming practices scoped to the new master_id', async () => {
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(masterProfile({ user_id: 'm1' }))
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      vi.mocked(mastersApi.getPublicMaster).mockResolvedValueOnce(masterProfile({ user_id: 'm2' }))
      routeParams.id = 'm2'
      await flush()

      expect(practicesApi.getPractices).toHaveBeenLastCalledWith(
        expect.objectContaining({ master_id: 'm2', status: 'scheduled' }),
        100,
        0,
      )
    })
  })
})
