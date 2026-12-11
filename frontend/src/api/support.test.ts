// =============================================================================
// VELO Frontend -- api/support.ts Unit Tests (FE-104 / FE-100)
// =============================================================================
//
// Same pattern as api/schools.test.ts: mocks @/api/client (the HTTP
// seam), calls the REAL wrappers, and asserts the exact URL, body and headers
// each one sends. The screen tests mock @/api/support entirely, so the wire
// shape of the ticket routes (BE-162 section 7) is closed here: the
// Idempotency-Key header of the form's call, the absence of a status filter
// on the admin list, the one-ticket read and the status change.
//
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  SUPPORT_CLOSING_STATUSES,
  SUPPORT_SPAM_RETENTION_MS,
  assignTicket,
  claimSupportThread,
  createTicket,
  getAdminSupportMessages,
  getAdminTicket,
  getSupportStats,
  getSupportTabCounts,
  listAdminTickets,
  listPendingRatings,
  rateTicket,
  releaseTicket,
  reopenTicket,
  retrySupportTranslation,
  sendAdminSupportReply,
  setTicketStatus,
  spamWithinRetention,
} from '@/api/support'
import { api } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    },
  }
})

const S = '/api/v1/support'

beforeEach(() => {
  vi.mocked(api.get).mockReset().mockResolvedValue({})
  vi.mocked(api.post).mockReset().mockResolvedValue({})
})

describe('createTicket -- the form appeal', () => {
  it('POSTs {topic, body} to /support/tickets with the appeal Idempotency-Key', async () => {
    await createTicket('complaint_user', 'Текст', 'key-abc')

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith(
      `${S}/tickets`,
      { topic: 'complaint_user', body: 'Текст' },
      { 'Idempotency-Key': 'key-abc' },
    )
  })
})

