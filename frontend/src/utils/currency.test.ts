// =============================================================================
// VELO Frontend -- currency utilities (BE-295)
// =============================================================================
// The amount helpers carry no currency of their own (W-6 is pinned where they
// are used); the sign follows the code it is given, in either case, for both
// currencies an instance may have.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { amountStringToCents, centsToAmountString, currencySign } from '@/utils/currency'

describe('currencySign', () => {
  it.each([
    ['eur', '€'],
    ['EUR', '€'],
    ['uah', '₴'],
    ['UAH', '₴'],
  ])('%s is written %s', (code, sign) => {
    expect(currencySign(code, 'ru')).toBe(sign)
  })
})

describe('amountStringToCents / centsToAmountString', () => {
  it.each([
    ['15', 1500],
    ['15.9', 1590],
    ['0.575', 57],
    ['', 0],
    ['-1', 0],
    ['abc', 0],
    // FE-531: only digits and one point. parseInt() stopped at the first
    // foreign character, so «1e3» read as 1.00; a number field passes it on.
    ['1e3', 0],
    ['1.5e3', 0],
    ['1,5', 0],
    // parseInt() gave -0 for the integer part, and this read as 0.50.
    ['-0.5', 0],
    // A point with no digits on one side is still a plain decimal.
    ['.5', 50],
    ['15.', 1500],
  ])('%j is %i minor units', (raw, cents) => {
    expect(amountStringToCents(raw)).toBe(cents)
  })

  it('round-trips an amount to the minor unit', () => {
    expect(amountStringToCents(centsToAmountString(1599))).toBe(1599)
    expect(centsToAmountString(0)).toBe('0.00')
  })
})
