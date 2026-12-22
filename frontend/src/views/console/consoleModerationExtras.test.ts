// =============================================================================
// VELO Frontend -- the reason filter, the comment and the file of moderation (FE-271)
// =============================================================================
//
// The reason filter of the complaints (BE-227), the names of both sides and a
// master's comment (BE-258); the attached file, which only a demo build has. Real
// Pinia + Pinia Colada and a real memory router; @/api/admin is the mocked
// boundary, the demo layer behind it is real.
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
import MethodChangeEvidence from '@/components/console/requests/MethodChangeEvidence.vue'
import * as adminApi from '@/api/admin'
import type { MethodChangeWithFile } from '@/api/adminModeration'
import type { AdminMethodChangeItem, AdminReportResponse } from '@/api/types'
// The lazy piece of a demo build, loaded up front: a wait must not include its
// first transform.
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
    reporter_name: 'Ksenia Morozova',
    target_name: 'Anna Lebedeva',
    ...over,
  }) as AdminReportResponse

const R_MASTER = report({})
const R_PRACTICE = report({
  id: 'r2',
  target_type: 'practice',
  target_id: 'p_quiet_000003',
  reason: 'disrupted_practice',
  target_name: 'Quiet hour',
})
const R_GONE = report({
  id: 'r3',
  target_type: 'user',
  target_id: 'u_gone_0000004',
  reason: 'other',
  target_name: null,
})

const request = (
  id: string,
  name: string,
  comment: string | null = null,
): AdminMethodChangeItem => ({
  user_id: id,
  display_name: name,
  current_methods: [],
  proposed_methods: [],
  comment,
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
  // `m1` comes with a file, `m3` without one (the demo decides by the id).
  vi.mocked(adminApi.getMethodChangeRequests)
    .mockReset()
    .mockImplementation(async (limit, offset) =>
      paged([request('m1', 'Anna', 'I finished the course'), request('m3', 'Vera')], limit, offset),
    )
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.unstubAllGlobals()
})

describe('the complaints', () => {
  it('are titled by the name of what they are about, and name who sent them', async () => {
    await mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[0]).toContain('Anna Lebedeva')
    expect(rows()[1]).toContain('Quiet hour')
    expect(testid('report-reporter')?.textContent).toBe('Ksenia Morozova')
    expect(testid('report-target')?.textContent?.trim()).toBe('Anna Lebedeva')
  })

  it('show the start of the id of a target that is gone', async () => {
    await mount('/admin/moderation?id=r3')
    await vi.waitFor(() => expect(testid('report-target')?.textContent?.trim()).toBe('u_gone_0'))
  })

  it('ask the server for one reason, let go of the open one and say when none is left', async () => {
    await mount('/admin/moderation?id=r3')
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(adminApi.getReports).toHaveBeenCalledWith('pending', undefined, 20, 0, undefined)

    vi.mocked(adminApi.getReports).mockResolvedValue(paged([R_MASTER]))
    chip('Спам или реклама')?.click()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(adminApi.getReports).toHaveBeenLastCalledWith('pending', undefined, 20, 0, 'spam')
    expect(router.currentRoute.value.query).toEqual({ reason: 'spam' })

    vi.mocked(adminApi.getReports).mockResolvedValue(paged([]))
    chip('Мошенничество')?.click()
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))

    vi.mocked(adminApi.getReports).mockResolvedValue(paged([R_MASTER, R_PRACTICE, R_GONE]))
    chip('Все причины')?.click()
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('stay under the reason when a return to the app asks again', async () => {
    await mount('/admin/moderation?reason=abuse')
    await vi.waitFor(() => expect(rows()).toHaveLength(3))
    vi.mocked(adminApi.getReports).mockResolvedValue(paged([R_PRACTICE]))

    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.reportsAll() })

    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]).toContain('Quiet hour')
    expect(adminApi.getReports).toHaveBeenLastCalledWith('pending', undefined, 20, 0, 'abuse')
  })
})

describe('the method requests', () => {
  const evidence = () => Array.from(root?.querySelectorAll('[data-testid="method-evidence"]') ?? [])

  it("show the master's comment, and no file in a normal build", async () => {
    await mount('/admin/moderation?tab=methods')
    await vi.waitFor(() => expect(evidence()).toHaveLength(1))
    expect(evidence()[0]?.textContent).toContain('I finished the course')
    expect(testid('method-attachment')).toBeNull()
    expect(testid('evidence-demo-badge')).toBeNull()
  })

  it('show an invented file in a demo build, marked as one', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    await mount('/admin/moderation?tab=methods')
    await vi.waitFor(() => expect(testid('method-attachment')).not.toBeNull())
    const files = root?.querySelectorAll('[data-testid="method-attachment"]')
    expect(files).toHaveLength(1)
    expect(files?.[0]?.textContent).toContain('certificate.pdf')
    expect(files?.[0]?.textContent).toContain('1,2 МБ')
    expect(files?.[0]?.querySelector('[data-testid="evidence-demo-badge"]')).not.toBeNull()
  })
})

describe('MethodChangeEvidence', () => {
  function show(item: Partial<MethodChangeWithFile>): void {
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
