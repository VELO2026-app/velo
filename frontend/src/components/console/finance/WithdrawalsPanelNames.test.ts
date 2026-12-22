// =============================================================================
// VELO Frontend -- the master's name in the payout queue (FE-271, BE-226)
// =============================================================================
//
// The queue names the master of the answer; the payout account's holder is told
// only where the name differs. The seam mocked is @/api/admin. The queue's
// behaviour itself is WithdrawalsPanel.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import WithdrawalsPanel from '@/components/console/finance/WithdrawalsPanel.vue'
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
  vi.mocked(adminApi.getAdminWithdrawals).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('the names of the payout queue', () => {
  it('are the masters, with the account holder where the name differs', async () => {
    await show([
      request('u1', 'A. Lebedeva'),
      { ...request('u2', 'Ihor Petrenko'), master_name: 'Ihor Petrenko' },
    ])

    expect(firstHeader()).toBe('Мастер')
    expect(who()).toEqual([['Anna Lebedeva', 'Получатель: A. Lebedeva'], ['Ihor Petrenko']])
  })

  it('have no holder line where the account names nobody', async () => {
    await show([request('u1', '')])

    expect(who()).toEqual([['Anna Lebedeva']])
  })

  it('recap the account holder, not the master, before the money leaves', async () => {
    await show([request('u1', 'A. Lebedeva')])

    await askToApprove()

    expect(recipient()).toBe('A. Lebedeva')
    expect(text(document.querySelector('[role="dialog"]'))).not.toContain('Anna Lebedeva')
  })

  it('recap no recipient where the account names nobody', async () => {
    await show([request('u1', '')])

    await askToApprove()

    expect(recipient()).toBe('—')
  })
})
