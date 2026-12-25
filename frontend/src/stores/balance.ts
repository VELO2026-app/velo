// =============================================================================
// VELO Frontend -- Balance Store (Phase F4.2)
// =============================================================================
//
// Thin store that exposes the user's balance from the auth store.
//
// Why a separate store:
//   - Single responsibility: balance formatting + refresh logic
//   - Other stores (bookings) can import it without importing auth
//   - Future F5 (topup) will add operations here
//
// Balance source: auth store's user.balance_cents (from GET /users/me).
// refresh() calls authStore.fetchMe() to get the latest balance.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { defineStore } from 'pinia'
import { computed } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { formatMoney } from '@/utils/format'
import { getLocale } from '@/locales'

/** The user's balance, read from the auth store's profile, with formatting and refresh. */
export const useBalanceStore = defineStore('balance', () => {
  const authStore = useAuthStore()

  /** Raw balance in cents (from auth store user object). */
  const balanceCents = computed(() => authStore.user?.balance_cents ?? 0)

  /** The instance's currency (BE-295): every amount of the app is in it. */
  const currency = computed(() => INSTANCE.currency)

  /**
   * Formatted balance string, in the instance's currency and the interface's
   * language: "15,00 €" (ru) and "€15.00" (en) for 1500 minor units of eur.
   * Uses allowZero=true so 0 balance shows as currency, not the free label (i18n:common.free).
   */
  const formattedBalance = computed(() =>
    formatMoney(balanceCents.value, currency.value, getLocale(), true),
  )

  /**
   * Check if user has enough balance for a given amount in cents.
   */
  function hasEnough(amountCents: number): boolean {
    return balanceCents.value >= amountCents
  }

  /**
   * Refresh balance by re-fetching user profile from API.
   *
   * Called after purchase, cancel (refund), or topup to ensure
   * displayed balance matches server state.
   */
  async function refresh(): Promise<boolean> {
    // fetchMe resolves false on a transport failure: the shown balance is then stale.
    return (await authStore.fetchMe()) !== false
  }

  /**
   * Account-boundary reset (platform/session.ts): nothing to clear -- every
   * value here derives from the auth store's user, which the session end
   * clears. Present so the store meets the account-scope contract; state
   * added here later is reset here.
   */
  function $reset(): void {}

  return {
    balanceCents,
    currency,
    formattedBalance,
    hasEnough,
    refresh,
    $reset,
  }
})
