// =============================================================================
// VELO Frontend -- useTopupFlow tests (FE-379)
// =============================================================================
//
// The flow's one rule: the OUTCOME comes only from the backend's status read.
// The seams are @/api/payments (issue + status read) and the balance store
// (refresh). Time is faked: the poll is a setTimeout chain.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, watch, type EffectScope } from 'vue'
import { useTopupFlow, type TopupFlow } from '@/composables/useTopupFlow'
import * as paymentsApi from '@/api/payments'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import type { TopupInvoice, TopupInvoiceStatus } from '@/api/payments'

vi.mock('@/api/payments')

const refresh = vi.fn()
vi.mock('@/stores/balance', () => ({
  useBalanceStore: () => ({ refresh }),
}))

const PAGE = 'https://pay.example.com/#signed.token'

function invoice(overrides: Partial<TopupInvoice> = {}): TopupInvoice {
  return {
    invoice_id: 'inv-1',
    status: 'issued',
    amount_cents: 5000,
    currency: 'uah',
    url: PAGE,
    expires_at: '2026-12-10T12:00:00Z',
    ...overrides,
  }
}

function status(overrides: Partial<TopupInvoiceStatus> = {}): TopupInvoiceStatus {
  return {
    invoice_id: 'inv-1',
    status: 'issued',
    last_code: null,
    amount_cents: 5000,
    currency: 'uah',
    ...overrides,
  }
}

let scope: EffectScope
let flow: TopupFlow

