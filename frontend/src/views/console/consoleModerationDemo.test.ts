// =============================================================================
// VELO Frontend -- what a demo build adds to moderation (FE-271)
// =============================================================================
//
// The reason filter, the names of both sides and a master's comment and
// attachment; a normal build shows none of them. Real Pinia + Pinia Colada and
// a real memory router; @/api/admin is the mocked boundary, the demo layer
// behind it is real.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, type App, type Component } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsoleModerationView from '@/views/console/ConsoleModerationView.vue'
import MethodChangeEvidence from '@/components/console/demo/MethodChangeEvidence.vue'
import { forgetDemoLookups } from '@/components/console/demo/lookups'
import * as adminApi from '@/api/admin'
import type { MethodChangeWithEvidence } from '@/api/adminModeration'
import type { AdminMethodChangeItem, AdminReportResponse, AdminUserListItem } from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/demo/ReportReasonFilter.vue'
import '@/components/console/requests/moderationDemo'

vi.mock('@/api/admin')
vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return { ...actual, primeMethodTaxonomyCatalog: vi.fn().mockResolvedValue(undefined) }
})
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref } = await import('vue')
  return { useMediaQuery: () => ref(false) }
})
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

const report = (over: Partial<AdminReportResponse>): AdminReportResponse =>
  ({
    id: 'r1',
    reporter_id: 'u_ksenia_0001',
    target_type: 'master',
    target_id: 'u_anna_000002',
    reason: 'abuse, spam — rude in the chat',
    status: 'pending',
    created_at: '2026-12-01T10:00:00Z',
    ...over,
  }) as AdminReportResponse

const R_MASTER = report({})
const R_PRACTICE = report({
  id: 'r2',
  target_type: 'practice',
  target_id: 'p_quiet_000003',
  reason: 'disrupted_practice',
})
const R_GONE = report({
  id: 'r3',
  target_type: 'user',
  target_id: 'u_gone_0000004',
  reason: 'other',
})

const person = (id: string, first: string, last: string): AdminUserListItem =>
  ({ id, first_name: first, last_name: last }) as AdminUserListItem

const request = (id: string, name: string): AdminMethodChangeItem => ({
  user_id: id,
  display_name: name,
  current_methods: [],
  proposed_methods: [],
  comment: null,
  document: null,
  submitted_at: '2026-12-01T10:00:00Z',
})

function paged<T>(rows: T[], limit = 20, offset = 0) {
  return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }
}

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia

function start(component: Component): void {
  pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(component).use(createTestI18n()).use(pinia).use(PiniaColada, coladaOptions)
}

async function mount(url = '/admin/moderation'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/moderation', component: ConsoleModerationView },
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: { render: () => null },
      },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push(url)
  start(RouterView)
  app?.use(router).mount(root as HTMLElement)
}

