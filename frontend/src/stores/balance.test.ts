// =============================================================================
// VELO Frontend -- the balance store (FE-531)
// =============================================================================
// The balance is written in the language of the interface, and a change of the
// language rewrites it at once.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import i18n from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { useBalanceStore } from '@/stores/balance'
import type { UserResponse } from '@/api/types'

const startLocale = i18n.global.locale.value

beforeEach(() => {
  setActivePinia(createPinia())
  useAuthStore().user = { balance_cents: 1500 } as UserResponse
})

afterEach(() => {
  i18n.global.locale.value = startLocale
})

describe('formattedBalance', () => {
  it('follows the language of the interface', () => {
    const balance = useBalanceStore()

    i18n.global.locale.value = 'ru'
    expect(balance.formattedBalance).toBe('15,00\u00a0€')

    i18n.global.locale.value = 'en'
    expect(balance.formattedBalance).toBe('€15.00')
  })
})
