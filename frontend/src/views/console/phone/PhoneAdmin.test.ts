// =============================================================================
// VELO Frontend -- the admin on a phone (FE-450)
// =============================================================================
//
// What the phone admin decides that the web console does not: which console
// address it works and which is a computer's, what its home offers, what a
// master's card can do there, and what stays off a phone (the catalog's order,
// the closed tickets and the statistics). The parts it shares with the console
// (the verdict, the revoke, the queues' actions) have their own tests.
//
// Real Pinia + Pinia Colada and a real memory router; the API modules are the
// mocked boundary.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import PhoneAdmin from '@/views/console/phone/PhoneAdmin.vue'
import * as adminApi from '@/api/admin'
import { NO_MASTER_FILTERS } from '@/api/adminListFilters'
import * as supportApi from '@/api/support'
import * as taxonomyApi from '@/api/taxonomy'
import * as kindsApi from '@/api/serviceKinds'
import * as topicsApi from '@/api/topics'
import type { AdminMasterDetail } from '@/api/admin'
import { loadMyAdminAccess } from '@/composables/queries/admin'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/admin')
vi.mock('@/api/adminAccess')
vi.mock('@/api/taxonomy')
vi.mock('@/api/serviceKinds')
vi.mock('@/api/topics')
// The profile form reads the instance's settings (BE-393): no answer, the start values hold.
vi.mock('@/api/settings', () => ({ getAppSettings: () => new Promise(() => {}) }))
vi.mock('@/api/support', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/support')>()),
  listAdminTickets: vi.fn(),
  getSupportTabCounts: vi.fn(),
  getAdminTicket: vi.fn(),
  getAdminSupportMessages: vi.fn(),
}))

const share = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const env = vi.hoisted(() => ({ canShare: true }))
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return {
    ...actual,
    platform: { ...actual.platform, canShare: () => env.canShare, share },
  }
})
vi.mock('@/composables/useMediaQuery', () => ({ useMediaQuery: () => ref(false) }))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

let app: App | null = null
let root: HTMLElement | null = null
let router: Router

function master(overrides: Partial<AdminMasterDetail> = {}): AdminMasterDetail {
  return {
    id: 'm1',
    display_name: 'Ira',
    account_name: 'Ira',
    telegram_id: 7,
    account_email: null,
    avatar_url: null,
    master_status: 'pending',
    methods: [],
    documents: [],
    topic_ids: [],
    ...overrides,
  } as AdminMasterDetail
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 6; i++) await nextTick()
}

async function mount(path: string, beforeMount?: () => Promise<unknown>): Promise<void> {
  const screen = { render: () => h(PhoneAdmin) }
  const names = [
    'dashboard',
    'masters',
    'moderation',
    'support',
    'catalog',
    'finance',
    'users',
  ] as const
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...names.map((key) => ({
        path: `/admin/${key}`,
        name: `console-${key}`,
        component: screen,
      })),
      { path: '/admin/masters/:id', name: 'console-masters-detail', component: screen },
      { path: '/user/dashboard', name: 'user-dashboard', component: screen },
    ],
  })
  await router.push(path)
  const pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ render: () => h(RouterView) })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  if (beforeMount) await app.runWithContext(beforeMount)
  app.mount(root)
  await flush()
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
}

beforeEach(() => {
  env.canShare = true
  share.mockClear()
  toastError.mockReset()
  vi.mocked(adminApi.getAdminStats).mockReset().mockResolvedValue({
    users_count: 1,
    masters_count: 1,
    practices_count: 1,
    pending_verifications: 2,
    pending_method_changes: 1,
  })
  vi.mocked(adminApi.getReports)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 })
  vi.mocked(adminApi.getAdminWithdrawals).mockReset()
  vi.mocked(adminApi.getMastersList)
    .mockReset()
    .mockResolvedValue({ items: [master()], total: 1, limit: 20, offset: 0 })
  vi.mocked(adminApi.getMastersCounts)
    .mockReset()
    .mockResolvedValue({ all: 1, pending: 1, verified: 0, rejected: 0 })
  vi.mocked(adminApi.getMasterById).mockReset().mockResolvedValue(master())
  vi.mocked(adminApi.getMethodChangeRequests)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
  vi.mocked(adminApi.inviteMaster)
    .mockReset()
    .mockResolvedValue({
      invite_link: 'https://t.me/bot?startapp=master_onboarding__x',
      issued_at: '2026-12-15T09:00:00Z',
    } as never)
  vi.mocked(supportApi.getSupportTabCounts)
    .mockReset()
    .mockResolvedValue({ open: 3, mine: 0, resolved: 0, rejected: 0, spam: 0 } as never)
  vi.mocked(supportApi.listAdminTickets)
    .mockReset()
    .mockResolvedValue({ tickets: [], next_cursor: null } as never)
  vi.mocked(supportApi.getAdminTicket)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(taxonomyApi.getFullTaxonomy)
    .mockReset()
    .mockResolvedValue({
      directions: [
        {
          id: 'd1',
          value: 'yoga',
          label: 'Yoga',
          display_order: 1,
          is_active: true,
          styles: [{ id: 's1', value: 'hatha', label: 'Hatha', display_order: 1, is_active: true }],
        },
      ],
    } as never)
  vi.mocked(topicsApi.getAdminTopics)
    .mockReset()
    .mockResolvedValue({
      topics: [{ id: 't1', label: 'Тревога', display_order: 1, is_active: true }],
    })
  vi.mocked(kindsApi.getAdminServiceKinds)
    .mockReset()
    .mockResolvedValue({
      service_kinds: [
        {
          id: 'k1',
          label: 'Webinar',
          display_order: 1,
          billed_per_event: true,
          is_active: true,
        },
      ],
    } as never)
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  document.body.innerHTML = ''
  window.history.replaceState(null, '')
  vi.unstubAllGlobals()
})

