// =============================================================================
// VELO Frontend -- ConsoleMasterDetailView tests (FE-262, slice 1)
// =============================================================================
//
// The web master card decides whether a master may work on the platform, so
// the tests follow the consequence: the verdict (verify with the promote
// pause, reject with a reason), the rights and the revoke of a verified
// master, then the profile editor (one path for eight fields, one for the
// directions), then the load states. Real Pinia + Pinia Colada and a real
// router; @/api/admin is the mocked boundary. The method picker and the
// approval read the server catalog (FE-374), mocked below: a label outside it
// reads as a custom method. The figures of the month on an admitted master's
// card read @/api/financeReports (FE-369), mocked as well. The practices of the
// master are a tab of their own, read by the master's id (BE-254).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { adminKeys } from '@/composables/queries/adminKeys'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleMasterDetailView from '@/views/console/people/ConsoleMasterDetailView.vue'
// Named for src/colada-refresh.test.ts: its background refetch is tested below.
import '@/components/console/people/MasterPracticesTab.vue'
import * as adminApi from '@/api/admin'
import * as accessApi from '@/api/adminAccess'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import * as taxonomyApi from '@/api/taxonomy'
import { ensureTaxonomyKnown } from '@/utils/methodTaxonomy'
import { TEST_CATALOG } from '@/utils/taxonomy.test.fixture'
import { useAuthStore } from '@/stores/auth'
import * as pricesApi from '@/api/financePrices'
import * as reportsApi from '@/api/financeReports'
import type { AdminPracticeListItem, MasterMonthAccrual } from '@/api/types'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import * as topicsApi from '@/api/topics'
import type { AdminTopic } from '@/api/topics'
import { ApiResponseError } from '@/api/client'
import { setLocale } from '@/locales'
import { CONSOLE_NARROW_QUERY } from '@/utils/console/layout'
import type { AdminMasterDetail, RevokeMasterAdvisory } from '@/api/admin'

vi.mock('@/api/admin')

// The instance options: the payout balance is the payments option's.
const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'payments' ? options.payments : true),
}))
vi.mock('@/api/taxonomy')
// The education documents card asks whether the instance wants them (FE-406): no answer.
vi.mock('@/api/adminSettings', () => ({ getAdminSettings: () => new Promise(() => {}) }))
// The profile form reads the instance's settings (BE-393): no answer, the start values hold.
vi.mock('@/api/settings', () => ({ getAppSettings: () => new Promise(() => {}) }))
// The real function, watched: one test makes the catalog unreadable.
vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return { ...actual, ensureTaxonomyKnown: vi.fn(actual.ensureTaxonomyKnown) }
})
vi.mock('@/api/financePrices')
// Only the request: the rate states are the module's own words.
vi.mock('@/api/financeReports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/financeReports')>()),
  getMasterMonthAccrual: vi.fn(),
}))
vi.mock('@/api/topics')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function master(overrides: Partial<AdminMasterDetail> = {}): AdminMasterDetail {
  return {
    id: 'm1',
    telegram_id: 1,
    first_name: 'Anna',
    last_name: 'Lebedeva',
    avatar_url: null,
    role: 'master',
    is_active: true,
    telegram_username: null,
    school_names: [],
    master_status: 'pending',
    methods: ['Медитация'], // a bare direction of the catalog
    practices_count: 3,
    students_count: 40,
    schools_count: 0,
    available_cents: 0,
    can_create_schools: false,
    experience_years: 5,
    bio: 'Practising for five years',
    display_name: 'Anna L',
    email: 'anna@example.com',
    phone: '+491512345678',
    languages: [],
    documents: [],
    topic_ids: [],
    gender: null,
    ...overrides,
  }
}

/** One master's month as the server answers it. */
function month(overrides: Partial<MasterMonthAccrual> = {}): MasterMonthAccrual {
  return {
    master_id: 'm1',
    month: '2026-12',
    currency: 'EUR',
    sessions: 12,
    sessions_change: 3,
    attended: 10,
    late_cancel_and_no_show: 2,
    events: 0,
    rate_state: 'single',
    rate_cents: 150000,
    accrued_cents: 1800000,
    ...overrides,
  }
}

function advisory(overrides: Partial<RevokeMasterAdvisory> = {}): RevokeMasterAdvisory {
  return {
    scheduled_or_live_practices: 0,
    available_cents: 0,
    frozen_cents: 0,
    pending_withdrawals: 0,
    has_warnings: false,
    ...overrides,
  }
}

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia

// The server's copy of the master: a write changes it, and the refetch after
// the write reads it back (as in production), so a test that only mocked the
// write would see the old value return.
let server: AdminMasterDetail

function serve(m: AdminMasterDetail): void {
  server = m
  vi.mocked(adminApi.getMasterById).mockImplementation(async () => ({ ...server }))
}

function change(patch: Partial<AdminMasterDetail>): void {
  server = { ...server, ...patch }
}

async function mount(expectCard = true, query = ''): Promise<HTMLElement> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: ConsoleMasterDetailView,
      },
      { path: '/admin/masters', name: 'console-masters', component: { render: () => null } },
      {
        path: '/admin/masters/:id/practice-new',
        name: 'console-masters-new-practice',
        component: { render: () => null },
      },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push(`/admin/masters/m1${query}`)
  pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ template: '<RouterView />' })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  app.mount(root)
  if (expectCard) await vi.waitFor(() => expect(row('Почта')).toBeDefined())
  return root
}

/** The profile row captioned `label`. */
function row(label: string): HTMLElement | undefined {
  return Array.from(
    root?.querySelectorAll<HTMLElement>('[data-testid="console-field-row"]') ?? [],
  ).find((r) => r.querySelector('.field-row__label')?.textContent?.trim() === label)
}

function inside(scope: ParentNode | undefined, text: string): HTMLButtonElement | undefined {
  return Array.from(scope?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === text,
  )
}

function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay')
}