const testid = (id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null

const rows = (): string[] =>
  Array.from(root?.querySelectorAll('[data-testid="report-row"]') ?? []).map(
    (row) => row.textContent ?? '',
  )

const chip = (label: string): HTMLButtonElement | undefined =>
  Array.from(testid('reason-filter')?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )

beforeEach(() => {
  forgetDemoLookups()
  vi.mocked(adminApi.getReports)
    .mockReset()
    .mockImplementation(async (_status, _type, limit, offset) =>
      paged([R_MASTER, R_PRACTICE, R_GONE], limit, offset),
    )
  vi.mocked(adminApi.getReportById).mockReset().mockResolvedValue(R_PRACTICE)
  vi.mocked(adminApi.getAdminStats).mockReset().mockResolvedValue({
    users_count: 1,
    masters_count: 1,
    practices_count: 1,
    pending_verifications: 0,
    pending_method_changes: 2,
  })
  vi.mocked(adminApi.getUsersList)
    .mockReset()
    .mockImplementation(async (_role, limit, offset) =>
      paged(
        [
          person('u_ksenia_0001', 'Ksenia', 'Morozova'),
          person('u_anna_000002', 'Anna', 'Lebedeva'),
        ],
        limit,
        offset,
      ),
    )
  vi.mocked(adminApi.getAdminPractices)
    .mockReset()
    .mockImplementation(
      async (_scope, limit, offset) =>
        paged([{ id: 'p_quiet_000003', title: 'Quiet hour' }], limit, offset) as Awaited<
          ReturnType<typeof adminApi.getAdminPractices>
        >,
    )
  // `m1` comes with a file, `m3` without one (the demo decides by the id).
  vi.mocked(adminApi.getMethodChangeRequests)
    .mockReset()
    .mockImplementation(async (limit, offset) =>
      paged([request('m1', 'Anna'), request('m3', 'Vera')], limit, offset),
    )
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no reason filter and no names, and reads no list for them', async () => {
    await mount('/admin/moderation?reason=spam')
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(testid('reason-filter')).toBeNull()
    expect(testid('report-reporter')?.textContent).toBe('u_ksenia')
    expect(rows()[0]).not.toContain('Anna')
    expect(adminApi.getUsersList).not.toHaveBeenCalled()
  })

  it('has no panel for the comment of a method request, even if one is sent', async () => {
    const sent: MethodChangeWithEvidence = { ...request('m1', 'Anna'), comment: 'Please add it' }
    vi.mocked(adminApi.getMethodChangeRequests).mockResolvedValue(paged([sent]))
    await mount('/admin/moderation?tab=methods')
    await vi.waitFor(() => expect(testid('method-request')).not.toBeNull())
    // A lazy panel would have arrived by now.
    await vi.dynamicImportSettled()
    expect(testid('method-evidence')).toBeNull()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('titles complaints by the name of what they are about', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[0]).toContain('Anna Lebedeva')
    expect(rows()[1]).toContain('Quiet hour')
    expect(testid('report-reporter')?.textContent).toBe('Ksenia Morozova')
    expect(testid('report-target')?.textContent?.trim()).toBe('Anna Lebedeva')
    await vi.waitFor(() => expect(testid('reason-demo-badge')).not.toBeNull())
  })

  it('keeps the id of a side that is not found', async () => {
    await mount('/admin/moderation?id=r3')
    await vi.waitFor(() => expect(testid('report-target')?.textContent?.trim()).toBe('u_gone_0'))
  })

  it('does not read the practices when no complaint is about one', async () => {
    vi.mocked(adminApi.getReports).mockImplementation(async (_s, _t, limit, offset) =>
      paged([R_MASTER], limit, offset),
    )
    await mount()
    await vi.waitFor(() => expect(rows()[0]).toContain('Anna Lebedeva'))
    expect(adminApi.getAdminPractices).not.toHaveBeenCalled()
  })

  it('names a complaint opened by a link and not in the list', async () => {
    vi.mocked(adminApi.getReports).mockImplementation(async (_s, _t, limit, offset) =>
      paged([R_MASTER], limit, offset),
    )
    await mount('/admin/moderation?id=r2')
    await vi.waitFor(() => expect(testid('report-target')?.textContent?.trim()).toBe('Quiet hour'))
  })

  it('narrows by a reason, lets go of the open complaint and says when none is left', async () => {
    await mount('/admin/moderation?id=r3')
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const spam = await vi.waitFor(() => {
      const found = chip('Спам или реклама')
      expect(found).toBeDefined()
      return found as HTMLButtonElement
    })
    spam.click()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toContain('Anna Lebedeva')
    expect(router.currentRoute.value.query).toEqual({ reason: 'spam' })

    chip('Мошенничество')?.click()
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))

    chip('Все причины')?.click()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('keeps the names when a return to the app asks again', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()[0]).toContain('Anna Lebedeva'))
    vi.mocked(adminApi.getReports).mockImplementation(async (_s, _t, limit, offset) =>
      paged([R_PRACTICE], limit, offset),
    )
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.reportsAll() })
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toContain('Quiet hour')
  })

  it('does not read the users and the practices again for names it holds', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()[1]).toContain('Quiet hour'))
    const users = vi.mocked(adminApi.getUsersList).mock.calls.length
    const practices = vi.mocked(adminApi.getAdminPractices).mock.calls.length
    const reports = vi.mocked(adminApi.getReports).mock.calls.length

    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.reportsAll() })
    expect(vi.mocked(adminApi.getReports).mock.calls.length).toBeGreaterThan(reports)
    expect(adminApi.getUsersList).toHaveBeenCalledTimes(users)
    expect(adminApi.getAdminPractices).toHaveBeenCalledTimes(practices)
    expect(rows()[0]).toContain('Anna Lebedeva')
  })

  it('asks the server for its own page while no reason is chosen', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    const limits = vi.mocked(adminApi.getReports).mock.calls.map((call) => call[2])
    expect(limits).not.toContain(100)
  })

  it('reads no names for a list without complaints', async () => {
    vi.mocked(adminApi.getReports).mockResolvedValue(paged([]))
    await mount()
    await vi.waitFor(() => expect(root?.textContent).toContain('Новых жалоб нет'))
    expect(adminApi.getUsersList).not.toHaveBeenCalled()
  })

  it('shows the comment of a method request, and the file where there is one', async () => {
    await mount('/admin/moderation?tab=methods')
    await vi.waitFor(() =>
      expect(root?.querySelectorAll('[data-testid="method-evidence"]')).toHaveLength(2),
    )
    const files = root?.querySelectorAll('[data-testid="method-attachment"]')
    expect(files).toHaveLength(1)
    expect(files?.[0]?.textContent).toContain('certificate.pdf')
    expect(files?.[0]?.textContent).toContain('1,2 МБ')
    expect(testid('evidence-demo-badge')).not.toBeNull()
  })
})

describe('MethodChangeEvidence', () => {
  function show(item: Partial<MethodChangeWithEvidence>): void {
    start({
      render: () => h(MethodChangeEvidence, { item: { ...request('m1', 'Anna'), ...item } }),
    })
    app?.mount(root as HTMLElement)
  }

  const file = (url: string | null) => ({ file_name: 'a.pdf', size_bytes: 1024, url })

  it('links the file only by an https address', () => {
    show({ attachment: file('https://files.example.org/a.pdf') })
    expect(root?.querySelector('a')?.getAttribute('href')).toBe('https://files.example.org/a.pdf')
    app?.unmount()
    root?.remove()

    show({ attachment: file('javascript:alert(1)') })
    expect(root?.querySelector('a')).toBeNull()
    expect(testid('method-attachment')?.textContent).toContain('a.pdf')
  })

  it('heads the comment only where there is one', () => {
    show({ comment: null, attachment: file(null) })
    expect(testid('method-attachment')).not.toBeNull()
    expect(root?.querySelector('h3')).toBeNull()
    app?.unmount()
    root?.remove()

    show({ comment: 'Please add it', attachment: null })
    expect(root?.querySelector('h3')?.textContent).toBe('Комментарий мастера')
  })

  it('draws nothing for a request with neither a comment nor a file', () => {
    show({ comment: null, attachment: null })
    expect(testid('method-evidence')).toBeNull()
  })
})
