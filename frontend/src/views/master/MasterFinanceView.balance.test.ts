// =============================================================================
// VELO Frontend -- MasterFinanceView: the balance is read on every entry (FE-531)
// =============================================================================
// The profile query holds one answer per session (the router guards read it),
// while the balance moves on the server. MasterFinanceView.test.ts mocks the
// query; this file runs the real one, over the mocked API seam.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterFinanceView from '@/views/master/MasterFinanceView.vue'
import * as mastersApi from '@/api/masters'
import type { MasterProfileResponse, PayoutDetails } from '@/api/types'

vi.mock('@/api/masters')

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

vi.mock('@/composables/useViewerTimezone', async () => {
  const { computed } = await import('vue')
  return { useViewerTimezone: () => computed(() => 'UTC') }
})

const PAYPAL: PayoutDetails = { method: 'paypal', details: { email: 'master@example.com' } }

function profile(
  availableCents: number,
  payout: PayoutDetails | null = null,
): MasterProfileResponse {
  return {
    payout,
    user_id: 'master_1',
    status: 'verified',
    display_name: 'Test Master',
    frozen_cents: 0,
    available_cents: availableCents,
    min_withdrawal_cents: 5000,
    withdrawal_fee_cents: 200,
    created_at: '2026-01-01T00:00:00Z',
    rejection_reason: null,
    topic_ids: [],
    gender: null,
  }
}

let pinia: Pinia
let app: App | null = null
let host: HTMLElement | null = null

/** Open the screen; the query cache outlives it, as between two visits. */
async function open(): Promise<void> {
  host = document.createElement('div')
  app = createApp(MasterFinanceView)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

function leave(): void {
  app?.unmount()
  app = null
}

/** A read of the profile the test answers by hand. */
function heldRead() {
  let answer!: (value: MasterProfileResponse) => void
  const promise = new Promise<MasterProfileResponse>((resolve) => (answer = resolve))
  return { promise, answer }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

function card(): Element | null | undefined {
  return host?.querySelector('.finance-view__card')
}

async function removePayout(): Promise<void> {
  host?.querySelector<HTMLButtonElement>('.finance-view__card-x')?.click()
  await flush()
}

function balance(): string {
  const value = host?.querySelector('.finance-view__balance-value')?.textContent ?? ''
  return value.replace(/[\u00a0\u202f]/g, ' ').trim()
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  toastError.mockReset()
  vi.mocked(mastersApi.getMyMasterProfile).mockReset().mockResolvedValueOnce(profile(10000))
  vi.mocked(mastersApi.deletePayout).mockReset().mockResolvedValue(undefined)
  vi.mocked(mastersApi.getMyWithdrawals)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
})

afterEach(() => {
  leave()
})

describe('MasterFinanceView: the balance on entry', () => {
  it('asks the server on every entry and keeps the held sum while it does', async () => {
    await open()
    expect(balance()).toBe('100,00 €')
    leave()

    const read = heldRead()
    vi.mocked(mastersApi.getMyMasterProfile).mockReturnValueOnce(read.promise)
    await open()

    expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(2)
    expect(balance()).toBe('100,00 €')
    expect(host?.querySelector('.finance-view__loader')).toBeNull()

    read.answer(profile(25000))
    await flush()
    expect(balance()).toBe('250,00 €')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a failed re-read keeps the held sum and says it may be old', async () => {
    await open()
    leave()

    vi.mocked(mastersApi.getMyMasterProfile).mockRejectedValueOnce(new Error('offline'))
    await open()

    expect(balance()).toBe('100,00 €')
    expect(toastError.mock.calls).toEqual([
      ['Не удалось обновить баланс. Сумма на экране могла устареть.'],
    ])
  })

  it('a failed first read is the error state alone, without the toast', async () => {
    vi.mocked(mastersApi.getMyMasterProfile).mockReset().mockRejectedValueOnce(new Error('offline'))
    await open()

    expect(host?.textContent).toContain('Ошибка загрузки')
    expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a payout removed while the balance is being read again stays removed', async () => {
    vi.mocked(mastersApi.getMyMasterProfile)
      .mockReset()
      .mockResolvedValueOnce(profile(10000, PAYPAL))
    await open()
    leave()

    const olderRead = heldRead()
    vi.mocked(mastersApi.getMyMasterProfile)
      .mockReturnValueOnce(olderRead.promise)
      .mockResolvedValueOnce(profile(25000))
    await open()
    await removePayout()
    // The server answers the older read with what it held before the removal.
    olderRead.answer(profile(10000, PAYPAL))
    await flush()

    expect(card()).toBeNull()
    expect(balance()).toBe('250,00 €')
  })

  it('a read that fails after a removal leaves the payout gone and says so once', async () => {
    vi.mocked(mastersApi.getMyMasterProfile)
      .mockReset()
      .mockResolvedValueOnce(profile(10000, PAYPAL))
    await open()
    leave()

    const olderRead = heldRead()
    vi.mocked(mastersApi.getMyMasterProfile)
      .mockReturnValueOnce(olderRead.promise)
      .mockRejectedValueOnce(new Error('offline'))
    await open()
    await removePayout()
    olderRead.answer(profile(10000, PAYPAL))
    await flush()

    expect(card()).toBeNull()
    expect(balance()).toBe('100,00 €')
    expect(toastError.mock.calls).toEqual([
      ['Не удалось обновить баланс. Сумма на экране могла устареть.'],
    ])
  })

  it('a payout removed with no read in flight asks the server nothing more', async () => {
    vi.mocked(mastersApi.getMyMasterProfile)
      .mockReset()
      .mockResolvedValueOnce(profile(10000, PAYPAL))
    await open()
    expect(card()).not.toBeNull()

    await removePayout()

    expect(card()).toBeNull()
    expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
  })
})