function setValue(
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
): void {
  if (!el) throw new Error('no field to fill')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

beforeEach(() => {
  options.payments = true
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(adminApi.getMasterById).mockReset()
  serve(master())
  vi.mocked(adminApi.verifyMaster).mockReset()
  vi.mocked(adminApi.rejectMaster).mockReset()
  vi.mocked(adminApi.editMasterProfile).mockReset()
  vi.mocked(adminApi.editMasterMethods).mockReset()
  vi.mocked(adminApi.setMasterSchoolRight).mockReset()
  vi.mocked(adminApi.getRevokePreview).mockReset().mockResolvedValue(advisory())
  vi.mocked(adminApi.revokeMaster).mockReset()
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockResolvedValue(TEST_CATALOG)
  // No topics: an instance without them has no topics card.
  vi.mocked(topicsApi.getAdminTopics).mockReset().mockResolvedValue({ topics: [] })
  vi.mocked(reportsApi.getMasterMonthAccrual).mockReset().mockResolvedValue(month())
  vi.mocked(adminApi.getAdminPracticesCounts)
    .mockReset()
    .mockResolvedValue({ all: 0, upcoming: 0, past: 0, draft: 0 })
})

afterEach(async () => {
  app?.unmount()
  root?.remove()
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
  app = null
  root = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await setLocale('ru')
})

describe('ConsoleMasterDetailView: the methods of the card', () => {
  it('words a single method the seed names in the live locale, though no catalog row holds it (FE-275)', async () => {
    // The catalog (beforeEach) has no "Therapy", so it surfaces as the custom
    // variant -- in the header chips and the readonly picker.
    serve(master({ methods: ['Терапия'] }))
    await setLocale('uk')
    await mount(false)

    await vi.waitFor(() =>
      expect(root?.querySelector('.profile-form__picker')?.textContent).toContain('Терапія'),
    )
    expect(root?.textContent).not.toContain('Терапия')
  })
})

describe('ConsoleMasterDetailView: the counters of the card', () => {
  it('shows the payout balance, and drops it on an instance without payments', async () => {
    await mount()
    expect(root?.textContent).toContain('К выводу')

    app?.unmount()
    root?.remove()
    options.payments = false
    await mount()
    expect(root?.textContent).not.toContain('К выводу')
  })
})

describe('ConsoleMasterDetailView: the verdict on a pending application', () => {
  it('verifies at once and leaves for the queue when no method is outside the catalog', async () => {
    vi.mocked(adminApi.verifyMaster).mockResolvedValue({ user_id: 'm1', status: 'verified' })
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()

    await vi.waitFor(() =>
      expect(adminApi.verifyMaster).toHaveBeenCalledWith('m1', undefined, undefined, false),
    )
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-masters'))
    expect(router.currentRoute.value.query).toEqual({ tab: 'pending' })
    expect(dialog()).toBeNull()
  })

  it('without the catalog nothing is verified, and the admin is told why (FE-374)', async () => {
    vi.mocked(ensureTaxonomyKnown).mockResolvedValueOnce(false)
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()

    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Не удалось загрузить справочник направлений. Повторите попытку.',
      ),
    )
    expect(adminApi.verifyMaster).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
  })

  it('grants the school right with the verdict only when the tick is set', async () => {
    vi.mocked(adminApi.verifyMaster).mockResolvedValue({ user_id: 'm1', status: 'verified' })
    await mount()

    root
      ?.querySelector<HTMLButtonElement>('[data-testid="master-review-card"] [role="checkbox"]')
      ?.click()
    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()

    await vi.waitFor(() =>
      expect(adminApi.verifyMaster).toHaveBeenCalledWith('m1', undefined, undefined, true),
    )
  })

  it('pauses on a custom method; "This master only" still verifies, scoped to the master', async () => {
    serve(master({ methods: ['Нестандартный метод'] }))
    vi.mocked(adminApi.verifyMaster).mockResolvedValue({ user_id: 'm1', status: 'verified' })
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Нестандартный метод'))
    expect(adminApi.verifyMaster).not.toHaveBeenCalled()

    inside(dialog() ?? undefined, 'Только этому мастеру')?.click()

    await vi.waitFor(() =>
      expect(adminApi.verifyMaster).toHaveBeenCalledWith(
        'm1',
        undefined,
        ['Нестандартный метод'],
        false,
      ),
    )
  })

  it('"Add to catalog" verifies and promotes the custom method', async () => {
    serve(master({ methods: ['Нестандартный метод'] }))
    vi.mocked(adminApi.verifyMaster).mockResolvedValue({ user_id: 'm1', status: 'verified' })
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    inside(dialog() ?? undefined, 'Добавить в каталог')?.click()

    await vi.waitFor(() =>
      expect(adminApi.verifyMaster).toHaveBeenCalledWith(
        'm1',
        ['Нестандартный метод'],
        undefined,
        false,
      ),
    )
  })

  it('tells a failed verification and stays on the card', async () => {
    vi.mocked(adminApi.verifyMaster).mockRejectedValue(new Error('500'))
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Одобрить',
    )?.click()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(router.currentRoute.value.name).toBe('console-masters-detail')
  })

  it('will not reject without a reason; with one it rejects and leaves for the queue', async () => {
    vi.mocked(adminApi.rejectMaster).mockResolvedValue({ user_id: 'm1', status: 'rejected' })
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Отклонить',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())

    inside(dialog() ?? undefined, 'Отклонить заявку')?.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('Укажите причину отказа'))
    expect(adminApi.rejectMaster).not.toHaveBeenCalled()

    setValue(dialog()?.querySelector('textarea'), '  Documents are missing  ')
    inside(dialog() ?? undefined, 'Отклонить заявку')?.click()

    await vi.waitFor(() =>
      expect(adminApi.rejectMaster).toHaveBeenCalledWith('m1', 'Documents are missing'),
    )
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-masters'))
  })
})

