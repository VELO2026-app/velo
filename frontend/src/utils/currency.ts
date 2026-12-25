// =============================================================================
// VELO Frontend -- Currency utilities
// =============================================================================
//
// One currency per instance (BE-295): INSTANCE.currency, a param of the
// passport. Amounts are integer minor units of it; these helpers convert
// between them and the string a person types, and give the currency's sign.
// Two decimals are assumed for every currency of the instance -- the closed
// list and its KNOWN CEILING live in backend app/core/currency.py.
//
// W-6: parseFloat(raw) * 100 is unsafe due to IEEE-754 float precision.
// Classic trap: parseFloat('14.99') * 100 = 1498.9999999999998
//               Math.round(...)         = 1499  (correct here, but brittle)
//               parseFloat('0.575') * 100 = 57.49999999999999
//               Math.round(...)           = 57   (wrong!)
//
// amountStringToCents() parses the integer and fractional parts as integers,
// avoiding any floating-point multiplication entirely.
// =============================================================================

import { getLocale } from '@/locales'

/**
 * Convert a user-typed amount (major units of the instance's currency) to
 * integer minor units.
 * Handles missing fractional part, single-digit fractions, and empty/invalid input.
 *
 * Examples:
 *   `"15"     -> 1500`
 *   `"15.9"   -> 1590`
 *   `"15.99"  -> 1599`
 *   `"15.999" -> 1599`  (truncated, not rounded -- display-only input)
 *   `"0"      -> 0`
 *   `""       -> 0`
 *   `"abc"    -> 0`
 *   `"1e3"    -> 0`  (anything but digits and one dot is refused, not read in part)
 */
export function amountStringToCents(raw: string): number {
  const trimmed = raw.trim()
  // parseInt() reads a prefix: «1e3» would be 1.00, not the amount typed.
  if (!trimmed || !/^\d*(\.\d*)?$/.test(trimmed)) return 0

  const dotIndex = trimmed.indexOf('.')
  let intPart: string
  let fracPart: string

  if (dotIndex === -1) {
    intPart = trimmed
    fracPart = '00'
  } else {
    intPart = trimmed.slice(0, dotIndex)
    // Pad to 2 digits, truncate anything beyond 2 decimal places
    fracPart = trimmed
      .slice(dotIndex + 1)
      .padEnd(2, '0')
      .slice(0, 2)
  }

  const major = parseInt(intPart || '0', 10)
  const minor = parseInt(fracPart, 10)

  return major * 100 + minor
}

/**
 * Convert integer minor units to a display string suitable for price inputs.
 *
 * @returns The display string, always with exactly 2 decimal places.
 *
 * Examples:
 *   `1599 -> "15.99"`
 *   `1500 -> "15.00"`
 *   `100  -> "1.00"`
 *   `0    -> "0.00"`
 */
export function centsToAmountString(cents: number): string {
  // toFixed(2) is safe here: we're converting from an integer, no float math.
  return (cents / 100).toFixed(2)
}

/**
 * The sign of a currency as amounts are written ("€", "₴"), from its ISO 4217
 * code in either case; the code itself when the locale has no sign for it.
 */
export function currencySign(currency: string, locale: string = getLocale()): string {
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).formatToParts(0)
  return parts.find((part) => part.type === 'currency')?.value ?? currency
}
