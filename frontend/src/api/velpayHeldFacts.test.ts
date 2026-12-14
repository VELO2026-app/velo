// =============================================================================
// VELO Frontend -- the held payment facts data layer tests (FE-392, FE-439)
// =============================================================================
//
// A normal build asks the API (BE-330): the filters as the server names them,
// the mark as a PUT. A demo build answers with invented facts instead; the demo
// stands in for the backend, so its own facts must hang together the way the
// server makes them: what it joins and reads out of a fact agrees with the fact
// itself, and the mark follows the server's rule. That the demo chunk is absent
// from a built dist/ is the build matrix's check (HELD_DEMO_MARKER).
// =============================================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import type { AdminHeldFact } from '@/api/types'
import { HELD_FACT_REASONS, getHeldFacts, setHeldFactRefunded } from '@/api/velpayHeldFacts'
// @ts-expect-error -- *.mjs modules carry no type information
import { HELD_DEMO_MARKER } from '../../scripts/build-matrix.mjs'
import { applyInstanceConfig } from '@/platform/instance'

const BASE = '/api/v1/admin/velpay/held-facts'
const EVERY = { reason: '', leftToRefund: false } as const
const LEFT = { reason: '', leftToRefund: true } as const

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  applyInstanceConfig(null)
})

describe('a normal build asks the API', () => {
  it.each([
    ['every fact', EVERY, 20, 0, '?limit=20&offset=0'],
    [
      'one reason',
      { reason: 'overpaid', leftToRefund: false },
      20,
      40,
      '?reason=overpaid&limit=20&offset=40',
    ],
    // `refunded=false` alone would list facts that carried no money too.
    ['what is left to refund', LEFT, 20, 0, '?refundable=true&refunded=false&limit=20&offset=0'],
    [
      'both filters',
      { reason: 'unknown_key', leftToRefund: true },
      1,
      0,
      '?reason=unknown_key&refundable=true&refunded=false&limit=1&offset=0',
    ],
  ] as const)('reads %s', async (_name, filter, limit, offset, query) => {
    const page = { items: [], total: 0, limit, offset }
    const get = vi.spyOn(api, 'get').mockResolvedValue(page)

    await expect(getHeldFacts(filter, limit, offset)).resolves.toBe(page)

    expect(get.mock.calls).toEqual([[`${BASE}${query}`]])
  })

  it.each([true, false])(
    'puts the mark %s on the fact and gives back the answer',
    async (refunded) => {
      const answer = { id: 'f1' }
      const put = vi.spyOn(api, 'put').mockResolvedValue(answer)

      await expect(setHeldFactRefunded('f1', refunded)).resolves.toBe(answer)

      expect(put.mock.calls).toEqual([[`${BASE}/f1`, { refunded }]])
    },
  )
})