describe('ConsoleMasterDetailView: the verdict dialogs and their failures', () => {
  it('closes the reject dialog on Cancel without a request', async () => {
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Отклонить',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    inside(dialog() ?? undefined, 'Отмена')?.click()

    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(adminApi.rejectMaster).not.toHaveBeenCalled()
  })

  it('tells a failed rejection and keeps the dialog with the reason typed', async () => {
    vi.mocked(adminApi.rejectMaster).mockRejectedValue(new Error('500'))
    await mount()

    inside(
      root?.querySelector('[data-testid="master-review-card"]') ?? undefined,
      'Отклонить',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    setValue(dialog()?.querySelector('textarea'), 'Documents are missing')
    inside(dialog() ?? undefined, 'Отклонить заявку')?.click()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(dialog()).not.toBeNull()
    expect(router.currentRoute.value.name).toBe('console-masters-detail')
  })
})

describe('ConsoleMasterDetailView: a verified master', () => {
  beforeEach(() => {
    serve(master({ master_status: 'verified' }))
  })

  it('has rights and revoke instead of the verdict', async () => {
    await mount()

    expect(root?.querySelector('[data-testid="master-review-card"]')).toBeNull()
    expect(root?.querySelector('[data-testid="master-rights-card"]')).not.toBeNull()
    expect(root?.querySelector('[data-testid="master-revoke-card"]')).not.toBeNull()
  })

  it('grants the school right with the switch', async () => {
    vi.mocked(adminApi.setMasterSchoolRight).mockImplementation(async (id, grant) => {
      change({ can_create_schools: grant })
      return { user_id: id, can_create_schools: grant }
    })
    await mount()

    root
      ?.querySelector<HTMLButtonElement>('[data-testid="master-rights-card"] [role="switch"]')
      ?.click()

    await vi.waitFor(() => expect(adminApi.setMasterSchoolRight).toHaveBeenCalledWith('m1', true))
    await vi.waitFor(() =>
      expect(
        root
          ?.querySelector('[data-testid="master-rights-card"] [role="switch"]')
          ?.getAttribute('aria-checked'),
      ).toBe('true'),
    )
  })

  it('warns in the revoke dialog about what stays behind, then revokes and shows the new status', async () => {
    vi.mocked(adminApi.getRevokePreview).mockResolvedValue(
      advisory({ scheduled_or_live_practices: 2, pending_withdrawals: 1, has_warnings: true }),
    )
    vi.mocked(adminApi.revokeMaster).mockImplementation(async () => {
      change({ master_status: 'suspended' })
      return advisory()
    })
    await mount()

    inside(
      root?.querySelector('[data-testid="master-revoke-card"]') ?? undefined,
      'Отозвать мастера',
    )?.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('2 практик'))
    expect(dialog()?.textContent).toContain('1 выплат')

    inside(dialog() ?? undefined, 'Отозвать')?.click()

    await vi.waitFor(() => expect(adminApi.revokeMaster).toHaveBeenCalledWith('m1'))
    await vi.waitFor(() =>
      expect(root?.querySelector('[data-testid="master-rights-card"]')).toBeNull(),
    )
    expect(root?.textContent).toContain('Отозван')
  })

  it('tells a failed school-right change and leaves the switch where it was', async () => {
    vi.mocked(adminApi.setMasterSchoolRight).mockRejectedValue(new Error('500'))
    await mount()

    const toggle = () =>
      root?.querySelector<HTMLButtonElement>('[data-testid="master-rights-card"] [role="switch"]')
    toggle()?.click()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toggle()?.getAttribute('aria-checked')).toBe('false')
  })

  it('closes the revoke dialog on Cancel without a request', async () => {
    await mount()

    inside(
      root?.querySelector('[data-testid="master-revoke-card"]') ?? undefined,
      'Отозвать мастера',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    inside(dialog() ?? undefined, 'Отмена')?.click()

    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(adminApi.revokeMaster).not.toHaveBeenCalled()
  })

  it('tells a failed revoke and keeps the dialog', async () => {
    vi.mocked(adminApi.revokeMaster).mockRejectedValue(new Error('500'))
    await mount()

    inside(
      root?.querySelector('[data-testid="master-revoke-card"]') ?? undefined,
      'Отозвать мастера',
    )?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    inside(dialog() ?? undefined, 'Отозвать')?.click()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(dialog()).not.toBeNull()
    expect(root?.querySelector('[data-testid="master-rights-card"]')).not.toBeNull()
  })

  it('says the check did not run when the revoke preview fails, and still lets the revoke through', async () => {
    vi.mocked(adminApi.getRevokePreview).mockRejectedValue(new Error('500'))
    vi.mocked(adminApi.revokeMaster).mockResolvedValue(advisory())
    await mount()

    inside(
      root?.querySelector('[data-testid="master-revoke-card"]') ?? undefined,
      'Отозвать мастера',
    )?.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('не прошла'))
    inside(dialog() ?? undefined, 'Отозвать')?.click()

    await vi.waitFor(() => expect(adminApi.revokeMaster).toHaveBeenCalledWith('m1'))
  })
})

describe('ConsoleMasterDetailView: the profile editor', () => {
  it('sends only the edited field and shows the saved value', async () => {
    vi.mocked(adminApi.editMasterProfile).mockImplementation(async (_id, patch) => {
      change(patch as Partial<AdminMasterDetail>)
      return { user_id: 'm1', status: 'ok' }
    })
    await mount()

    row('Почта')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()
    await vi.waitFor(() => expect(row('Почта')?.querySelector('input')).not.toBeNull())
    setValue(row('Почта')?.querySelector('input'), 'new@example.com')
    inside(row('Почта'), 'Сохранить')?.click()

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { email: 'new@example.com' }),
    )
    await vi.waitFor(() => expect(row('Почта')?.textContent).toContain('new@example.com'))
    expect(row('Почта')?.querySelector('input')).toBeNull()
  })

  it('refuses an experience outside 0-50 without a request, and accepts one inside', async () => {
    vi.mocked(adminApi.editMasterProfile).mockResolvedValue({ user_id: 'm1', status: 'ok' })
    await mount()

    row('Опыт')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()
    await vi.waitFor(() => expect(row('Опыт')?.querySelector('input')).not.toBeNull())
    setValue(row('Опыт')?.querySelector('input'), '51')
    inside(row('Опыт'), 'Сохранить')?.click()

    await vi.waitFor(() => expect(row('Опыт')?.textContent).toContain('0–50'))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()

    setValue(row('Опыт')?.querySelector('input'), '12')
    inside(row('Опыт'), 'Сохранить')?.click()

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { experience_years: 12 }),
    )
  })

  it('keeps the editor open with the reason when a save fails', async () => {
    vi.mocked(adminApi.editMasterProfile).mockRejectedValue(new Error('500'))
    await mount()

    row('Телефон')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()
    await vi.waitFor(() => expect(row('Телефон')?.querySelector('input')).not.toBeNull())
    setValue(row('Телефон')?.querySelector('input'), '+49 (000) 000-000')
    inside(row('Телефон'), 'Сохранить')?.click()

    await vi.waitFor(() => expect(row('Телефон')?.querySelector('[role="alert"]')).not.toBeNull())
    expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { phone: '+49000000000' })
    expect(row('Телефон')?.querySelector('input')).not.toBeNull()
  })

  it('opens one editor at a time', async () => {
    await mount()

    row('Почта')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()
    await vi.waitFor(() => expect(row('Почта')?.querySelector('input')).not.toBeNull())
    row('Телефон')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()

    await vi.waitFor(() => expect(row('Телефон')?.querySelector('input')).not.toBeNull())
    expect(row('Почта')?.querySelector('input')).toBeNull()
  })

  it('needs at least one direction, and saves the chosen one through its own endpoint', async () => {
    serve(master({ methods: [] }))
    vi.mocked(adminApi.editMasterMethods).mockResolvedValue({ user_id: 'm1', status: 'ok' })
    await mount()

    row('Направления практик')?.querySelector<HTMLButtonElement>('.field-row__pen')?.click()
    await vi.waitFor(() => expect(inside(row('Направления практик'), 'Сохранить')).toBeDefined())
    inside(row('Направления практик'), 'Сохранить')?.click()

    await vi.waitFor(() =>
      expect(row('Направления практик')?.textContent).toContain('хотя бы одно направление'),
    )
    expect(adminApi.editMasterMethods).not.toHaveBeenCalled()

    Array.from(row('Направления практик')?.querySelectorAll<HTMLElement>('.v-chip') ?? [])
      .find((c) => c.textContent?.trim() === 'Медитация')
      ?.click()
    inside(row('Направления практик'), 'Сохранить')?.click()

    await vi.waitFor(() =>
      expect(adminApi.editMasterMethods).toHaveBeenCalledWith('m1', ['Медитация']),
    )
  })
})