describe('the admin on a phone: its home', () => {
  it('shows the three queues of a phone, and asks for no other', async () => {
    await mount('/admin/dashboard')

    expect(byTestId('attention-verifications')?.textContent).toContain('2')
    expect(byTestId('attention-methods')?.textContent).toContain('1')
    expect(byTestId('attention-tickets')?.textContent).toContain('3')
    expect(byTestId('attention-complaints')).toBeNull()
    expect(byTestId('attention-payouts')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })

  it('tells of failing counters once and asks again on Retry', async () => {
    vi.mocked(adminApi.getAdminStats).mockRejectedValue(new Error('down'))
    await mount('/admin/dashboard')
    expect(toastError).toHaveBeenCalledTimes(1)
    vi.mocked(adminApi.getAdminStats).mockClear()

    byTestId('phone-counters-retry')?.click()
    await flush()

    expect(adminApi.getAdminStats).toHaveBeenCalledTimes(1)
  })

  it('offers no module the admin role may not open', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ support: 'none', masters: 'view' })

    await mount('/admin/dashboard', () => loadMyAdminAccess().then(() => roleLevelsReceived()))

    expect(byTestId('phone-section-masters')).not.toBeNull()
    expect(byTestId('phone-section-support')).toBeNull()
    expect(byTestId('phone-invite')).toBeNull()
    expect(byTestId('attention-tickets')).toBeNull()
  })

  it('invites a master and sends the link on', async () => {
    await mount('/admin/dashboard')

    byTestId('phone-invite')?.click()
    await flush()
    buttonByText('Создать ссылку')?.click()
    await flush()
    byTestId('master-invite-share')?.click()
    await flush()

    expect(share).toHaveBeenCalledWith(
      'https://t.me/bot?startapp=master_onboarding__x',
      'Приглашение стать мастером',
    )
  })

  it('tells of a share sheet that would not open', async () => {
    share.mockRejectedValueOnce(new Error('denied'))
    await mount('/admin/dashboard')

    byTestId('phone-invite')?.click()
    await flush()
    buttonByText('Создать ссылку')?.click()
    await flush()
    byTestId('master-invite-share')?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось поделиться ссылкой')
  })

  it('offers no share where the device has none', async () => {
    env.canShare = false
    await mount('/admin/dashboard')

    byTestId('phone-invite')?.click()
    await flush()
    buttonByText('Создать ссылку')?.click()
    await flush()

    expect(byTestId('master-invite-link')).not.toBeNull()
    expect(byTestId('master-invite-share')).toBeNull()
  })
})

describe('the admin on a phone: what it works and what is a computer’s', () => {
  it.each([
    ['/admin/finance', 'phone-elsewhere'],
    ['/admin/users', 'phone-elsewhere'],
    ['/admin/moderation', 'phone-elsewhere'],
    ['/admin/moderation?tab=complaints', 'phone-elsewhere'],
    ['/admin/moderation?tab=methods', 'phone-methods'],
    ['/admin/masters', 'phone-masters'],
    ['/admin/masters/m1', 'phone-master'],
    ['/admin/support', 'phone-support'],
    ['/admin/catalog', 'phone-catalog'],
  ])('%s shows %s', async (path, shown) => {
    await mount(path)

    expect(byTestId(shown)).not.toBeNull()
  })

  it('names the section that is a computer’s and leads back home', async () => {
    await mount('/admin/finance')
    expect(byTestId('phone-elsewhere')?.querySelector('h1')?.textContent?.trim()).toBe('Финансы')

    byTestId('phone-back')?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-dashboard'))
  })
})