describe('the demo held facts', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    // The demo keeps its marks in the module: each test gets its own.
    vi.resetModules()
  })

  async function every(): Promise<AdminHeldFact[]> {
    return (await getHeldFacts(EVERY, 100, 0)).items
  }

  it('pages: a page is a slice of the whole, the total is the whole', async () => {
    const all = await every()
    const second = await getHeldFacts(EVERY, 10, 10)

    expect(second.items.map((f) => f.id)).toEqual(all.slice(10, 20).map((f) => f.id))
    expect(second).toMatchObject({ total: all.length, limit: 10, offset: 10 })
    expect(all.length).toBeGreaterThan(20)
  })

  it('lists the newest first, every moment in the past', async () => {
    const all = await every()

    const times = all.map((f) => Date.parse(f.held_at))
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(Math.max(...times)).toBeLessThan(Date.now())
  })

  it('filters by one reason: only that reason, and the total counts only it', async () => {
    const page = await getHeldFacts({ reason: 'overpaid', leftToRefund: false }, 3, 0)

    expect(page.items).toHaveLength(3)
    expect(page.items.every((f) => f.reason === 'overpaid')).toBe(true)
    expect(page.total).toBe((await every()).filter((f) => f.reason === 'overpaid').length)
  })

  it('shows every reason there is, so none is a screen nobody has seen', async () => {
    const reasons = new Set((await every()).map((f) => f.reason))

    expect([...reasons].sort()).toEqual([...HELD_FACT_REASONS].sort())
  })

  it('reads the amount, the time, the type and the order out of the fact it keeps whole', async () => {
    for (const held of await every()) {
      const fact = held.fact as {
        id?: string
        type?: string
        at?: string
        data: Record<string, unknown>
      }
      expect(held.fact_id ?? undefined).toBe(fact.id)
      expect(held.fact_type).toBe(fact.type)
      expect(held.fact_at).toBe(fact.at)
      expect(held.payment).toBe(fact.data.payment ?? null)
      if (held.amount_cents !== null) {
        expect(held.amount_cents).toBe(fact.data.amount)
        expect(held.currency).toBe(fact.data.currency)
      }
    }
  })

  it('joins the invoice and the person by the key, and none without a known key', async () => {
    for (const held of await every()) {
      const unknown = held.key === null || held.reason === 'unknown_key'
      expect(held.invoice === null, held.id).toBe(unknown)
      expect(held.person === null, held.id).toBe(unknown)
    }
  })

  it('gives a second payment its payment number, not an address, and the invoice sum', async () => {
    const second = (await every()).filter((f) => f.reason === 'overpaid')

    expect(second.length).toBeGreaterThan(0)
    for (const held of second) {
      expect(held.payment).toMatch(/^pay-\d+$/)
      expect(held.amount_cents).toBe(held.invoice?.amount_cents)
      expect(held.invoice?.status).toBe('paid')
    }
  })

  it('makes the sum or the currency of a mismatch differ from the invoice, as the reason says', async () => {
    const all = await every()

    for (const held of all.filter((f) => f.reason === 'amount_mismatch'))
      expect(held.amount_cents).not.toBe(held.invoice?.amount_cents)
    for (const held of all.filter((f) => f.reason === 'currency_mismatch'))
      expect(held.currency?.toUpperCase()).not.toBe(held.invoice?.currency.toUpperCase())
  })

  it('does not read a defective amount as one', async () => {
    const broken = (await every()).filter((f) => f.reason === 'bad_field')

    expect(broken.length).toBeGreaterThan(0)
    for (const held of broken) expect(held.amount_cents).toBeNull()
  })

  it('offers the mark where money left the card: by the reason, not for a defect', async () => {
    for (const held of await every()) {
      const defect = held.reason === 'bad_field' || held.reason === 'bad_profile'
      expect(held.refundable, held.id).toBe(!defect)
    }
  })

  it('has facts already marked, with the admin and a moment after the fact was held', async () => {
    const marked = (await every()).filter((f) => f.refunded_at !== null)

    expect(marked.length).toBeGreaterThan(0)
    for (const held of marked) {
      expect(held.refundable, held.id).toBe(true)
      expect(held.refunded_by?.name, held.id).toBeTruthy()
      expect(Date.parse(held.refunded_at ?? '')).toBeGreaterThan(Date.parse(held.held_at))
    }
  })

  it('leaves to refund only facts that take the mark and have none', async () => {
    const page = await getHeldFacts(LEFT, 100, 0)

    // Of the 26 invented facts 3 are defects (8, 16, 23) and 3 are marked (12, 17, 21).
    expect(page.total).toBe(20)
    const numbers = page.items.map((f) => Number(f.id.replace('demo-velpay:held-', '')))
    expect(numbers.filter((n) => [8, 12, 16, 17, 21, 23].includes(n))).toEqual([])
  })

  it('sets the mark and takes it back, and the list of what is left follows', async () => {
    const [first] = (await getHeldFacts(LEFT, 1, 0)).items
    const id = first?.id ?? ''

    const marked = await setHeldFactRefunded(id, true)
    expect(marked.refunded_at).toBe('2026-12-09T12:00:00.000Z')
    expect(marked.refunded_by?.name).toBeTruthy()
    expect((await getHeldFacts(LEFT, 100, 0)).items.map((f) => f.id)).not.toContain(id)

    // The same value again keeps the first moment.
    vi.setSystemTime(new Date('2026-12-09T13:00:00Z'))
    expect((await setHeldFactRefunded(id, true)).refunded_at).toBe('2026-12-09T12:00:00.000Z')

    const takenBack = await setHeldFactRefunded(id, false)
    expect(takenBack).toMatchObject({ refunded_at: null, refunded_by: null })
    expect((await getHeldFacts(LEFT, 100, 0)).items.map((f) => f.id)).toContain(id)
  })

  it('takes a mark that was there before back', async () => {
    const marked = (await every()).find((f) => f.refunded_at !== null)

    await setHeldFactRefunded(marked?.id ?? '', false)

    expect((await every()).find((f) => f.id === marked?.id)?.refunded_at).toBeNull()
  })

  it('refuses as the API does: no mark for a defect, nothing for an unknown id', async () => {
    const defect = (await every()).find((f) => !f.refundable)

    await expect(setHeldFactRefunded(defect?.id ?? '', true)).rejects.toMatchObject({
      status: 409,
      code: 'held_fact_not_refundable',
    })
    await expect(setHeldFactRefunded('demo-velpay:held-999', true)).rejects.toMatchObject({
      status: 404,
      code: 'held_fact_not_found',
    })
  })
})

describe('the build matrix probe', () => {
  it('looks for a string the demo module really carries', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/console/finance/financeHeldDemo.ts'),
      'utf8',
    )

    expect(source).toContain(HELD_DEMO_MARKER)
  })
})