describe('ConsoleMasterDetailView: the summary', () => {
  const stat = (label: string) =>
    Array.from(root?.querySelectorAll('.master-summary__stat') ?? [])
      .find((el) => el.querySelector('dt')?.textContent?.trim() === label)
      ?.querySelector('dd')
      ?.textContent?.trim()

  it('names how to reach the master: the phone and the email', async () => {
    await mount()

    expect(stat('Телефон')).toBe('+491512345678')
    expect(stat('Почта')).toBe('anna@example.com')
  })

  it('shows a dash for a contact the master has not given', async () => {
    serve(master({ phone: null, email: null }))
    await mount(false)

    await vi.waitFor(() => expect(stat('Телефон')).toBe('—'))
    expect(stat('Почта')).toBe('—')
  })
})

describe('ConsoleMasterDetailView: the account of the master (FE-284)', () => {
  const stat = (label: string) =>
    Array.from(root?.querySelectorAll('.master-summary__stat') ?? [])
      .find((el) => el.querySelector('dt')?.textContent?.trim() === label)
      ?.querySelector('dd')
      ?.textContent?.trim()

  it('names the account address apart from the contact email of the profile card', async () => {
    serve(master({ email: 'card@example.com', account_email: 'login@example.com' }))
    await mount()

    expect(stat('Почта')).toBe('card@example.com')
    expect(stat('Почта аккаунта')).toBe('login@example.com')
  })

  it('tells an account without Telegram by its address', async () => {
    serve(master({ telegram_id: null, account_email: 'login@example.com' }))
    await mount()

    expect(stat('Почта аккаунта')).toBe('login@example.com')
  })

  it('has no account address row for an account without an address', async () => {
    serve(master({ account_email: null }))
    await mount()

    expect(stat('Почта')).toBe('anna@example.com')
    expect(stat('Почта аккаунта')).toBeUndefined()
  })
})

describe('ConsoleMasterDetailView: the way back', () => {
  function backButton(): HTMLButtonElement {
    const found = Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (b) => b.textContent?.trim() === 'К списку',
    )
    if (!found) throw new Error('no back button')
    return found
  }

  afterEach(() => {
    window.history.replaceState(null, '')
  })

  it('goes back to the console screen the card was opened from', async () => {
    await mount()
    window.history.replaceState({ back: '/admin/moderation?tab=complaints' }, '')
    const goBack = vi.spyOn(router, 'back').mockImplementation(() => {})

    backButton().click()

    expect(goBack).toHaveBeenCalledTimes(1)
  })

  it('opens the masters list after a direct link', async () => {
    await mount()
    window.history.replaceState({ back: null }, '')
    const goBack = vi.spyOn(router, 'back')

    backButton().click()
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-masters'))

    expect(goBack).not.toHaveBeenCalled()
  })
})

describe('ConsoleMasterDetailView: background refetch', () => {
  /** Colada asks the stale card again on focus and visibilitychange; the entry is asked the same way here. */
  const askAgain = () =>
    useQueryCache(pinia)
      .invalidateQueries({ key: adminKeys.master('m1') })
      .catch(() => {})

  it('keeps the card on screen while a refetch runs, then shows what it brings', async () => {
    await mount()
    let release: (m: AdminMasterDetail) => void = () => {}
    vi.mocked(adminApi.getMasterById).mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      }),
    )

    const refetch = askAgain()
    await vi.waitFor(() => expect(adminApi.getMasterById).toHaveBeenCalledTimes(2))

    expect(root?.querySelector('[data-testid="master-profile-form"]')).not.toBeNull()
    expect(root?.querySelector('.master-detail__state')).toBeNull()

    release(master({ display_name: 'Anna Changed' }))
    await refetch
    await vi.waitFor(() => expect(row('Имя-визитка')?.textContent).toContain('Anna Changed'))
  })

  it('failing again and again is told once, until an answer arrives', async () => {
    await mount()
    const fail = () =>
      vi.mocked(adminApi.getMasterById).mockImplementation(() => Promise.reject(new Error('down')))
    fail()

    await askAgain()
    await askAgain()
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(root?.querySelector('[data-testid="master-profile-form"]')).not.toBeNull()

    serve(master())
    await askAgain()
    fail()
    await askAgain()

    expect(toastError).toHaveBeenCalledTimes(2)
  })
})

describe('ConsoleMasterDetailView: load states', () => {
  it('says the master is not found on a 404', async () => {
    vi.mocked(adminApi.getMasterById).mockRejectedValue(new ApiResponseError(404, 'not found'))
    await mount(false)

    await vi.waitFor(() => expect(root?.textContent).toContain('Заявка не найдена'))
    expect(root?.querySelector('[data-testid="master-profile-form"]')).toBeNull()
  })

  it('shows an error with a retry on another failure, and the card once it loads', async () => {
    vi.mocked(adminApi.getMasterById).mockRejectedValue(new Error('down'))
    await mount(false)
    await vi.waitFor(() =>
      expect(root?.querySelector('[data-testid="screen-error"]')).not.toBeNull(),
    )

    serve(master())
    root?.querySelector<HTMLButtonElement>('[data-testid="screen-error"] button')?.click()

    await vi.waitFor(() =>
      expect(root?.querySelector('[data-testid="master-profile-form"]')).not.toBeNull(),
    )
  })
})

