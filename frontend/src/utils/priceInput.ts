// =============================================================================
// VELO Frontend -- an amount typed into a price field (FE-356, FE-420)
// =============================================================================
//
// What goes to the server is the number the person typed, in minor units: the
// admin's prices and rates, and a master's price of a practice. No money is
// computed here.
// =============================================================================

import { amountStringToCents } from '@/utils/currency'

/**
 * The largest amount a price field sends, minor units (ten million): a bigger
 * one is a typing slip, and it keeps clear of a 32-bit column.
 */
export const MAX_PRICE_CENTS = 1_000_000_000

/**
 * The smallest price a master may give a paid practice, minor units (1.00; the
 * owner, 2026-12-11). A rule of the form: the API takes anything above 0.
 */
export const MIN_PRACTICE_PRICE_CENTS = 100

/**
 * A typed amount in minor units: digits with at most two decimals after a dot
 * or a comma, zero included (the API takes 0 as a value, a free session). Anything
 * else is null.
 */
export function parseAmount(text: string): number | null {
  const value = text.trim().replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(value)) return null
  // The parser reads the digits as integers: no floating-point multiplication.
  return amountStringToCents(value)
}

/** Minor units as the field writes them: "1600", "1600.50". */
export function amountText(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2)
}
