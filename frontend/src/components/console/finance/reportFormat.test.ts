// How a report writes money in minor units: the currency says how many decimals
// its minor unit has (ISO 4217). Instance currencies have two; a payment fact
// from velpay may carry any code.
import { describe, expect, it } from 'vitest'
import { formatReportMoney } from './reportFormat'

// The U+00A0 / U+202F that Intl puts between a number and its sign vary by ICU build.
const written = (cents: number, currency: string): string =>
  formatReportMoney(cents, currency, 'en').replace(/[\u00A0\u202F]/g, ' ')

describe('formatReportMoney', () => {
  it.each<[string, number, string, string]>([
    ['two decimals, a round amount', 73_680_000, 'EUR', '€736,800'],
    ['two decimals with a rest', 1_050, 'EUR', '€10.50'],
    ['no minor unit (yen)', 1_500, 'JPY', '¥1,500'],
    ['three decimals (Kuwaiti dinar)', 1_500, 'KWD', 'KWD 1.500'],
    ['three decimals, a round amount', 2_000, 'KWD', 'KWD 2'],
    ['two decimals even where Intl would round them away', 1_050, 'HUF', 'Ft 10.50'],
    ['a negative amount', -1_500, 'JPY', '−¥1,500'],
  ])('writes %s', (_case, cents, currency, expected) => {
    expect(written(cents, currency)).toBe(expected)
  })
})
