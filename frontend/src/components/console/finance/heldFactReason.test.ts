// =============================================================================
// VELO Frontend -- the reasons of held payment facts: tone, step, link (FE-392)
// =============================================================================
//
// What this table owns: every reason the API can name has a tone and a step
// decision, a refund is never lost among defects, and an order address from a
// third party becomes a link only when it is an https one.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { HELD_FACT_REASONS } from '@/api/velpayHeldFacts'
import {
  HELD_REASON_ACTIONS,
  HELD_REASON_TONES,
  orderLink,
} from '@/components/console/finance/heldFactReason'

describe('the reason tables', () => {
  it('say something for every reason, and nothing for one the API does not name', () => {
    expect(Object.keys(HELD_REASON_TONES).sort()).toEqual([...HELD_FACT_REASONS].sort())
    expect(Object.keys(HELD_REASON_ACTIONS).sort()).toEqual([...HELD_FACT_REASONS].sort())
  })

  it('send a second payment to a refund and the others to anything but one', () => {
    expect(HELD_REASON_ACTIONS.overpaid).toBe('refund')
    for (const reason of HELD_FACT_REASONS.filter((r) => r !== 'overpaid'))
      expect(HELD_REASON_ACTIONS[reason]).not.toBe('refund')
  })

  it("name no step for a currency that is not the instance's: the card names none", () => {
    expect(HELD_REASON_ACTIONS.currency_not_instance).toBeNull()
  })

  it('colour the refund owed as an error, and nothing else as one', () => {
    expect(HELD_REASON_TONES.overpaid).toBe('error')
    for (const reason of HELD_FACT_REASONS.filter((r) => r !== 'overpaid'))
      expect(HELD_REASON_TONES[reason]).not.toBe('error')
  })
})

describe('orderLink', () => {
  it('lets an https address through as it came', () => {
    expect(orderLink('https://agent.example.test/orders/1?x=1')).toBe(
      'https://agent.example.test/orders/1?x=1',
    )
  })

  it.each([
    ['plain http', 'http://agent.example.test/orders/1'],
    ['a script', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,<b>x</b>'],
    ['an order number', 'order 1042'],
    ['an empty string', ''],
  ])('drops %s', (_name, payment) => {
    expect(orderLink(payment)).toBeNull()
  })

  it('has no link where there is no order', () => {
    expect(orderLink(null)).toBeNull()
  })
})
