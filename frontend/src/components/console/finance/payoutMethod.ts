// =============================================================================
// VELO Frontend -- the payout method of a withdrawal, as the console shows it
// =============================================================================
//
// The admin decides on a payout without seeing the whole account: a bank
// account or a card number is masked down to its last four characters. The
// IBAN line shows the country and check digits too, as the console design
// asks.
// =============================================================================

import { t } from '@/locales'
import type { PayoutDetails } from '@/api/types'

const MASK = '••••'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** A bank account number, an IBAN or a card number without its spaces. */
function compact(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

/**
 * One line that names where the money goes, without exposing the account:
 * "IBAN DE89 •••• 3000", "Bank •••• 0412", "Card •••• 1234", an e-mail or a
 * handle. The word for a card comes from the brand's texts package.
 *
 * @returns the line; the method key itself for a method the console does not know
 */
export function payoutMethodLabel(payout: PayoutDetails): string {
  const details = payout.details ?? {}
  if (payout.method === 'bank_transfer') {
    const iban = compact(details.iban)
    // An IBAN of 8 characters or fewer would be shown whole by head + tail.
    if (iban) {
      return iban.length > 8
        ? `IBAN ${iban.slice(0, 4)} ${MASK} ${iban.slice(-4)}`
        : `IBAN ${MASK} ${iban.slice(-4)}`
    }
    const bank = text(details.bank_name) || t('console.finance.withdrawals.bank')
    const account = compact(details.account)
    return account ? `${bank} ${MASK} ${account.slice(-4)}` : bank
  }
  if (payout.method === 'card') {
    const card = t('console.finance.withdrawals.card')
    const number = compact(details.card_number)
    return number ? `${card} ${MASK} ${number.slice(-4)}` : card
  }
  if (payout.method === 'paypal') return text(details.email) || 'PayPal'
  if (payout.method === 'revolut') return text(details.tag) || text(details.phone) || 'Revolut'
  return payout.method
}

/**
 * The name on the payout account: who the money goes to. The master's own name
 * is `master_name` of the request (BE-226) and may differ.
 *
 * @returns the account holder, or an empty string
 */
export function payoutHolder(payout: PayoutDetails): string {
  return text(payout.details?.account_holder)
}
