// =============================================================================
// VELO Frontend -- PackagePurchaseModal tests (FE-437)
// =============================================================================
//
// MONEY: one press buys one package. What is pinned: the double press, the
// Idempotency-Key of a repeat after an unknown outcome (the same, also after
// leaving the page) and after a refusal (a new one), the locked number while
// the answer is unknown, and the words of the refusals the server answers with.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import PackagePurchaseModal from '@/views/user/packages/PackagePurchaseModal.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import { notifySessionEnd } from '@/platform/session'
import { createTestI18n } from '@/locales/testing'
import type { PracticeResponse } from '@/api/types'

const harness = vi.hoisted(() => ({
  buyPackage:
    vi.fn<(practiceId: string, sessions: number, idempotencyKey: string) => Promise<unknown>>(),
  routerPush: vi.fn(),
  onBought: vi.fn(),
  onClose: vi.fn(),
  userId: 'me',
}))

vi.mock('@/api/packages', () => ({ buyPackage: harness.buyPackage }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: harness.userId } }) }))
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

/** Leave the page and come back: a new component over the same tab. */
async function revisit(): Promise<void> {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  await mount()
}

/** A new error on every call: one object thrown twice could carry state over. */
const refuse = (status: number, code: string, extra: Record<string, unknown> = {}): void => {
  harness.buyPackage.mockImplementation(() => Promise.reject(refusal(status, code, extra)))
}

const problem = (): string => byId('package-problem')?.textContent ?? ''

beforeEach(() => {
  harness.userId = 'me'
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

  it('a server failure is no answer: the same key, the number locked', async () => {
    refuse(503, 'internal_error')
    await mount()
    await click('package-buy')
    expect(problem()).toContain('Нет ответа от сервера')
    expect(field().disabled).toBe(true)
    await click('package-buy')
    expect(keyOf(1)).toBe(keyOf(0))
  })

  it('an unanswered purchase survives leaving the page', async () => {
    harness.buyPackage.mockRejectedValueOnce(new ApiNetworkError())
    harness.buyPackage.mockResolvedValueOnce({})
    await mount()
    await click('package-more')
    await click('package-buy')
    await revisit()

    expect(problem()).toContain('Нет ответа от сервера')
    expect(field().value).toBe('3')
    expect(field().disabled).toBe(true)
    await click('package-buy')
    expect(harness.buyPackage.mock.calls[1]?.slice(0, 2)).toEqual(['p1', 3])
    expect(keyOf(1)).toBe(keyOf(0))

    // Answered: the next visit starts clean.
    await revisit()
    expect(byId('package-problem')).toBeNull()
    expect(field().disabled).toBe(false)
  })

  it('a purchase still in flight when the page is left keeps its key', async () => {
    harness.buyPackage.mockReturnValue(new Promise(() => {}))
    await mount()
    await click('package-buy')
    await revisit()
    await click('package-buy')
    expect(keyOf(1)).toBe(keyOf(0))
  })

  it('a refused retry of an unanswered purchase ends the attempt', async () => {
    harness.buyPackage.mockRejectedValueOnce(new ApiNetworkError())
    await mount()
    await click('package-buy')
    refuse(400, 'insufficient_balance')
    await click('package-buy')
    expect(field().disabled).toBe(false)
    await revisit()
    expect(byId('package-problem')).toBeNull()
  })

  it('a refusal that says nothing about the sent attempt keeps it', async () => {
    harness.buyPackage.mockRejectedValueOnce(new ApiNetworkError())
    await mount()
    await click('package-buy')
    // Rate limited before the route looked the key up.
    refuse(429, 'too_many_requests')
    await click('package-buy')
    expect(field().disabled).toBe(true)
    await click('package-buy')
    expect(keyOf(2)).toBe(keyOf(0))
  })

  it('another account neither sees nor keeps it', async () => {
    harness.buyPackage.mockRejectedValue(new ApiNetworkError())
    await mount()
    await click('package-buy')

    harness.userId = 'other'
    await revisit()
    expect(byId('package-problem')).toBeNull()

    harness.userId = 'me'
    await revisit()
    expect(byId('package-problem')).toBeNull()
  })

  it('sign-out forgets it', async () => {
    harness.buyPackage.mockRejectedValue(new ApiNetworkError())
    await mount()
    await click('package-buy')
    notifySessionEnd('logout')
    await revisit()
    expect(byId('package-problem')).toBeNull()
  })

  it('a refusal for lack of money offers the top-up; the next press is a new attempt', async () => {
    refuse(400, 'insufficient_balance')
    await mount()
    await click('package-buy')
    expect(byId('package-problem')?.textContent).toContain('не хватает денег')
    await click('package-buy')
    expect(keyOf(1)).not.toBe(keyOf(0))

    await click('package-topup')
    expect(harness.routerPush).toHaveBeenCalledWith({ name: 'user-topup' })
  })

  it('over the limit: the field takes the greatest number and says it', async () => {
    refuse(400, 'package_sessions_over_limit', { max_sessions: 3 })
    await mount()
    await click('package-more')
    await click('package-more')
    await click('package-buy')
    expect(field().value).toBe('3')
    expect(byId('package-problem')?.textContent).toContain('не больше 3')
    expect((byId('package-more') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a conflicting key is dropped, so the next press is not refused again', async () => {
    refuse(409, 'idempotency_conflict')
    await mount()
    await click('package-buy')
    await click('package-buy')
    expect(keyOf(1)).not.toBe(keyOf(0))
  })
})
