// =============================================================================
// VELO Frontend -- texts of top-up refusals by velpay code (FE-379)
// =============================================================================
//
// The backend names why a top-up did not go through with a velpay code
// (contract section 6: `declined`, `cancelled`, `attempt_expired`, ...). The
// person reads a phrase, never the code. The phrases are the catalog keys
// user.screens.topup.refusal.<code>, so an instance's `texts` package can
// override each of them like any other text.
// =============================================================================

import i18n, { t } from '@/locales'

/**
 * The phrase for a velpay refusal code.
 *
 * @remarks
 * A code the catalog does not know (the contract's list grows within /v1) or
 * no code at all gets the plain "did not go through" phrase: the screen never
 * shows a raw code and never stays without a text.
 */
export function topupRefusalText(code: string | null): string {
  // The audit of catalog keys reads the dynamic prefix from a t() call, so the key is written in it.
  const known =
    code !== null &&
    (i18n.global.te(`user.screens.topup.refusal.${code}`, 'ru') ||
      i18n.global.te(`user.screens.topup.refusal.${code}`))
  return known ? t(`user.screens.topup.refusal.${code}`) : t('user.screens.topup.refusal.unknown')
}
