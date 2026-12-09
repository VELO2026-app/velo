// =============================================================================
// VELO Frontend -- payments.ts Unit Tests (money-path wrapper, FE-379)
// =============================================================================
//
// The wrapper builds three requests: the options read, the invoice issue with
// its Idempotency-Key, and the invoice status read. Client mocked at the seam
// (@/api/client); ApiResponseError kept real via importOriginal.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createTopup, getTopupInvoice, getTopupOptions } from '@/api/payments'
import { api, ApiResponseError } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  }
})

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
})

describe('getTopupOptions', () => {
  it('GETs the options and returns them as they came', async () => {
    const options = {
      currency: 'uah',
      min_cents: 100,
      max_cents: 1500000,
      channels: [],
      external_hosts: ['pay.agent.example'],
    }
    vi.mocked(api.get).mockResolvedValue(options)

    await expect(getTopupOptions()).resolves.toBe(options)
    expect(api.get).toHaveBeenCalledWith('/api/v1/payments/topup/options')
  })

  it('passes the refusal through to the caller', async () => {
    const refusal = new ApiResponseError(503, 'No method', 'no_payment_method')
    vi.mocked(api.get).mockRejectedValue(refusal)

    await expect(getTopupOptions()).rejects.toBe(refusal)
  })
})

describe('createTopup', () => {
  it('POSTs amount_cents with the Idempotency-Key header', async () => {
    vi.mocked(api.post).mockResolvedValue({ invoice_id: 'inv-1' })

    await createTopup(5000, 'key-1')

    expect(api.post).toHaveBeenCalledWith(
      '/api/v1/payments/topup',
      { amount_cents: 5000 },
      { 'Idempotency-Key': 'key-1' },
    )
  })

  it('returns the issued invoice', async () => {
    const invoice = { invoice_id: 'inv-1', url: 'https://pay.example/#token' }
    vi.mocked(api.post).mockResolvedValue(invoice)

    await expect(createTopup(5000, 'key-1')).resolves.toBe(invoice)
  })

  it('passes the refusal through to the caller', async () => {
    const refusal = new ApiResponseError(422, 'Out of range', 'amount_out_of_range')
    vi.mocked(api.post).mockRejectedValue(refusal)

    await expect(createTopup(5000, 'key-1')).rejects.toBe(refusal)
  })
})

describe('getTopupInvoice', () => {
  it('GETs the invoice by id', async () => {
    const status = { invoice_id: 'inv-1', status: 'paid', last_code: null }
    vi.mocked(api.get).mockResolvedValue(status)

    await expect(getTopupInvoice('inv-1')).resolves.toBe(status)
    expect(api.get).toHaveBeenCalledWith('/api/v1/payments/topup/inv-1')
  })

  it('encodes the id into one path segment', async () => {
    vi.mocked(api.get).mockResolvedValue({})

    await getTopupInvoice('a?b#c')

    expect(api.get).toHaveBeenCalledWith('/api/v1/payments/topup/a%3Fb%23c')
  })
})