describe('admin -- the ticket routes', () => {
  it('listAdminTickets sends limit only -- no status, so spam stays out by default', async () => {
    await listAdminTickets()

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=20`)
  })

  it('listAdminTickets passes the cursor through', async () => {
    await listAdminTickets({ cursor: 'c2' })

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=20&cursor=c2`)
  })

  it('categories go as a REPEATED `category` -- "any of these" (BE-162 fix 2)', async () => {
    await listAdminTickets({ categories: ['complaint_master', 'complaint_user'] })

    expect(api.get).toHaveBeenCalledWith(
      `${S}/tickets?limit=20&category=complaint_master&category=complaint_user`,
    )
  })

  it('an empty category list sends no `category` at all', async () => {
    await listAdminTickets({ categories: [] })

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=20`)
  })

  it('ratings go as a REPEATED `rating` -- "any of these", `none` included (delivery 3)', async () => {
    await listAdminTickets({ ratings: ['4', '5'] })

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=20&rating=4&rating=5`)
  })

  it('an empty rating list sends no `rating` at all', async () => {
    await listAdminTickets({ ratings: [] })

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=20`)
  })

  it('status, the day bounds (URL-encoded offsets), cursor and limit all reach the URL', async () => {
    await listAdminTickets({
      categories: ['tech'],
      status: 'spam',
      createdFrom: '2026-10-20T00:00:00.000+02:00',
      createdTo: '2026-10-21T00:00:00.000+02:00',
      cursor: 'c9',
      limit: 5,
    })

    const url = vi.mocked(api.get).mock.calls[0]?.[0] ?? ''
    const qs = new URLSearchParams(url.split('?')[1])
    expect(url.startsWith(`${S}/tickets?`)).toBe(true)
    expect(qs.get('limit')).toBe('5')
    expect(qs.getAll('category')).toEqual(['tech'])
    expect(qs.get('status')).toBe('spam')
    expect(qs.get('created_from')).toBe('2026-10-20T00:00:00.000+02:00')
    expect(qs.get('created_to')).toBe('2026-10-21T00:00:00.000+02:00')
    expect(qs.get('cursor')).toBe('c9')
    // The `+` of the offset must survive the wire: raw it would read as a space.
    expect(url).toContain('created_from=2026-10-20T00%3A00%3A00.000%2B02%3A00')
  })

  it('getAdminTicket reads ONE ticket by its id and hands back `opener_context` as the API wrote it', async () => {
    const context = {
      role: 'master',
      practices_count: 4,
      next_practice_at: '2026-12-20T10:00:00+00:00',
      paid_cents: 50000,
      currency: 'uah',
      tickets_count: 2,
    }
    vi.mocked(api.get).mockResolvedValue({ id: 't_9', opener_context: context })

    const read = await getAdminTicket('t_9')

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets/t_9`)
    expect(read.opener_context).toEqual(context)
  })

  it("listAdminTickets hands back the tabs' `counts` of the answer", async () => {
    const counts = { open: 135, mine: 12, closed: 4021 }
    vi.mocked(api.get).mockResolvedValue({ tickets: [], next_cursor: null, counts })

    expect((await listAdminTickets()).counts).toEqual(counts)
  })

  it('getSupportTabCounts reads the totals from one row of the list under the filters alone', async () => {
    const counts = { open: 3, mine: 1, closed: 9 }
    vi.mocked(api.get).mockResolvedValue({ tickets: [], next_cursor: null, counts })

    const read = await getSupportTabCounts({
      categories: ['complaint_master', 'complaint_user'],
      ratings: ['5', 'none'],
      createdFrom: '2026-10-20T00:00:00.000+02:00',
      createdTo: '2026-10-21T00:00:00.000+02:00',
    })

    expect(read).toEqual(counts)
    const url = String(vi.mocked(api.get).mock.calls[0]?.[0])
    const qs = new URLSearchParams(url.split('?')[1])
    expect(qs.get('limit')).toBe('1')
    expect(qs.getAll('category')).toEqual(['complaint_master', 'complaint_user'])
    expect(qs.getAll('rating')).toEqual(['5', 'none'])
    expect(qs.get('created_from')).toBe('2026-10-20T00:00:00.000+02:00')
    expect(qs.get('created_to')).toBe('2026-10-21T00:00:00.000+02:00')
    // The totals are under the filters and no other: never a status, the holder or a page.
    expect(qs.has('status')).toBe(false)
    expect(qs.has('claimed_by_me')).toBe(false)
    expect(qs.has('cursor')).toBe(false)
  })

  it('getSupportTabCounts without filters sends the page size only', async () => {
    vi.mocked(api.get).mockResolvedValue({ tickets: [], next_cursor: null, counts: {} })

    await getSupportTabCounts()

    expect(api.get).toHaveBeenCalledWith(`${S}/tickets?limit=1`)
  })

  it('setTicketStatus POSTs {status} to the ticket status route', async () => {
    await setTicketStatus('t_9', 'duplicate')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/status`, { status: 'duplicate' })
  })

  it('the closing statuses are the four the backend accepts, in the card order', () => {
    expect(SUPPORT_CLOSING_STATUSES).toEqual(['resolved', 'rejected', 'duplicate', 'spam'])
  })
})

describe('admin -- the handover routes (BE-162 delivery 2, FE-108)', () => {
  it('assignTicket POSTs {assignee} to the assign route', async () => {
    await assignTicket('t_9', 'a_1')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/assign`, { assignee: 'a_1' })
  })

  it('releaseTicket POSTs to the release route with NO body', async () => {
    await releaseTicket('t_9')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/release`)
  })

  it('reopenTicket POSTs to the reopen route with NO body -- «вернуть в работу» and «не спам» are one route', async () => {
    await reopenTicket('t_9')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/reopen`)
  })
})

