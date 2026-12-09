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
// The response shapes below follow the contract proposal of FE-379 / BE-312
// (09.12). They are NOT in generated.ts yet; when BE-312 lands, the generated
// models replace these and api-type-dupes names the duplicates.
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import { path } from '@/api/path'
import type { TopupRequest } from '@/api/types'

/** Who pays a channel's fee: `person` on top of the invoice amount, `instance` out of it. */
export type TopupFeePayer = 'person' | 'instance'

/** A channel's fee: `amount * percent / 100 + fixed_cents`, rounded up to a minor unit. */
export interface TopupFee {
  /** A decimal number as a string ("1.5"). */
  percent: string
  fixed_cents: number
  payer: TopupFeePayer
}

/** A way to pay, as velpay's profile lists it; the person picks one on velpay's page. */
export interface TopupChannel {
  /** Opaque and stable. */
  id: string
  /** `card`, `apple_pay`, `google_pay`, `qr`; the list grows, so unknown kinds are normal. */
  kind: string
  min_cents: number
  max_cents: number
  fee: TopupFee
}

/** GET /api/v1/payments/topup/options -- what the top-up form may offer. */
export interface TopupOptions {
  /** The instance's currency, lowercase ISO 4217. */
  currency: string
  /** Smallest invoice amount any channel accepts; null with no available channel. */
  min_cents: number | null
  /** Largest invoice amount any channel accepts; null with no available channel. */
  max_cents: number | null
  channels: TopupChannel[]
  /** Hosts of the payment agents' pages velpay may ask the app to open outside it. */
  external_hosts: string[]
}

/** The state of a top-up invoice at the backend. */
export type TopupInvoiceState = 'issued' | 'paid' | 'expired' | 'refused'

/** POST /api/v1/payments/topup -- an issued invoice. */
export interface TopupInvoice {
  invoice_id: string
  status: TopupInvoiceState
  amount_cents: number
  currency: string
  /** The payment page: velpay's address, `#`, the signed invoice. Shown in the window. */
  url: string
  expires_at: string
}

/** The status read of one invoice (`GET /api/v1/payments/topup/{invoice_id}`) -- where an invoice stands. */
export interface TopupInvoiceStatus {
  invoice_id: string
  status: TopupInvoiceState
  /** The code of the last refusal or failed attempt (velpay contract, section 6); null when none. */
  last_code: string | null
  amount_cents: number
  currency: string
}

/** Read the amount limits and channels of the top-up. Rejects with the backend's refusal. */
export function getTopupOptions(): Promise<TopupOptions> {
  return api.get<TopupOptions>('/api/v1/payments/topup/options')
}

/**
 * Issue a top-up invoice. Rejects with the backend's refusal.
 *
 * @param amountCents - The amount to top up, in minor units of the instance's currency.
 * @param idempotencyKey - One key per attempt: a retry after a lost answer passes it
 *   again and gets the same invoice; a new press of the button mints a new one.
 */
export function createTopup(amountCents: number, idempotencyKey: string): Promise<TopupInvoice> {
  const body: TopupRequest = { amount_cents: amountCents }
  return postIdempotent<TopupInvoice>('/api/v1/payments/topup', body, idempotencyKey)
}

/** Read where an invoice stands (`GET /api/v1/payments/topup/{invoice_id}`). Rejects 404 `topup_invoice_not_found` for an invoice that is not the person's. */
export function getTopupInvoice(invoiceId: string): Promise<TopupInvoiceStatus> {
  return api.get<TopupInvoiceStatus>(path`/api/v1/payments/topup/${invoiceId}`)
}
