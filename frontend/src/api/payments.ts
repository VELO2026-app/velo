// =============================================================================
// VELO Frontend -- Payments API (Phase F5)
// =============================================================================
//
// Typed wrapper for payment endpoints.
//
// Backend endpoints used:
//   POST /api/v1/payments/topup -- top-up request
//
// Top-up goes through velpay; until it is connected the backend refuses
// every top-up with 503 no_payment_service (BE-296). There is no success
// body to read: the caller shows the refusal.
// =============================================================================

import { api } from '@/api/client'
import type { TopupRequest } from '@/api/types'

/** Ask for a balance top-up. Rejects with the backend's refusal. */
export async function createTopup(amountCents: number): Promise<void> {
  const body: TopupRequest = { amount_cents: amountCents }
  await api.post<unknown>('/api/v1/payments/topup', body)
}
