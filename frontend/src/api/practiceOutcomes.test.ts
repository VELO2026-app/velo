// =============================================================================
// VELO Frontend -- the practice outcomes data layer tests (FE-358)
// =============================================================================
//
// A normal build has no source of booking outcomes at all; only a demo build
// answers, with invented ones. The demo stands in for the backend, so its
// counts and billing flags must hang together, before and after a correction.
// That the demo chunk is absent from a built dist/ is the build matrix's check.
// =============================================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getPracticeOutcomes,
  setPracticeOutcome,
  type PracticeOutcomes,
} from '@/api/practiceOutcomes'
// @ts-expect-error -- *.mjs modules carry no type information
import { OUTCOMES_DEMO_MARKER } from '../../scripts/build-matrix.mjs'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The counts as the roster itself says them. */
function recount({ roster }: PracticeOutcomes) {
  const of = (outcome: string) => roster.filter((r) => r.outcome === outcome).length
  return {
    attended: of('attended'),
    late_cancel: of('late_cancel'),
    no_show: of('no_show'),
    cancelled_in_time: of('cancelled_in_time'),
    billable: roster.filter((r) => r.billable).length,
  }
}

describe('practice outcomes', () => {
  it('has nothing to give and nothing to take in a normal build', async () => {
    await expect(getPracticeOutcomes('p_1')).rejects.toThrow('no data source')
    await expect(
      setPracticeOutcome('p_1', 'demo-booking-1', { outcome: 'no_show', reason: 'x' }),
    ).rejects.toThrow('no data source')
  })

  it('answers a demo build with invented bookings that hang together', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    const outcomes = await getPracticeOutcomes('p_demo')

    expect(outcomes.outcome_counts).toEqual(recount(outcomes))
    for (const entry of outcomes.roster) {
      expect(entry.segment === 'b2b', entry.name).toBe(entry.company_name !== null)
      const cancelled = entry.outcome === 'late_cancel' || entry.outcome === 'cancelled_in_time'
      expect(entry.cancel_notice_minutes !== null, entry.name).toBe(cancelled)
      if (entry.outcome === 'late_cancel')
        expect(entry.cancel_notice_minutes).toBeLessThan(outcomes.late_cancel_threshold_hours * 60)
      if (entry.outcome === 'cancelled_in_time') {
        expect(entry.cancel_notice_minutes).toBeGreaterThan(
          outcomes.late_cancel_threshold_hours * 60,
        )
        expect(entry.billable).toBe(false)
      }
    }
    // Every outcome and both kinds of client are there to look at.
    expect(Object.values(outcomes.outcome_counts).every((n) => n > 0)).toBe(true)
    expect(new Set(outcomes.roster.map((r) => r.segment))).toEqual(new Set(['b2b', 'b2c']))
  })

  it('records a correction of one practice: the outcome, its billing, the counts and who did it', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    const before = await getPracticeOutcomes('p_fix')
    const target = before.roster.find((r) => r.outcome === 'no_show')
    if (!target) throw new Error('no no-show to correct')

    const answer = await setPracticeOutcome('p_fix', target.booking_id, {
      outcome: 'cancelled_in_time',
      reason: 'wrote in advance',
    })
    const after = await getPracticeOutcomes('p_fix')

    expect(answer).toMatchObject({
      booking_id: target.booking_id,
      outcome: 'cancelled_in_time',
      billable: false,
      override: { reason: 'wrote in advance' },
    })
    expect(after.roster.find((r) => r.booking_id === target.booking_id)).toEqual(answer)
    expect(after.outcome_counts).toEqual(recount(after))
    expect(after.outcome_counts.billable).toBe(before.outcome_counts.billable - 1)
    // Another practice is not touched.
    expect((await getPracticeOutcomes('p_other')).outcome_counts).toEqual(before.outcome_counts)
  })

  it('shows no cancellation notice on a booking corrected to a visit, and has it back after', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    const target = (await getPracticeOutcomes('p_notice')).roster.find(
      (r) => r.outcome === 'late_cancel',
    )
    if (!target) throw new Error('no late cancellation to correct')
    const correct = (outcome: 'attended' | 'late_cancel') =>
      setPracticeOutcome('p_notice', target.booking_id, { outcome, reason: 'x' })

    expect((await correct('attended')).cancel_notice_minutes).toBeNull()
    expect((await correct('late_cancel')).cancel_notice_minutes).toBe(target.cancel_notice_minutes)
  })

  it('refuses a booking it does not have', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    await expect(
      setPracticeOutcome('p_1', 'b_unknown', { outcome: 'attended', reason: 'x' }),
    ).rejects.toThrow('no booking b_unknown')
  })

  it('the build matrix probes for a string the demo really carries', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/console/content/practiceOutcomesDemo.ts'),
      'utf8',
    )

    expect(source).toContain(OUTCOMES_DEMO_MARKER)
  })
})
