// =============================================================================
// VELO Frontend -- payments.ts Unit Tests (T1 stage 1 -- money-path wrapper)
// =============================================================================
//
// createTopup asks the backend for a top-up. Until velpay is connected the
// backend refuses every top-up with 503 no_payment_service (BE-296), so the
// wrapper's contract is the request it builds and that the refusal reaches
// the caller as the real ApiResponseError. Client mocked at the seam
// (@/api/client); ApiResponseError kept real via importOriginal.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createTopup } from '@/api/payments'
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

describe('createTopup', () => {
  beforeEach(() => {
    vi.mocked(api.post).mockReset()
  })

  it('POSTs to /api/v1/payments/topup with amount_cents in the body', async () => {
    vi.mocked(api.post).mockResolvedValue(undefined)

    await createTopup(5000)

    expect(api.post).toHaveBeenCalledWith('/api/v1/payments/topup', { amount_cents: 5000 })
  })

  it('passes the refusal through to the caller', async () => {
    const refusal = new ApiResponseError(
      503,
      'No payment service is available',
      'no_payment_service',
    )
    vi.mocked(api.post).mockRejectedValue(refusal)

    await expect(createTopup(5000)).rejects.toBe(refusal)
  })
})