describe('ConsoleMasterDetailView: the rate of a session (FE-356)', () => {
  const rateCard = () =>
    root?.querySelector<HTMLElement>('[data-testid="master-rate-card"]') ?? null
  const editor = () => rateCard()?.querySelector('[data-testid="price-editor"]')

  beforeEach(() => {
    // `today` is a day no clock of a run shows: the form must take it from the answer.
    vi.mocked(pricesApi.getMasterRate)
      .mockReset()
      .mockResolvedValue({ currency: 'PLN', today: '2026-11-19', current: null, history: [] })
    // A demo build asks for the role's levels. Answered here: loading the demo
    // behind them inside a wait for the card would time out on a busy machine.
    mockRoleLevels()
  })

  it('is on the card of a verified master in a normal build, real data, no demo mark', async () => {
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(editor()).toBeTruthy())
    expect(rateCard()?.textContent).not.toContain('Демо-данные')
    expect(pricesApi.getMasterRate).toHaveBeenCalledWith('m1')
  })

  it('is on the card of a verified master in a demo build, marked as demo data', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(editor()).toBeTruthy())
    expect(rateCard()?.textContent).toContain('Демо-данные')
    expect(pricesApi.getMasterRate).toHaveBeenCalledWith('m1')
  })

  it('shows the saved rate when reading it back fails', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    vi.mocked(pricesApi.setPrice).mockResolvedValue({
      currency: 'PLN',
      today: '2026-12-14',
      current: {
        amount_cents: 1_100_00,
        effective_from: '2026-11-20',
        effective_to: null,
        changed_by_name: 'Admin A',
      },
      history: [],
    })
    serve(master({ master_status: 'verified' }))
    await mount()
    await vi.waitFor(() => expect(editor()).toBeTruthy())
    vi.mocked(pricesApi.getMasterRate).mockRejectedValue(new Error('down'))
    const form = rateCard()?.querySelector('form')

    setValue(form?.querySelector('input'), '1100')
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    await vi.waitFor(() =>
      expect(
        rateCard()
          ?.querySelector('[data-testid="price-current"]')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toContain('Сейчас 1 100 zł'),
    )
    expect(pricesApi.setPrice).toHaveBeenCalledWith(
      { kind: 'master', id: 'm1' },
      { amount_cents: 110000, effective_from: '2026-11-19' },
    )
  })

  it('is shown to an admin who may see money', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(editor()).toBeTruthy())
  })

  it('is not shown, nor asked for, to a role without Finance', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'none' })
    serve(master({ master_status: 'verified' }))
    await mount()
    await roleLevelsReceived()
    await vi.dynamicImportSettled()

    expect(rateCard()).toBeNull()
    expect(pricesApi.getMasterRate).not.toHaveBeenCalled()
  })

  it('is shown to a role that may only view Finance', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'view' })
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(editor()).toBeTruthy())
  })

  it('is not shown while the role is not known', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    vi.spyOn(accessApi, 'getMyAdminAccess').mockImplementation(() =>
      Promise.reject(new Error('down')),
    )
    serve(master({ master_status: 'verified' }))
    await mount()
    await vi.dynamicImportSettled()

    expect(rateCard()).toBeNull()
    expect(pricesApi.getMasterRate).not.toHaveBeenCalled()
  })

  it('keeps the rate when a background refetch fails, and tells it once', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    serve(master({ master_status: 'verified' }))
    await mount()
    await vi.waitFor(() => expect(editor()).toBeTruthy())
    vi.mocked(pricesApi.getMasterRate).mockRejectedValue(new Error('down'))
    const askAgain = () =>
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.financeMasterRate('m1') })
        .catch(() => {})

    await askAgain()
    await askAgain()

    expect(pricesApi.getMasterRate).toHaveBeenCalledTimes(3)
    expect(editor()).toBeTruthy()
    expect(inside(rateCard() ?? undefined, 'Повторить')).toBeUndefined()
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('is not on the card of an application still under review', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    await mount()
    await vi.dynamicImportSettled()

    expect(rateCard()).toBeNull()
  })

  it('offers a retry when the rate does not load', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    vi.mocked(pricesApi.getMasterRate).mockRejectedValueOnce(new Error('down'))
    serve(master({ master_status: 'verified' }))
    await mount()
    await vi.waitFor(() => expect(inside(rateCard() ?? undefined, 'Повторить')).toBeTruthy())

    inside(rateCard() ?? undefined, 'Повторить')?.click()

    await vi.waitFor(() => expect(editor()).toBeTruthy())
  })
})

describe('ConsoleMasterDetailView: what an admin does for the master (FE-451)', () => {
  const LINK = 'https://t.me/demo_bot?startapp=students_abc'
  const writeText = vi.fn()

  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    vi.mocked(adminApi.getMasterStudentsLink).mockReset().mockResolvedValue({ invite_url: LINK })
  })

  const createButton = (): HTMLButtonElement | null =>
    root?.querySelector('[data-testid="master-create-practice"]') ?? null
  const linkButton = (): HTMLButtonElement | null =>
    root?.querySelector('[data-testid="master-students-link-copy"]') ?? null
  const shownLink = (): string | undefined =>
    root?.querySelector('[data-testid="master-students-link"]')?.textContent?.trim()

  async function mountVerified(): Promise<void> {
    serve(master({ master_status: 'verified' }))
    await mount()
  }

  it('opens the create form of this master', async () => {
    await mountVerified()
    createButton()?.click()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.fullPath).toBe('/admin/masters/m1/practice-new'),
    )
  })

  it('reads the link on the press, copies it and leaves it on the card', async () => {
    await mountVerified()
    // Opening the card makes no link: the endpoint creates one if there is none.
    expect(adminApi.getMasterStudentsLink).not.toHaveBeenCalled()

    linkButton()?.click()

    await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Ссылка скопирована'))
    expect(adminApi.getMasterStudentsLink).toHaveBeenCalledWith('m1')
    expect(writeText).toHaveBeenCalledWith(LINK)
    expect(shownLink()).toBe(LINK)
  })

  it('asks once for two presses before the button is redrawn', async () => {
    await mountVerified()
    linkButton()?.click()
    linkButton()?.click()
    await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalled())
    expect(adminApi.getMasterStudentsLink).toHaveBeenCalledTimes(1)
  })

  it('keeps the link to select when the browser refuses the copy', async () => {
    writeText.mockRejectedValue(new Error('NotAllowedError'))
    await mountVerified()
    linkButton()?.click()

    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Не получилось скопировать. Выделите ссылку на карточке.',
      ),
    )
    expect(shownLink()).toBe(LINK)
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it.each([
    [404, 'master_not_found', 'Мастер не найден или не верифицирован'],
    [
      503,
      'bot_url_not_configured',
      'Ссылки для приглашений временно недоступны. Сообщите в поддержку.',
    ],
    [500, 'no_such_code', 'Не удалось получить ссылку'],
  ])('says %i %s in words', async (status, code, words) => {
    vi.mocked(adminApi.getMasterStudentsLink).mockRejectedValue(
      new ApiResponseError(status, 'raw detail', code),
    )
    await mountVerified()
    linkButton()?.click()

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith(words))
    expect(writeText).not.toHaveBeenCalled()
    expect(shownLink()).toBeUndefined()
  })

  it('offers only the link on the admin’s own card', async () => {
    await mountVerified()
    useAuthStore().user = { id: 'm1', role: 'admin' } as never
    await nextTick()

    expect(createButton()).toBeNull()
    expect(linkButton()).toBeTruthy()
    expect(root?.textContent).toContain('Это ваш профиль мастера')
  })

  it('is not on the card of a master who is not verified', async () => {
    await mount()
    expect(createButton()).toBeNull()
    expect(linkButton()).toBeNull()
  })

  it('is not there for a role that only views Masters', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ masters: 'view' })
    await mountVerified()
    await roleLevelsReceived()

    expect(createButton()).toBeNull()
    expect(linkButton()).toBeNull()
  })
})