function create(): TopupFlow {
  scope = effectScope()
  const created = scope.run(() => useTopupFlow())
  if (created === undefined) throw new Error('the effect scope is not active')
  flow = created
  return flow
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

const read = vi.mocked(paymentsApi.getTopupInvoice)
const issue = vi.mocked(paymentsApi.createTopup)

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  issue.mockReset().mockResolvedValue(invoice())
  refresh.mockReset().mockResolvedValue(true)
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

describe('start', () => {
  it('issues the invoice for the amount and opens the window', async () => {
    create()
    await flow.start(5000)

    expect(issue).toHaveBeenCalledWith(5000, expect.any(String))
    expect(flow.phase.value).toBe('window')
    expect(flow.invoice.value?.url).toBe(PAGE)
  })

  it('locks the button while the invoice is being issued', async () => {
    let resolve!: (value: TopupInvoice) => void
    issue.mockReturnValue(new Promise((r) => (resolve = r)))
    create()

    const first = flow.start(5000)
    expect(flow.starting.value).toBe(true)
    await flow.start(5000) // a second press is ignored
    expect(issue).toHaveBeenCalledTimes(1)

    resolve(invoice())
    await first
    expect(flow.starting.value).toBe(false)
  })

  it('does nothing outside the form', async () => {
    create()
    await flow.start(5000)
    await flow.start(5000)

    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('rethrows the backend refusal and stays on the form', async () => {
    const refusal = new ApiResponseError(422, 'Out of range', 'amount_out_of_range')
    issue.mockRejectedValue(refusal)
    create()

    await expect(flow.start(5000)).rejects.toBe(refusal)
    expect(flow.phase.value).toBe('form')
    expect(flow.starting.value).toBe(false)
  })

  it('never shows a payment page that is not https', async () => {
    issue.mockResolvedValue(invoice({ url: 'http://pay.example.com/#t' }))
    create()

    await expect(flow.start(5000)).rejects.toThrow(/not https/)
    expect(flow.phase.value).toBe('form')
    expect(flow.invoice.value).toBeNull()
  })
})

describe('a retry that finds the invoice in another state', () => {
  /** Every phase the flow passes through, in order. */
  function trackPhases(): string[] {
    const seen: string[] = []
    scope.run(() => watch(flow.phase, (next) => seen.push(next), { flush: 'sync' }))
    return seen
  }

  it('shows no window for an invoice that is already paid, and asks the backend for the outcome', async () => {
    issue.mockResolvedValue(invoice({ status: 'paid' }))
    read.mockResolvedValue(status({ status: 'paid' }))
    create()
    const seen = trackPhases()

    await flow.start(5000)
    await tick(0)

    expect(seen).not.toContain('window')
    expect(read).toHaveBeenCalledWith('inv-1')
    expect(flow.phase.value).toBe('paid')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('shows no window for an invoice that has expired meanwhile, and says so', async () => {
    issue.mockResolvedValue(invoice({ status: 'expired' }))
    read.mockResolvedValue(status({ status: 'expired', last_code: 'cancelled' }))
    create()
    const seen = trackPhases()

    await flow.start(5000)
    await tick(0)

    expect(seen).not.toContain('window')
    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('expired')
  })

  it('shows no window for a refused invoice, and gives its code', async () => {
    issue.mockResolvedValue(invoice({ status: 'refused' }))
    read.mockResolvedValue(status({ status: 'refused', last_code: 'bad_currency' }))
    create()
    const seen = trackPhases()

    await flow.start(5000)
    await tick(0)

    expect(seen).not.toContain('window')
    expect(flow.failureCode.value).toBe('bad_currency')
  })

  it('does not credit by itself: the status the issue answered with is not an outcome', async () => {
    issue.mockResolvedValue(invoice({ status: 'paid' }))
    read.mockResolvedValue(status()) // the backend read says it is still unpaid
    create()

    await flow.start(5000)
    await tick(0)

    expect(flow.phase.value).toBe('waiting')
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('the Idempotency-Key', () => {
  it('is the same on a retry after a lost answer', async () => {
    issue.mockRejectedValueOnce(new ApiNetworkError())
    create()

    await expect(flow.start(5000)).rejects.toBeInstanceOf(ApiNetworkError)
    await flow.start(5000)

    const [first, second] = issue.mock.calls
    expect(second?.[1]).toBe(first?.[1])
  })

  it('is new on the next press after a refused one', async () => {
    // 422 is a refusal: nothing was written, so the next press is a new write.
    issue.mockRejectedValueOnce(new ApiResponseError(422, 'Out', 'amount_out_of_range'))
    create()

    await expect(flow.start(5000)).rejects.toBeInstanceOf(ApiResponseError)
    await flow.start(5000)

    const [first, second] = issue.mock.calls
    expect(second?.[1]).not.toBe(first?.[1])
  })

  it('is kept after a 503: the backend may have taken the write', async () => {
    issue.mockRejectedValueOnce(new ApiResponseError(503, 'Down', 'no_payment_service'))
    create()

    await expect(flow.start(5000)).rejects.toBeInstanceOf(ApiResponseError)
    await flow.start(5000)

    const [first, second] = issue.mock.calls
    expect(second?.[1]).toBe(first?.[1])
  })

  it('is new for a new press after an issued invoice', async () => {
    create()
    await flow.start(5000)
    flow.reset()
    await flow.start(5000)

    const [first, second] = issue.mock.calls
    expect(second?.[1]).not.toBe(first?.[1])
  })

  it('is new when the amount changed after a lost answer', async () => {
    issue.mockRejectedValueOnce(new ApiNetworkError())
    create()

    await expect(flow.start(5000)).rejects.toBeInstanceOf(ApiNetworkError)
    await flow.start(7000)

    const [first, second] = issue.mock.calls
    expect(second?.[1]).not.toBe(first?.[1])
  })
})

describe('while the window is open', () => {
  it('reads the status of the issued invoice every two seconds', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)

    await tick(1999)
    expect(read).not.toHaveBeenCalled()
    await tick(1)
    expect(read).toHaveBeenCalledWith('inv-1')
    await tick(2000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(flow.phase.value).toBe('window')
  })

  it('goes to paid and refreshes the balance when the backend says paid', async () => {
    read.mockResolvedValue(status({ status: 'paid' }))
    create()
    await flow.start(5000)
    await tick(2000)

    expect(flow.phase.value).toBe('paid')
    expect(refresh).toHaveBeenCalledTimes(1)
    await tick(10000)
    expect(read).toHaveBeenCalledTimes(1) // the poll stopped
  })

  it('goes to failed with the last code when the invoice is refused', async () => {
    read.mockResolvedValue(status({ status: 'refused', last_code: 'bad_currency' }))
    create()
    await flow.start(5000)
    await tick(2000)

    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('bad_currency')
    expect(flow.canReopen.value).toBe(false)
  })

  it('names an expired invoice with no code `expired`', async () => {
    read.mockResolvedValue(status({ status: 'expired' }))
    create()
    await flow.start(5000)
    await tick(2000)

    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('expired')
  })

  it('keeps the window while an unpaid invoice shows a failed attempt (the page shows it itself)', async () => {
    read.mockResolvedValue(status({ last_code: 'declined' }))
    create()
    await flow.start(5000)
    await tick(10000)

    expect(flow.phase.value).toBe('window')
  })

  it('ignores one failed read and keeps asking, a little later', async () => {
    read.mockRejectedValueOnce(new ApiNetworkError()).mockResolvedValue(status())
    create()
    await flow.start(5000)
    await tick(2000 + 3999)
    expect(read).toHaveBeenCalledTimes(1)
    await tick(1)

    expect(read).toHaveBeenCalledTimes(2)
    expect(flow.phase.value).toBe('window')
  })

  it('says the invoice is not found when the backend answers 404', async () => {
    read.mockRejectedValue(new ApiResponseError(404, 'No', 'topup_invoice_not_found'))
    create()
    await flow.start(5000)
    await tick(2000)

    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('topup_invoice_not_found')
    await tick(60000)
    expect(read).toHaveBeenCalledTimes(1) // an invoice that is not ours is not asked for again
  })

  it('never closes the window on our own trouble: failed reads only slow the poll', async () => {
    read.mockRejectedValue(new ApiNetworkError())
    create()
    await flow.start(5000)

    // The gap grows with every failed read: 2, 4, 6, 8, then 10 s at most.
    await tick(30000)
    expect(read).toHaveBeenCalledTimes(5)
    expect(flow.phase.value).toBe('window')
    await tick(10000)
    expect(read).toHaveBeenCalledTimes(6)
    await tick(60000)
    expect(flow.phase.value).toBe('window')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('goes back to the quick poll and reaches paid once the backend answers again', async () => {
    read
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValueOnce(status())
      .mockResolvedValue(status({ status: 'paid' }))
    create()
    await flow.start(5000)
    await tick(2000 + 4000 + 6000) // two failed reads, then an answer
    expect(read).toHaveBeenCalledTimes(3)
    expect(flow.phase.value).toBe('window')

    await tick(2000) // the failures are forgotten: the next gap is two seconds again
    expect(flow.phase.value).toBe('paid')
  })

  it('names an expired invoice by its expiry, not by the code of its last attempt', async () => {
    read.mockResolvedValue(status({ status: 'expired', last_code: 'cancelled' }))
    create()
    await flow.start(5000)
    await tick(2000)

    expect(flow.failureCode.value).toBe('expired')
    expect(flow.canReopen.value).toBe(false)
  })
})

describe('windowClosed', () => {
  it('is waiting, and asks the backend at once', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)
    flow.windowClosed()

    expect(flow.phase.value).toBe('waiting')
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('never credits by itself: a closed window with no paid status is not paid', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(9000)

    expect(flow.phase.value).toBe('waiting')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('goes to paid when the first read after the close says paid', async () => {
    read.mockResolvedValue(status({ status: 'paid' }))
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(0)

    expect(flow.phase.value).toBe('paid')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('does not call a failed attempt at the first read: a stale code must not beat a payment', async () => {
    read
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValueOnce(status({ status: 'paid', last_code: 'declined' }))
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000)

    expect(flow.phase.value).toBe('paid')
  })

  it('calls the attempt failed once the code holds on two reads, and the invoice may be reopened', async () => {
    read.mockResolvedValue(status({ last_code: 'cancelled' }))
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000)

    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('cancelled')
    expect(flow.canReopen.value).toBe(true)
  })

  it('is unconfirmed when nothing came within the waiting budget', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000 * 40)

    expect(flow.phase.value).toBe('unconfirmed')
    expect(read.mock.calls.length).toBeLessThanOrEqual(31)
  })

  it('gives up after five failed reads in a row once the window is closed, claiming nothing', async () => {
    read.mockRejectedValue(new ApiNetworkError())
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000 * 4)

    expect(read).toHaveBeenCalledTimes(5)
    expect(flow.phase.value).toBe('unconfirmed')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not count the failed reads of the open window against the waiting', async () => {
    read.mockRejectedValue(new ApiNetworkError())
    create()
    await flow.start(5000)
    await tick(2000 + 4000 + 6000 + 8000) // four failed reads under the open window
    flow.windowClosed() // the fifth read, the first of the waiting

    await tick(0)
    expect(flow.phase.value).toBe('waiting')
  })

  it('does nothing outside the window phase', async () => {
    create()
    flow.windowClosed()

    expect(flow.phase.value).toBe('form')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('an unpaid invoice whose last attempt failed (a stale code is not an answer)', () => {
  /** Close the window and let the two reads that show the failure pass. */
  async function failedScreen(): Promise<void> {
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000)
    expect(flow.phase.value).toBe('failed')
  }

  it('turns to paid when the payment of a second card reaches the backend after the failure was shown', async () => {
    // First card declined, second card paid, the page closed itself, and the
    // backend heard of the payment only after the second read.
    read
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValue(status({ status: 'paid', last_code: 'declined' }))
    await failedScreen()
    expect(flow.failureCode.value).toBe('declined')

    await tick(5000)

    expect(flow.phase.value).toBe('paid')
    expect(refresh).toHaveBeenCalledTimes(1)
    await tick(30000)
    expect(read).toHaveBeenCalledTimes(3) // the poll stopped at paid
  })

  it('keeps the failure screen while nothing arrives, and rests after about three minutes', async () => {
    read.mockResolvedValue(status({ last_code: 'declined' }))
    await failedScreen()

    await tick(5000 * 40)

    expect(flow.phase.value).toBe('failed')
    expect(read).toHaveBeenCalledTimes(2 + 36)
    await tick(60000)
    expect(read).toHaveBeenCalledTimes(2 + 36)
  })

  it('stops quietly, keeping the failure screen, when five reads in a row fail', async () => {
    read
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockRejectedValue(new ApiNetworkError())
    await failedScreen()

    await tick(5000 * 5)

    expect(read).toHaveBeenCalledTimes(2 + 5)
    expect(flow.phase.value).toBe('failed')
    expect(flow.failureCode.value).toBe('declined')
    await tick(60000)
    expect(read).toHaveBeenCalledTimes(2 + 5)
  })

  it('shows the failure at the end of the waiting budget too, and still lets "paid" replace it', async () => {
    // 29 reads with no code, the 30th the last of the budget with a code.
    let reads = 0
    read.mockImplementation(() => {
      reads += 1
      if (reads < 30) return Promise.resolve(status())
      if (reads === 30) return Promise.resolve(status({ last_code: 'declined' }))
      return Promise.resolve(status({ status: 'paid', last_code: 'declined' }))
    })
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000 * 29)

    expect(reads).toBe(30)
    expect(flow.phase.value).toBe('failed')
    expect(flow.canReopen.value).toBe(true)
    await tick(5000)
    expect(flow.phase.value).toBe('paid')
  })

  it('asks no more on the failure screen of an invoice that has ended', async () => {
    read.mockResolvedValue(status({ status: 'refused', last_code: 'no_method' }))
    create()
    await flow.start(5000)
    await tick(2000)
    expect(flow.phase.value).toBe('failed')

    await tick(60000)

    expect(read).toHaveBeenCalledTimes(1)
  })

  it('shows an invoice that expired meanwhile as expired, and stops asking', async () => {
    read
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValueOnce(status({ last_code: 'declined' }))
      .mockResolvedValue(status({ status: 'expired', last_code: 'declined' }))
    await failedScreen()

    await tick(5000)
    expect(flow.failureCode.value).toBe('expired')
    expect(flow.canReopen.value).toBe(false)
    await tick(60000)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('stops asking when the person leaves the failure screen', async () => {
    read.mockResolvedValue(status({ last_code: 'declined' }))
    await failedScreen()

    flow.reset()
    read.mockClear()
    await tick(60000)

    expect(read).not.toHaveBeenCalled()
  })
})

describe('reopen and reset', () => {
  it('reopen shows the window of the same invoice again', async () => {
    read.mockResolvedValue(status({ last_code: 'declined' }))
    create()
    await flow.start(5000)
    flow.windowClosed()
    await tick(3000)
    expect(flow.phase.value).toBe('failed')

    flow.reopen()

    expect(flow.phase.value).toBe('window')
    expect(flow.failureCode.value).toBeNull()
    expect(flow.invoice.value?.invoice_id).toBe('inv-1')
  })

  it('reopen is refused for an invoice that cannot be paid any more', async () => {
    read.mockResolvedValue(status({ status: 'expired' }))
    create()
    await flow.start(5000)
    await tick(2000)

    flow.reopen()

    expect(flow.phase.value).toBe('failed')
  })

  it('reset goes back to the form and stops asking', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)
    flow.windowClosed()
    flow.reset()
    read.mockClear()
    await tick(10000)

    expect(flow.phase.value).toBe('form')
    expect(flow.invoice.value).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('drops a read that was in flight when the flow was reset', async () => {
    let resolve!: (value: TopupInvoiceStatus) => void
    read.mockReturnValue(new Promise((r) => (resolve = r)))
    create()
    await flow.start(5000)
    await tick(2000)
    flow.reset()
    resolve(status({ status: 'paid' }))
    await tick(0)

    expect(flow.phase.value).toBe('form')
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('scope end', () => {
  it('stops polling when the screen that owns the flow is gone', async () => {
    read.mockResolvedValue(status())
    create()
    await flow.start(5000)
    scope.stop()
    await tick(20000)

    expect(read).not.toHaveBeenCalled()
  })

  it('does not open a window for an invoice that was issued after the screen was gone', async () => {
    let resolve!: (value: TopupInvoice) => void
    issue.mockReturnValue(new Promise((r) => (resolve = r)))
    create()
    const pending = flow.start(5000)
    scope.stop()
    resolve(invoice())
    await pending
    await tick(10000)

    expect(flow.phase.value).toBe('form')
    expect(read).not.toHaveBeenCalled()
  })
})
