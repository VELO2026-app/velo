// =============================================================================
// VELO Frontend -- What a typed field takes (FE-550)
// =============================================================================
//
// One place for the rules of the fields that hold more than free text, so the
// same field behaves the same on every screen.
//
// Two kinds of rule:
//   - a cleaner turns what was typed or pasted into what the field holds
//     (digits, a phone number, an amount). Wire it on update:modelValue; the
//     kit's VInput writes the result back into the field. A field with a
//     cleaner carries NO native maxlength: the browser cuts a pasted
//     "123 456" before the cleaner sees it. The cleaner caps.
//   - a check says whether a value may be sent (an address, an amount).
//
// Lengths of free text are not here: they are the backend's, written as
// maxlength where the field is.
// =============================================================================

/** Longest address the backend takes (auth/email_login.py ADDRESS_MAX_CHARS). */
export const EMAIL_MAX_CHARS = 254

/** One at-sign, a dot in the domain, no spaces, commas, semicolons or empty label. */
const EMAIL_SHAPE = /^[^\s@,;]+@[^\s@,;.]+(\.[^\s@,;.]+)+$/

/**
 * Whether a typed value is an email address, after the trim. Letters of any
 * alphabet. The backend's shape (check_address) plus a dot in the domain: an
 * address without one receives no mail.
 */
export function isEmail(value: string): boolean {
  const address = value.trim()
  return address.length <= EMAIL_MAX_CHARS && EMAIL_SHAPE.test(address)
}

/** Only the digits of what was typed, at most `max` of them. */
export function digitsOnly(value: string, max: number): string {
  return value.replace(/\D/g, '').slice(0, max)
}

/**
 * A phone number as a field holds it: a leading "+" and digits, at most `max`
 * characters. Spaces, brackets, dashes and anything else in a pasted number
 * are dropped, never a reason to refuse it.
 */
export function phoneText(value: string, max: number): string {
  const plus = /^\D*\+/.test(value) ? '+' : ''
  return (plus + value.replace(/\D/g, '')).slice(0, max)
}

/**
 * An amount being typed: digits, dots and commas as typed, spaces dropped.
 * Anything else returns `previous`, so a minus or an "e" stays out of the
 * field. What is typed is never cut down to fit: "1,000.50" typed key by key
 * must not turn into "1,00". Read it only when isAmount takes it.
 */
export function amountDraft(typed: string, previous: string): string {
  const value = typed.replace(/\s/g, '')
  return /^[\d.,]{0,14}$/.test(value) ? value : previous
}

/**
 * Whether a draft reads as one amount: at most nine digits, then one dot or
 * comma with at most two decimals. An empty draft passes: nothing typed yet.
 */
export function isAmount(draft: string): boolean {
  return /^\d{0,9}([.,]\d{0,2})?$/.test(draft)
}