describe('spamWithinRetention -- «не спам» is offered while the verdict is young', () => {
  const NOW = Date.parse('2026-10-28T12:00:00Z')
  const DAY_MS = 24 * 60 * 60 * 1000

  it('the retention is the owner-ruled 30 days', () => {
    expect(SUPPORT_SPAM_RETENTION_MS).toBe(30 * DAY_MS)
  })

  it('a fresh verdict is within the retention', () => {
    expect(spamWithinRetention('2026-10-28T11:00:00Z', NOW)).toBe(true)
  })

  it('a verdict exactly 30 days old is NOT offered -- the backend refuses `<= cutoff`', () => {
    expect(spamWithinRetention('2026-09-28T12:00:00Z', NOW)).toBe(false)
  })

  it('a verdict one day past the retention is not offered', () => {
    expect(spamWithinRetention('2026-09-27T12:00:00Z', NOW)).toBe(false)
  })

  it('an unparsable date is not offered', () => {
    expect(spamWithinRetention('not a date', NOW)).toBe(false)
  })
})

describe('admin -- the thread routes keyed by the ticket id (unchanged)', () => {
  it('getAdminSupportMessages reads the feed', async () => {
    await getAdminSupportMessages('t_9')

    expect(api.get).toHaveBeenCalledWith(`${S}/threads/t_9/messages?limit=50`)
  })

  it('getAdminSupportMessages with a signal reads one page by its cursor, cancellable', async () => {
    const { signal } = new AbortController()
    await getAdminSupportMessages('t_9', 100, 'c_2', signal)

    expect(api.request).toHaveBeenCalledWith(
      'GET',
      `${S}/threads/t_9/messages?limit=100&cursor=c_2`,
      { signal },
    )
    expect(api.get).not.toHaveBeenCalled()
  })

  it('sendAdminSupportReply POSTs {body} under the attempt key', async () => {
    await sendAdminSupportReply('t_9', 'Ответ', 'key-1')

    expect(api.post).toHaveBeenCalledWith(
      `${S}/threads/t_9/messages`,
      { body: 'Ответ' },
      { 'Idempotency-Key': 'key-1' },
    )
  })

  it('claimSupportThread POSTs the claim', async () => {
    await claimSupportThread('t_9')

    expect(api.post).toHaveBeenCalledWith(`${S}/threads/t_9/claim`, {})
  })

  it('retrySupportTranslation POSTs to the message translation retry route (BE-166)', async () => {
    await retrySupportTranslation('t_9', 'm_3')

    expect(api.post).toHaveBeenCalledWith(`${S}/threads/t_9/messages/m_3/translation/retry`, {})
  })
})

describe("the person's rating (BE-162 delivery 3)", () => {
  it('listPendingRatings reads the pending list', async () => {
    await listPendingRatings()

    expect(api.get).toHaveBeenCalledWith(`${S}/ratings/pending`)
  })

  it('rateTicket POSTs {stars, comment} to the ticket rating route', async () => {
    await rateTicket('t_9', 4, ' Быстро помогли ')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/rating`, {
      stars: 4,
      comment: 'Быстро помогли',
    })
  })

  it('a blank comment goes as null, not as an empty string', async () => {
    await rateTicket('t_9', 5, '   ')

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/rating`, {
      stars: 5,
      comment: null,
    })
  })

  it('no comment at all goes as null too', async () => {
    await rateTicket('t_9', 3)

    expect(api.post).toHaveBeenCalledWith(`${S}/tickets/t_9/rating`, { stars: 3, comment: null })
  })
})

describe('admin -- the period statistics (BE-162 delivery 3)', () => {
  it('getSupportStats sends both edges, URL-encoded as-is', async () => {
    await getSupportStats('2026-10-01T00:00:00.000+02:00', '2026-11-01T00:00:00.000+02:00')

    const url = vi.mocked(api.get).mock.calls[0]?.[0] ?? ''
    expect(url.startsWith(`${S}/stats?`)).toBe(true)
    const qs = new URLSearchParams(url.split('?')[1])
    expect(qs.get('created_from')).toBe('2026-10-01T00:00:00.000+02:00')
    expect(qs.get('created_to')).toBe('2026-11-01T00:00:00.000+02:00')
  })
})