describe('the admin on a phone: masters', () => {
  it('opens a master from the list', async () => {
    await mount('/admin/masters?tab=pending')

    byTestId('phone-master-row')?.click()
    await flush()

    expect(router.currentRoute.value.name).toBe('console-masters-detail')
    expect(adminApi.getMastersList).toHaveBeenCalledWith('pending', 20, 0, NO_MASTER_FILTERS)
    expect(byTestId('phone-master')).not.toBeNull()
  })

  it('steps back in history, so the list keeps its tab', async () => {
    await mount('/admin/masters?tab=pending')
    byTestId('phone-master-row')?.click()
    await flush()
    // What the web history writes on a push; the memory history does not.
    window.history.replaceState({ back: '/admin/masters?tab=pending' }, '')

    byTestId('phone-back')?.click()
    await flush()

    expect(router.currentRoute.value.query.tab).toBe('pending')
  })

  it('gives a role that only views Masters no verdict', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ masters: 'view' })

    await mount('/admin/masters/m1', () => loadMyAdminAccess().then(() => roleLevelsReceived()))

    expect(byTestId('phone-master')).not.toBeNull()
    expect(byTestId('master-review-card')).toBeNull()
  })

  it('decides a pending application, with no revoke', async () => {
    await mount('/admin/masters/m1')

    expect(byTestId('master-review-card')).not.toBeNull()
    expect(byTestId('master-revoke-card')).toBeNull()
  })

  it('shows the topics of a master without an editor', async () => {
    vi.mocked(adminApi.getMasterById).mockResolvedValue(master({ topic_ids: ['t1'] }))

    await mount('/admin/masters/m1')

    const card = byTestId('master-topics')
    expect(card?.textContent).toContain('Тревога')
    expect(card?.querySelector('button')).toBeNull()
  })

  it('revokes a verified master, without the school right', async () => {
    vi.mocked(adminApi.getMasterById).mockResolvedValue(master({ master_status: 'verified' }))

    await mount('/admin/masters/m1')

    expect(byTestId('master-revoke-card')).not.toBeNull()
    expect(byTestId('master-rights-card')).toBeNull()
    expect(byTestId('master-review-card')).toBeNull()
  })

  it('keeps a card on screen through a failed refresh and says so', async () => {
    await mount('/admin/masters/m1')
    vi.mocked(adminApi.getMasterById).mockRejectedValue(new Error('down'))

    // The refetch's own promise rejects with the failed request.
    await useQueryCache()
      .invalidateQueries({ key: adminKeys.master('m1') })
      .catch(() => undefined)
    await flush()

    expect(byTestId('master-review-card')).not.toBeNull()
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

describe('the admin on a phone: support', () => {
  it('lists the open tickets and mine, no closed ones and no statistics', async () => {
    await mount('/admin/support')

    const tabs = [...(byTestId('phone-support')?.querySelectorAll('button') ?? [])]
      .map((b) => b.textContent?.trim() ?? '')
      .filter((text) => /^(Открытые|Мои|Закрытые|Статистика)/.test(text))
    expect(tabs).toHaveLength(2)
  })

  it('returns from a ticket to the list with the header’s back', async () => {
    await mount('/admin/support?ticket=t1')
    expect(byTestId('tickets-list')).toBeNull()
    expect(byTestId('tickets-back')).toBeNull()

    byTestId('phone-back')?.click()
    await flush()

    expect(router.currentRoute.value.query.ticket).toBeUndefined()
    expect(router.currentRoute.value.name).toBe('console-support')
    expect(byTestId('tickets-list')).not.toBeNull()
  })
})

describe('the admin on a phone: catalog', () => {
  const columns = (): string[] =>
    [...document.querySelectorAll('[role="columnheader"]')].map((c) => (c.textContent ?? '').trim())

  it('has no order field for a direction and no order column for its styles', async () => {
    await mount('/admin/catalog')

    expect(byTestId('direction-save')).not.toBeNull()
    expect(byTestId('phone-catalog')?.querySelector('input[type="number"]')).toBeNull()
    expect(columns()).toEqual(['Стиль', 'Виден', 'Действия'])
  })

  it('shows the billing of a service kind under its name, with no order', async () => {
    await mount('/admin/catalog?tab=service-kinds')

    expect(columns()).toEqual(['Название', 'Включён', 'Действия'])
    expect(document.body.textContent).toContain('За мероприятие')

    document.querySelector<HTMLElement>('[aria-label="Изменить вид услуги Webinar"]')?.click()
    await flush()

    expect(byTestId('phone-catalog')?.querySelector('input[type="number"]')).toBeNull()
    expect(byTestId('phone-catalog')?.querySelector('[role="checkbox"]')).not.toBeNull()
  })

  it('edits a topic by name only, with no order', async () => {
    await mount('/admin/catalog?tab=topics')

    expect(columns()).toEqual(['Тема', 'Видна', 'Действия'])

    document.querySelector<HTMLElement>('[aria-label="Изменить тему Тревога"]')?.click()
    await flush()

    expect(byTestId('phone-catalog')?.querySelector('input[type="number"]')).toBeNull()
    expect(byTestId('phone-catalog')?.querySelector('input')).not.toBeNull()
  })
})
