// =============================================================================
// VELO Frontend -- PackagePurchaseModal tests (FE-437)
// =============================================================================
//
// MONEY: one press buys one package. What is pinned: the double press, the
// Idempotency-Key of a repeat after an unknown outcome (the same) and after a
// refusal (a new one), the locked number while the answer is unknown, and the
// words of the refusals the server answers with.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import PackagePurchaseModal from '@/views/user/packages/PackagePurchaseModal.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import { createTestI18n } from '@/locales/testing'
import type { PracticeResponse } from '@/api/types'

const harness = vi.hoisted(() => ({
  buyPackage:
    vi.fn<(practiceId: string, sessions: number, idempotencyKey: string) => Promise<unknown>>(),
  routerPush: vi.fn(),
  onBought: vi.fn(),
  onClose: vi.fn(),
}))

vi.mock('@/api/packages', () => ({ buyPackage: harness.buyPackage }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: harness.routerPush }) }))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))
vi.mock('@/stores/balance', () => ({
  useBalanceStore: () => ({ refresh: vi.fn(), formattedBalance: '10,00 €' }),
}))

const PRACTICE = {
  id: 'p1',
  master_id: 'm1',
  master_name: 'Мастер',
  price_cents: 1500,
  currency: 'EUR',
} as PracticeResponse

let app: App | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

async function mount(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () =>
      h(PackagePurchaseModal, {
        practice: PRACTICE,
        open: true,
        onBought: harness.onBought,
        onClose: harness.onClose,
      }),
  })
  app.use(createTestI18n()).use(createPinia())
  app.mount(host)
  await flush()
}

const byId = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`)

function field(): HTMLInputElement {
  const found = document.querySelector('input')
  if (!found) throw new Error('no number field')
  return found
}

async function click(id: string): Promise<void> {
  const element = byId(id)
  expect(element, id).not.toBeNull()
  element?.click()
  await flush()
}

function refusal(status: number, code: string, extra: Record<string, unknown> = {}) {
  const error = new ApiResponseError(status, 'raw', code)
  error.extra = extra
  return error
}

const keyOf = (call: number): string => harness.buyPackage.mock.calls[call]?.[2] ?? ''

beforeEach(() => {
  harness.buyPackage.mockReset()
  harness.routerPush.mockClear()
  harness.onBought.mockClear()
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('PackagePurchaseModal', () => {
  it('writes the charge as N × price and adds nothing up', async () => {
    await mount()
    expect(byId('package-charge')?.textContent?.trim()).toMatch(/^2\s×\s15,00/)
    await click('package-more')
    expect(byId('package-charge')?.textContent?.trim()).toMatch(/^3\s×\s15,00/)
    expect(document.body.textContent).not.toContain('45,00')
  })

  it('a double press buys one package', async () => {
    let answer: (value: unknown) => void = () => {}
    harness.buyPackage.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await mount()
    byId('package-buy')?.click()
    byId('package-buy')?.click()
    await flush()
    expect(harness.buyPackage).toHaveBeenCalledTimes(1)
    answer({})
    await flush()
    expect(harness.onBought).toHaveBeenCalledTimes(1)
  })

  it('an unanswered purchase repeats with the same key and a locked number', async () => {
    harness.buyPackage.mockRejectedValueOnce(new ApiNetworkError())
    harness.buyPackage.mockResolvedValueOnce({})
    await mount()
    await click('package-buy')
    expect(byId('package-problem')?.textContent).toContain('деньги не спишутся дважды')
    expect((byId('package-more') as HTMLButtonElement).disabled).toBe(true)
    expect(field().disabled).toBe(true)

    await click('package-buy')
    expect(keyOf(1)).toBe(keyOf(0))
    expect(harness.onBought).toHaveBeenCalledTimes(1)
  })

  it('a refusal for lack of money offers the top-up; the next press is a new attempt', async () => {
    harness.buyPackage.mockRejectedValue(refusal(400, 'insufficient_balance'))
    await mount()
    await click('package-buy')
    expect(byId('package-problem')?.textContent).toContain('не хватает денег')
    await click('package-buy')
    expect(keyOf(1)).not.toBe(keyOf(0))

    await click('package-topup')
    expect(harness.routerPush).toHaveBeenCalledWith({ name: 'user-topup' })
  })

  it('over the limit: the field takes the greatest number and says it', async () => {
    harness.buyPackage.mockRejectedValue(
      refusal(400, 'package_sessions_over_limit', { max_sessions: 3 }),
    )
    await mount()
    await click('package-more')
    await click('package-more')
    await click('package-buy')
    expect(field().value).toBe('3')
    expect(byId('package-problem')?.textContent).toContain('не больше 3')
    expect((byId('package-more') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a conflicting key is dropped, so the next press is not refused again', async () => {
    harness.buyPackage.mockRejectedValue(refusal(409, 'idempotency_conflict'))
    await mount()
    await click('package-buy')
    await click('package-buy')
    expect(keyOf(1)).not.toBe(keyOf(0))
  })
})