describe('ConsoleMasterDetailView: the topics (FE-382)', () => {
  const TOPICS: AdminTopic[] = [
    { id: 't_a', label: 'Тревога', display_order: 1, is_active: true },
    { id: 't_s', label: 'Выгорание', display_order: 2, is_active: true },
    { id: 't_h', label: 'Перемены', display_order: 3, is_active: false },
  ]

  beforeEach(() => {
    vi.mocked(topicsApi.getAdminTopics).mockResolvedValue({ topics: TOPICS })
    vi.mocked(adminApi.editMasterProfile).mockImplementation(async (_id, body) => {
      // As the server: the sent list is the shown part, the hidden ones held stay.
      const hidden = server.topic_ids.filter((id) => id === 't_h')
      change({ topic_ids: [...(body.topic_ids ?? []), ...hidden] })
      return { user_id: 'm1', status: 'verified', verified_by: null, verified_at: null }
    })
  })

  const card = (): HTMLElement | null =>
    root?.querySelector<HTMLElement>('[data-testid="master-topics"]') ?? null
  const topicsRow = (): HTMLElement => {
    const found = row('Темы запросов')
    if (!found) throw new Error('no topics row')
    return found
  }
  const badges = (): string[] =>
    Array.from(topicsRow().querySelectorAll('.console-badge')).map(
      (el) => el.textContent?.trim() ?? '',
    )
  const chip = (label: string): HTMLButtonElement | undefined => inside(topicsRow(), label)
  async function openEditor(): Promise<void> {
    topicsRow().querySelector<HTMLButtonElement>('[aria-label="Изменить темы"]')?.click()
    await nextTick()
  }
  async function press(button: HTMLButtonElement | undefined): Promise<void> {
    if (!button) throw new Error('no button')
    button.click()
    await nextTick()
  }

  async function mountWith(topicIds: string[]): Promise<void> {
    serve(master({ master_status: 'verified', topic_ids: topicIds }))
    await mount()
    await vi.waitFor(() => expect(card()).not.toBeNull())
  }

  it('an instance with no topics has no card', async () => {
    vi.mocked(topicsApi.getAdminTopics).mockResolvedValue({ topics: [] })
    await mount()
    await vi.waitFor(() => expect(topicsApi.getAdminTopics).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(card()).toBeNull()
  })

  it('names what the master holds in the order of the list, a hidden one marked', async () => {
    await mountWith(['t_h', 't_a'])

    expect(badges()).toEqual(['Тревога', 'Перемены · скрыта'])
  })

  it('a master with no topics reads as a dash', async () => {
    await mountWith([])

    expect(topicsRow().querySelector('.field-row__value')?.textContent?.trim()).toBe('—')
  })

  it('offers the shown topics and sends only them; the hidden one held stays', async () => {
    await mountWith(['t_a', 't_h'])
    await openEditor()

    expect(chip('Перемены')).toBeUndefined()
    expect(topicsRow().textContent).toContain('Скрытые темы останутся: Перемены')
    await press(chip('Тревога'))
    await press(chip('Выгорание'))
    // The read after the write never answers: what shows is the write itself.
    vi.mocked(adminApi.getMasterById).mockReturnValue(new Promise(() => {}))
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() => expect(badges()).toEqual(['Выгорание', 'Перемены · скрыта']))
    expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { topic_ids: ['t_s'] })
    expect(toastSuccess).toHaveBeenCalled()
  })

  it('a role that only views Masters reads them with no editor', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ masters: 'view' })
    await mountWith(['t_a'])
    await roleLevelsReceived()

    await vi.waitFor(() => expect(badges()).toEqual(['Тревога']))
    expect(topicsRow().querySelector('button')).toBeNull()
  })

  it('Cancel sends nothing and keeps what was held', async () => {
    await mountWith(['t_a'])
    await openEditor()
    await press(chip('Выгорание'))
    await press(inside(topicsRow(), 'Отмена'))

    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
    expect(badges()).toEqual(['Тревога'])
  })

  it.each([
    ['topics_required', 'Выберите хотя бы одну тему'],
    ['topic_unavailable', 'Тему уже скрыли. Проверьте выбор и сохраните ещё раз'],
    ['boom', 'Не удалось сохранить темы'],
  ])('a refusal %s is told and the editor stays open', async (code, text) => {
    await mountWith(['t_a'])
    vi.mocked(adminApi.editMasterProfile).mockRejectedValue(
      new ApiResponseError(422, 'refused', code),
    )
    await openEditor()
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() =>
      expect(topicsRow().querySelector('[role="alert"]')?.textContent).toBe(text),
    )
    expect(chip('Тревога')).toBeDefined()
  })

  const answerTopics = (change: (topic: AdminTopic) => Partial<AdminTopic>): void => {
    vi.mocked(topicsApi.getAdminTopics).mockResolvedValue({
      topics: TOPICS.map((t) => ({ ...t, ...change(t) })),
    })
  }
  const alertText = (): string | undefined =>
    topicsRow().querySelector('[role="alert"]')?.textContent ?? undefined
  const hidBurnout = (t: AdminTopic) => (t.id === 't_s' ? { is_active: false } : {})

  it('a new choice hidden under the editor is told, not dropped in silence', async () => {
    await mountWith(['t_a'])
    await openEditor()
    await press(chip('Выгорание'))
    answerTopics(hidBurnout)
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() =>
      expect(alertText()).toBe('Тему уже скрыли. Проверьте выбор и сохраните ещё раз'),
    )
    expect(chip('Выгорание')).toBeUndefined()
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()

    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalled())
    expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { topic_ids: ['t_a'] })
  })

  it('a topic hidden between the read and the save leaves the choice', async () => {
    await mountWith(['t_a'])
    await openEditor()
    await press(chip('Выгорание'))
    vi.mocked(adminApi.editMasterProfile).mockImplementationOnce(async () => {
      answerTopics(hidBurnout)
      throw new ApiResponseError(422, 'refused', 'topic_unavailable')
    })
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() => expect(chip('Выгорание')).toBeUndefined())
    expect(chip('Тревога')).toBeDefined()
  })

  it('a hidden topic held, shown again elsewhere, is sent and not lost', async () => {
    await mountWith(['t_a', 't_h'])
    await openEditor()
    // Nothing on this screen reads the list again before Save.
    answerTopics(() => ({ is_active: true }))
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalled())
    expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { topic_ids: ['t_a', 't_h'] })
  })

  it('a list that cannot be read at Save sends nothing', async () => {
    await mountWith(['t_a'])
    await openEditor()
    vi.mocked(topicsApi.getAdminTopics).mockRejectedValueOnce(new Error('down'))
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() => expect(alertText()).toBe('Не удалось сохранить темы'))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
    expect(chip('Тревога')).toBeDefined()
  })

  it('a failed refresh of the list keeps the card and is told once', async () => {
    await mountWith(['t_a'])
    vi.mocked(topicsApi.getAdminTopics).mockRejectedValue(new Error('down'))
    const askAgain = () =>
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.topics() })
        .catch(() => {})

    await askAgain()
    await askAgain()

    expect(badges()).toEqual(['Тревога'])
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('Не удалось загрузить темы')
  })

  it('a topic shown again under the editor comes up chosen and is not dropped', async () => {
    await mountWith(['t_a', 't_h'])
    await openEditor()

    vi.mocked(topicsApi.getAdminTopics).mockResolvedValue({
      topics: TOPICS.map((t) => ({ ...t, is_active: true })),
    })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.topics() })
    await nextTick()
    await press(inside(topicsRow(), 'Сохранить'))

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { topic_ids: ['t_a', 't_h'] }),
    )
  })

  it('a failed load of the list is an error with Retry, and the card stays', async () => {
    vi.mocked(topicsApi.getAdminTopics).mockRejectedValueOnce(new Error('down'))
    await mountWith(['t_a'])

    await vi.waitFor(() => expect(card()?.textContent).toContain('Не удалось загрузить темы'))
    await press(inside(card() ?? undefined, 'Повторить'))

    await vi.waitFor(() => expect(badges()).toEqual(['Тревога']))
  })
})

