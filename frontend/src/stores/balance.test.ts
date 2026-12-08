// =============================================================================
// VELO Frontend -- stores/balance.ts Unit Tests
// =============================================================================
//
// FE-359: the balance is written in the interface language, like every other
// amount, and follows a language switch without a reload. The expected strings
// are for the test instance's currency (VITE_CURRENCY=eur); Intl groups with
// U+00A0 in ru and uk.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { setLocale } from '@/locales'
import { useBalanceStore } from '@/stores/balance'

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { balance_cents: 160050 } }),
}))

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(async () => {
  await setLocale('ru')
})

describe('useBalanceStore.formattedBalance', () => {
  it('follows the interface language, switched while the store lives', async () => {
    const balance = useBalanceStore()
    expect(balance.formattedBalance).toBe('1\u00a0600,50\u00a0€')

    await setLocale('en')

    expect(balance.formattedBalance).toBe('€1,600.50')
  })
})
