// =============================================================================
// VELO Frontend -- the master's name in the payout queue (FE-271, BE-226)
// =============================================================================
//
// A demo build joins the masters' names from the users list
// (api/adminWithdrawalNames.ts); a normal build shows the queue as the API
// answers it. The seam mocked is @/api/admin. The queue's behaviour itself is
// WithdrawalsPanel.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { mockRoleLevels } from '@/composables/console/useConsoleAccess.testing'
import WithdrawalsPanel from '@/components/console/finance/WithdrawalsPanel.vue'
import { forgetDemoLookups } from '@/components/console/demo/lookups'
import * as adminApi from '@/api/admin'
import type { AdminWithdrawalResponse } from '@/api/admin'

vi.mock('@/api/admin')

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(false), medium: ref(false) }) }
})

/** A pending request whose payout account is in this name. */
function request(userId: string, accountHolder: string): AdminWithdrawalResponse {
  return {
    id: `w_${userId}`,
    user_id: userId,
    amount_cents: 68200,
    fee_cents: 150,
    currency: 'EUR',
    status: 'pending',
    payout_details: {
      method: 'bank_transfer',
      details: { iban: 'DE89 3704 0044 0532 0130 00', account_holder: accountHolder },
    },
    admin_id: null,
    admin_note: null,
    approved_at: null,
    rejected_at: null,
    created_at: '2026-11-24T09:12:00Z',
    updated_at: null,
    master_name: 'Anna Lebedeva',
  }
}

type User = Awaited<ReturnType<typeof adminApi.getUsersList>>['items'][number]
const user = (id: string, first: string, last: string): User =>
  ({ id, first_name: first, last_name: last, role: 'master' }) as User

let wrapper: VueWrapper | null = null

async function show(requests: AdminWithdrawalResponse[]): Promise<void> {
  vi.mocked(adminApi.getAdminWithdrawals).mockResolvedValue({
    items: requests,
    total: requests.length,
    limit: 20,
    offset: 0,
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/finance', name: 'console-finance', component: { render: () => null } },
    ],
  })
  await router.push('/admin/finance?tab=withdrawals')
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(WithdrawalsPanel, {
    attachTo: document.body,
    global: { plugins: [createTestI18n(), router, pinia, [PiniaColada, coladaOptions]] },
  })
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="console-table-row"]')).not.toBeNull(),
  )
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const firstHeader = (): string => text(document.querySelector('[role="columnheader"]'))
/** The lines of the first cell of each row. */
const who = (): string[][] =>
  Array.from(document.querySelectorAll('[data-testid="console-table-row"]'), (row) =>
    Array.from(row.querySelector('[role="cell"]')?.querySelectorAll('span span') ?? [], text),
  )

/** Whom the approval recap names as the recipient. */
const recipient = (): string =>
  text(
    Array.from(document.querySelectorAll('.cpm__row'))
      .find((row) => text(row.querySelector('.cpm__k')) === 'Получатель')
      ?.querySelector('.cpm__v'),
  )

/** Ask to approve the only request and wait for the recap. */
async function askToApprove(): Promise<void> {
  document.querySelector<HTMLButtonElement>('button[aria-label^="Одобрить"]')?.click()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
}

beforeEach(() => {
  forgetDemoLookups()
  vi.mocked(adminApi.getAdminWithdrawals).mockReset()
  vi.mocked(adminApi.getUsersList)
    .mockReset()
    .mockResolvedValue({
      items: [user('u1', 'Anna', 'Lebedeva'), user('u2', 'Ihor', 'Petrenko')],
      total: 2,
      limit: 100,
      offset: 0,
    })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('names the master of the answer, and the account holder where the name differs; asks for no users', async () => {
    await show([
      { ...request('u1', 'A. Lebedeva'), master_name: 'Anna Lebedeva' },
      { ...request('u2', 'Ihor Petrenko'), master_name: 'Ihor Petrenko' },
    ])

    expect(firstHeader()).toBe('Мастер')
    expect(who()).toEqual([['Anna Lebedeva', 'Получатель: A. Lebedeva'], ['Ihor Petrenko']])
    expect(adminApi.getUsersList).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
  })

  it('names the master, and the account holder where the name differs', async () => {
    await show([request('u1', 'A. Lebedeva'), request('u2', 'Ihor Petrenko')])

    expect(firstHeader()).toBe('Мастер')
    expect(who()).toEqual([['Anna Lebedeva', 'Получатель: A. Lebedeva'], ['Ihor Petrenko']])
  })

  it('names no holder line where the account names nobody', async () => {
    await show([request('u1', '')])

    expect(who()).toEqual([['Anna Lebedeva']])
  })

  it('keeps the account holder for a master the list does not have', async () => {
    await show([request('gone', 'K. Morozova')])

    expect(firstHeader()).toBe('Получатель')
    expect(who()).toEqual([['K. Morozova']])
  })

  it('keeps the names of the answer when the users cannot be read', async () => {
    vi.mocked(adminApi.getUsersList).mockRejectedValue(new Error('down'))

    await show([request('u1', 'A. Lebedeva')])

    expect(firstHeader()).toBe('Мастер')
    expect(who()).toEqual([['Anna Lebedeva', 'Получатель: A. Lebedeva']])
  })

  it('passes no account holder off as a master the list does not have', async () => {
    await show([request('u1', 'A. Lebedeva'), request('gone', 'K. Morozova'), request('lost', '')])

    expect(firstHeader()).toBe('Мастер')
    expect(who()).toEqual([
      ['Anna Lebedeva', 'Получатель: A. Lebedeva'],
      ['—', 'Получатель: K. Morozova'],
      ['—'],
    ])
  })

  it('recaps the account holder before the money leaves', async () => {
    await show([request('u1', 'A. Lebedeva')])

    await askToApprove()

    expect(recipient()).toBe('A. Lebedeva')
    expect(text(document.querySelector('[role="dialog"]'))).not.toContain('Anna Lebedeva')
  })

  it('recaps no recipient, not the master, where the account names nobody', async () => {
    await show([request('u1', '')])

    await askToApprove()

    expect(recipient()).toBe('—')
  })
})
