// =============================================================================
// VELO Frontend -- the held payment facts data layer tests (FE-392)
// =============================================================================
//
// The one rule that matters: a normal build has no source of held facts at all;
// only a demo build answers, with invented ones. The demo stands in for the
// backend, so its own facts must hang together the way the proposed contract
// says: what the server joins and reads out of a fact agrees with the fact
// itself. That the demo chunk is absent from a built dist/ is the build
// matrix's check (HELD_DEMO_MARKER).
// =============================================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HELD_FACT_REASONS, getHeldFacts, type HeldFact } from '@/api/velpayHeldFacts'
// @ts-expect-error -- *.mjs modules carry no type information
import { HELD_DEMO_MARKER } from '../../scripts/build-matrix.mjs'
import { applyInstanceConfig } from '@/platform/instance'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
})

describe('a normal build', () => {
  it('has nothing to give', async () => {
    await expect(getHeldFacts('', 20, 0)).rejects.toThrow('no data source')
    await expect(getHeldFacts('overpaid', 20, 0)).rejects.toThrow('no data source')
  })
})

describe('the demo held facts', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  async function every(): Promise<HeldFact[]> {
    return (await getHeldFacts('', 100, 0)).items
  }

  it('pages: a page is a slice of the whole, the total is the whole', async () => {
    const all = await every()
    const second = await getHeldFacts('', 10, 10)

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
    const page = await getHeldFacts('overpaid', 3, 0)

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
