// The rules of the fields that hold more than free text (FE-550).

import { describe, expect, it } from 'vitest'
import {
  amountDraft,
  cardNumberText,
  charCount,
  countDraft,
  digitsOnly,
  isAmount,
  isDateCutShort,
  isEmail,
  phoneText,
  revolutText,
} from '@/utils/inputRules'

describe('isEmail', () => {
  it.each([
    'anna@example.com',
    '  anna@example.com ',
    "o'brien.jr+velo@mail.example.co.uk",
    'анна@пошта.укр',
    `${'a'.repeat(249)}@b.co`,
  ])('takes %j', (address) => {
    expect(isEmail(address)).toBe(true)
  })

  it.each([
    '',
    'anna',
    'anna@',
    '@example.com',
    'anna@example',
    'anna@example.',
    'anna@.com',
    'anna@ex..com',
    'anna@@example.com',
    'an na@example.com',
    'anna@example.com, boris@example.com',
    'anna@example.com;',
    `${'a'.repeat(250)}@b.co`,
  ])('refuses %j', (address) => {
    expect(isEmail(address)).toBe(false)
  })
})

describe('digitsOnly', () => {
  it('keeps the digits of a pasted code, up to the cap', () => {
    expect(digitsOnly('123 456', 6)).toBe('123456')
    expect(digitsOnly(' 12-34-567 ', 6)).toBe('123456')
    expect(digitsOnly('-1e3', 6)).toBe('13')
  })
})

describe('phoneText', () => {
  it.each([
    ['+7 (999) 123-45-67', '+79991234567'],
    ['(+380) 50 123 45 67', '+380501234567'],
    ['8 999 123-45-67', '89991234567'],
    ['12+34', '1234'],
    ['abc', ''],
    ['+', '+'],
  ])('cleans %j', (typed, kept) => {
    expect(phoneText(typed, 20)).toBe(kept)
  })

  it('caps after cleaning, so the separators of a pasted number cost nothing', () => {
    expect(phoneText('+7 (999) 123-45-67', 12)).toBe('+79991234567')
    expect(phoneText('+7 (999) 123-45-67-89', 12)).toBe('+79991234567')
  })
})

describe('amountDraft', () => {
  it.each([
    ['', ''],
    ['10', '10'],
    ['10.', '10.'],
    ['10,5', '10,5'],
    ['1 000', '1000'],
    ['1 000,50', '1000,50'],
    ['.5', '.5'],
    ['1,000', '1,000'],
    ['1,000.50', '1,000.50'],
    ['10.555', '10.555'],
  ])('holds %j as typed', (typed, kept) => {
    expect(amountDraft(typed, '7')).toBe(kept)
  })

  it.each(['-5', '1e3', '€25', '123456789012345'])('keeps the previous value over %j', (typed) => {
    expect(amountDraft(typed, '7')).toBe('7')
  })
})

describe('isAmount', () => {
  it.each(['', '10', '10.', '10,5', '1000.50', '.5', '123456789'])('takes %j', (draft) => {
    expect(isAmount(draft)).toBe(true)
  })

  it.each(['10.555', '1,000', '1,000.50', '1..5', '1234567890'])('refuses %j', (draft) => {
    expect(isAmount(draft)).toBe(false)
  })
})

describe('charCount', () => {
  it('counts characters as the backend does: an emoji is one', () => {
    expect(charCount('abc')).toBe(3)
    expect(charCount('a🙂')).toBe(2)
  })
})

describe('countDraft', () => {
  it.each([
    ['', ''],
    ['0', '0'],
    ['25', '25'],
    ['1 000', '1000'],
    ['999999999', '999999999'],
  ])('holds %j', (typed, kept) => {
    expect(countDraft(typed, '7')).toBe(kept)
  })

  it.each(['-5', '1.5', '1,5', '1e3', '1000000000', 'abc'])(
    'keeps the previous count over %j',
    (typed) => {
      expect(countDraft(typed, '7')).toBe('7')
    },
  )

  it('lets an old draft that holds something else be cut down', () => {
    // Backspace over "1.5" gives "1.": not a count, and neither was "1.5".
    expect(countDraft('1.', '1.5')).toBe('1')
    expect(countDraft('1e', '1e3')).toBe('1')
  })
})

describe('cardNumberText', () => {
  it('keeps the digits and the spaces between their groups', () => {
    expect(cardNumberText('4111 1111 1111 1111')).toBe('4111 1111 1111 1111')
    expect(cardNumberText('4111-1111-1111-1111 abc')).toBe('4111111111111111 ')
  })
})

describe('revolutText', () => {
  it.each([
    ['+49 (170) 123-45-67', '+491701234567'],
    ['(+49) 170 1234567', '+491701234567'],
    ['+', '+'],
  ])('cleans the phone %j', (typed, kept) => {
    expect(revolutText(typed)).toBe(kept)
  })

  // A number copied from contacts or a chat can carry invisible direction
  // marks; one before the "+" must not turn the phone into a tag.
  it.each([
    ['U+202A', '\u202a+49 170 1234567\u202c'],
    ['U+200E', '\u200e+49 170 1234567'],
    ['U+2066', '\u2066(+49) 170 1234567\u2069'],
  ])('cleans a phone behind the mark %s', (_mark, typed) => {
    expect(revolutText(typed)).toBe('+491701234567')
  })

  it.each(['@anna', 'anna.k-7', '170 1234567', 'a+b', ''])('leaves the tag %j as typed', (tag) => {
    expect(revolutText(tag)).toBe(tag)
  })
})

describe('isDateCutShort', () => {
  // A stub of a form: the selector and the browser's own flag are all it reads.
  const fields: Record<string, { validity: { badInput: boolean } }> = {
    'input[data-date="from"]': { validity: { badInput: false } },
    'input[data-date="to"]': { validity: { badInput: true } },
  }
  const form = {
    querySelector: (selector: string) => fields[selector] ?? null,
  } as unknown as ParentNode

  it('is true for the named field alone', () => {
    expect(isDateCutShort(form, 'to')).toBe(true)
    expect(isDateCutShort(form, 'from')).toBe(false)
  })

  it('is false with no form and no such field', () => {
    expect(isDateCutShort(null, 'to')).toBe(false)
    expect(isDateCutShort(form, 'other')).toBe(false)
  })
})
