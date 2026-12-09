// =============================================================================
// VELO Frontend -- Payments API (Phase F5; velpay top-up, FE-379)
// =============================================================================
//
// Typed wrapper for the top-up endpoints. The top-up goes through velpay: the
// backend issues an invoice and answers with the address of velpay's payment
// page; the frontend shows that page in a window over the app (VelpayWindow)
// and waits for the invoice's outcome at the backend, never at velpay.
//
// Backend endpoints used (BE-312; the whole group answers 404 while the
// instance's `payments` option is off). Money is whole minor units, one
// lowercase `currency`:
//   GET  /api/v1/payments/topup/options        -- limits, channels, trusted hosts
//   POST /api/v1/payments/topup                -- issue an invoice
//   GET  /api/v1/payments/topup/{invoice_id}   -- the invoice's status
//
// The response shapes are the backend's own (generated.ts, BE-312); the names
// below are the screen's vocabulary for them.
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import { path } from '@/api/path'
import type {
  TopupInvoiceResponse,
  TopupInvoiceStatusResponse,
  TopupOptionsResponse,
  TopupRequest,
} from '@/api/types'

/** GET /api/v1/payments/topup/options -- what the top-up form may offer: limits (null with no available channel), channels, the hosts velpay may ask the app to open. */
export type TopupOptions = TopupOptionsResponse

/** POST /api/v1/payments/topup -- an invoice, the same for the same Idempotency-Key in whatever state it is now; `url` is velpay's page, `#`, the signed invoice. */
export type TopupInvoice = TopupInvoiceResponse

/** The state of a top-up invoice at the backend. */
export type TopupInvoiceState = TopupInvoice['status']

/** The status read of one invoice (`GET /api/v1/payments/topup/{invoice_id}`) -- where an invoice stands, and the code of its last failed attempt (velpay contract, section 6). */
export type TopupInvoiceStatus = TopupInvoiceStatusResponse

/** Read the amount limits and channels of the top-up. Rejects with the backend's refusal. */
export function getTopupOptions(): Promise<TopupOptions> {
  return api.get<TopupOptions>('/api/v1/payments/topup/options')
}

/**
 * Issue a top-up invoice. Rejects with the backend's refusal.
 *
 * @param amountCents - The amount to top up, in minor units of the instance's currency.
 * @param idempotencyKey - One key per attempt: a retry after a lost answer passes it
 *   again and gets the same invoice (in the state it is in now); a new press of the
 *   button mints a new one.
 */
export function createTopup(amountCents: number, idempotencyKey: string): Promise<TopupInvoice> {
  const body: TopupRequest = { amount_cents: amountCents }
  return postIdempotent<TopupInvoice>('/api/v1/payments/topup', body, idempotencyKey)
}

/** Read where an invoice stands (`GET /api/v1/payments/topup/{invoice_id}`). Rejects 404 `topup_invoice_not_found` for an invoice that is not the person's. */
export function getTopupInvoice(invoiceId: string): Promise<TopupInvoiceStatus> {
  return api.get<TopupInvoiceStatus>(path`/api/v1/payments/topup/${invoiceId}`)
}