describe('ConsoleMasterDetailView: the figures of the month (FE-369)', () => {
  const tile = (id: string): string =>
    root?.querySelector(`[data-testid="master-month-${id}"]`)?.textContent?.trim() ?? ''
  const sum = (cents: number): string => formatReportMoney(cents, 'EUR')

  beforeEach(() => {
    vi.mocked(pricesApi.getMasterRate)
      .mockReset()
      .mockResolvedValue({ currency: 'EUR', today: '2026-12-21', current: null, history: [] })
  })

  it('shows the paid sessions, the held ones and the sum of a verified master', async () => {
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(tile('accrued')).toContain(sum(1800000)))
    expect(tile('sessions')).toContain('12')
    expect(tile('sessions')).toContain('+3 к прошлому месяцу')
    expect(tile('attended')).toContain('10')
    expect(tile('attended')).toContain('неявки и поздние отмены: 2')
    expect(tile('accrued')).toContain(`ставка ${sum(150000)}`)
    expect(reportsApi.getMasterMonthAccrual).toHaveBeenCalledWith(
      'm1',
      expect.stringMatching(/^\d{4}-\d{2}$/),
    )
    expect(root?.textContent).not.toContain('Демо-данные')
  })

  it('has no sum where a rate is missing, and says so; events are named apart', async () => {
    vi.mocked(reportsApi.getMasterMonthAccrual).mockResolvedValue(
      month({ rate_state: 'missing', rate_cents: null, accrued_cents: null, events: 2 }),
    )
    serve(master({ master_status: 'suspended' }))
    await mount()

    await vi.waitFor(() => expect(tile('accrued')).toContain('ставка не задана'))
    expect(tile('accrued')).toContain('—')
    expect(tile('accrued')).toContain('мероприятий: 2')
  })

  it('words fewer sessions, the same count and mixed rates', async () => {
    vi.mocked(reportsApi.getMasterMonthAccrual).mockResolvedValue(
      month({ sessions_change: -4, rate_state: 'mixed', rate_cents: null }),
    )
    serve(master({ master_status: 'verified' }))
    await mount()

    await vi.waitFor(() => expect(tile('sessions')).toContain('−4 к прошлому месяцу'))
    expect(tile('accrued')).toContain('ставки разные')

    vi.mocked(reportsApi.getMasterMonthAccrual).mockResolvedValue(month({ sessions_change: 0 }))
    await useQueryCache(pinia)
      .invalidateQueries({ key: adminKeys.financeAccrualsAll() })
      .catch(() => {})
    await vi.waitFor(() => expect(tile('sessions')).toContain('как в прошлом месяце'))
  })

  it('is not on the card of an application, and nothing is asked', async () => {
    await mount()

    expect(root?.querySelector('[data-testid="master-month"]')).toBeNull()
    expect(reportsApi.getMasterMonthAccrual).not.toHaveBeenCalled()
  })

  it('keeps the figures while a refetch runs, then shows what it brings', async () => {
    serve(master({ master_status: 'verified' }))
    await mount()
    await vi.waitFor(() => expect(tile('sessions')).toContain('12'))
    let release: (answer: MasterMonthAccrual) => void = () => {}
    vi.mocked(reportsApi.getMasterMonthAccrual).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )

    const refetch = useQueryCache(pinia)
      .invalidateQueries({ key: adminKeys.financeAccrualsAll() })
      .catch(() => {})
    await vi.waitFor(() => expect(reportsApi.getMasterMonthAccrual).toHaveBeenCalledTimes(2))
    expect(tile('sessions')).toContain('12')

    release(month({ sessions: 14 }))
    await refetch
    await vi.waitFor(() => expect(tile('sessions')).toContain('14'))
  })

  it('tells a failed first load with a retry, and a failed refetch once over the figures', async () => {
    vi.mocked(reportsApi.getMasterMonthAccrual).mockRejectedValue(new Error('down'))
    serve(master({ master_status: 'verified' }))
    await mount()
    const retry = () =>
      inside(root?.querySelector('[data-testid="master-month"]') ?? undefined, 'Повторить')

    await vi.waitFor(() => expect(retry()).toBeDefined())
    vi.mocked(reportsApi.getMasterMonthAccrual).mockResolvedValue(month())
    retry()?.click()
    await vi.waitFor(() => expect(tile('sessions')).toContain('12'))
    toastError.mockReset()

    vi.mocked(reportsApi.getMasterMonthAccrual).mockRejectedValue(new Error('down'))
    const ask = () =>
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.financeAccrualsAll() })
        .catch(() => {})
    await ask()
    await ask()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(tile('sessions')).toContain('12')
  })
})

