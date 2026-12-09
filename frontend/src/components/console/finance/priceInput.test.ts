import { describe, expect, it } from 'vitest'
import { amountText, parseAmount } from '@/components/console/finance/priceInput'

describe('an amount typed into a price field', () => {
  it.each([
    ['1600', 160_000],
    [' 1600.5 ', 160_050],
    ['1600,05', 160_005],
    ['0.57', 57],
    // Zero is a value of its own: a free session, not "not set".
    ['0', 0],
    ['0.00', 0],
  ])('reads %j as %i minor units', (text, cents) => {
    expect(parseAmount(text)).toBe(cents)
  })

  it.each(['', '-5', '1.005', '1e3', '12a', '1 600', '1234567890'])(
    'takes nothing from %j',
    (text) => {
      expect(parseAmount(text)).toBeNull()
    },
  )

  it.each([
    [160_000, '1600'],
    [160_050, '1600.50'],
  ])('writes %i back as %j', (cents, text) => {
    expect(amountText(cents)).toBe(text)
  })
})