describe('ConsoleMasterDetailView: the practices of the master (FE-369)', () => {
  const OF_MASTER = { q: '', direction: '', master: 'm1', format: '', from: '', to: '' }
  const TAB = '?tab=practices'

  function practice(n: number, over: Partial<AdminPracticeListItem> = {}): AdminPracticeListItem {
    return {
      id: `p${n}`,
      title: `Practice ${n}`,
      direction: null,
      master_name: 'Anna L',
      master_verified: true,
      scheduled_at: '2026-12-10T09:00:00Z',
      duration_minutes: 45,
      booked: 1,
      capacity: 10,
      status: 'past',
      timezone: 'UTC',
      master_id: 'm1',
      practice_type: 'live',
      price_cents: 2500,
      currency: 'EUR',
      ...over,
    }
  }

  /** The server holds these practices of the master. */
  function servePractices(items: AdminPracticeListItem[]): void {
    vi.mocked(adminApi.getAdminPractices)
      .mockReset()
      .mockImplementation(async (_scope, limit = 20, offset = 0) => ({
        items: items.slice(offset, offset + limit),
        total: items.length,
        limit,
        offset,
      }))
    vi.mocked(adminApi.getAdminPracticesCounts).mockResolvedValue({
      all: items.length,
      upcoming: 0,
      past: items.length,
      draft: 4,
    })
  }

  const tabs = (): HTMLElement[] =>
    Array.from(root?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
  const labels = (): string[] =>
    tabs().map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '')
  const rows = (): HTMLElement[] =>
    Array.from(root?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [])

  const headers = (): HTMLElement[] =>
    Array.from(root?.querySelectorAll<HTMLElement>('[role="columnheader"]') ?? [])
  const headerText = (el: HTMLElement): string | undefined => el.textContent?.trim()

  it('is a tab counted by the server; the rows are asked for when it opens', async () => {
    servePractices([practice(1), practice(2)])
    await mount()
    await vi.waitFor(() => expect(labels()).toEqual(['Обзор', 'Практики · 2']))
    expect(adminApi.getAdminPracticesCounts).toHaveBeenCalledWith(OF_MASTER)
    expect(adminApi.getAdminPractices).not.toHaveBeenCalled()

    tabs()[1]?.click()

    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(adminApi.getAdminPractices).toHaveBeenCalledWith('all', 20, 0, OF_MASTER)
    expect(router.currentRoute.value.query.tab).toBe('practices')
    expect(row('Почта')).toBeUndefined()
  })

  it('names the length, the type and the price of a practice, and a row opens it', async () => {
    servePractices([practice(1)])
    await mount(false, TAB)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))

    const text = rows()[0]?.textContent?.replace(/\s+/g, ' ')
    expect(text).toContain('45 мин')
    expect(text).toContain('Practice 1')
    expect(text).toMatch(/25(,00)? ?€/)

    rows()[0]?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/admin/practices/p1'))
  })

  it('names the direction before the type, and the type alone without one', async () => {
    servePractices([
      practice(1, { direction: 'yoga', practice_type: 'one_on_one' }),
      practice(2, { direction: null, practice_type: 'series' }),
    ])
    await mount(false, TAB)
    await vi.waitFor(() => expect(rows()).toHaveLength(2))

    const kinds = rows().map((el) => {
      const lines = el.querySelectorAll('[role="cell"]')[1]?.querySelectorAll('span span')
      return lines?.[1]?.textContent?.trim()
    })
    expect(kinds).toEqual(['Йога · Личная', 'Серия'])
  })

  it.each([
    { window: 'narrow', narrow: true, widths: ['150px', '120px'] },
    { window: 'wide', narrow: false, widths: ['180px', '160px'] },
  ])('keeps the date and the seats at $widths in a $window window', async ({ narrow, widths }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: narrow && query === CONSOLE_NARROW_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    servePractices([practice(1)])
    await mount(false, TAB)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))

    const [when, , booked] = headers()
    expect([when?.style.flexBasis, booked?.style.flexBasis]).toEqual(widths)
  })

  it('has the price column only when there are practices', async () => {
    servePractices([practice(1)])
    await mount(false, TAB)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(headers().map(headerText)).toEqual(['Когда', 'Практика', 'Записано', 'Цена'])

    app?.unmount()
    root?.remove()
    servePractices([])
    await mount(false, TAB)
    await vi.waitFor(() => expect(root?.textContent).toContain('У мастера пока нет практик'))
    expect(headers().map(headerText)).toEqual(['Когда', 'Практика', 'Записано'])
  })

  it('has the tab without a number when the count does not come', async () => {
    servePractices([practice(1)])
    vi.mocked(adminApi.getAdminPracticesCounts).mockRejectedValue(new ApiResponseError(500, 'down'))
    await mount()

    await vi.waitFor(() => expect(adminApi.getAdminPracticesCounts).toHaveBeenCalled())
    expect(labels()).toEqual(['Обзор', 'Практики'])
    expect(toastError).not.toHaveBeenCalled()
  })

  it('says so when the master has none', async () => {
    servePractices([])
    await mount(false, TAB)

    await vi.waitFor(() => expect(root?.textContent).toContain('У мастера пока нет практик'))
  })

  it.each(['finance', 'rights', 'history'])(
    'reads "?tab=%s", a tab this build does not have, as the overview',
    async (name) => {
      await mount(true, `?tab=${name}`)

      expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true')
    },
  )

  it('turns the pages, and brings one past the end back to the last', async () => {
    servePractices(Array.from({ length: 25 }, (_, i) => practice(i + 1)))
    await mount(false, `${TAB}&page=7`)

    await vi.waitFor(() => expect(rows()).toHaveLength(5))
    expect(router.currentRoute.value.query).toEqual({ tab: 'practices', page: '2' })
    expect(rows()[0]?.textContent).toContain('Practice 21')
  })

  it('tells a failed first read by the screen alone, and retries', async () => {
    servePractices([practice(1)])
    vi.mocked(adminApi.getAdminPractices).mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await mount(false, TAB)
    await vi.waitFor(() => expect(inside(root ?? undefined, 'Повторить')).toBeDefined())
    expect(toastError).not.toHaveBeenCalled()

    inside(root ?? undefined, 'Повторить')?.click()

    await vi.waitFor(() => expect(rows()).toHaveLength(1))
  })

  it('keeps the rows when a background refetch fails, and tells it once', async () => {
    servePractices([practice(1)])
    await mount(false, TAB)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    vi.mocked(adminApi.getAdminPractices).mockRejectedValue(new ApiResponseError(500, 'down'))
    const again = () =>
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.practicesAll() })
        .catch(() => {})

    await again()
    await again()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(1)
  })
})
