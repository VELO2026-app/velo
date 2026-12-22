// =============================================================================
// VELO Frontend -- what an admin reads when an act on a master's practice is
// refused (FE-451, FE-492)
// =============================================================================
//
// POST /admin/practices (BE-373) and the admin's edit (BE-398) refuse with their
// own codes, and with the master's own ones. The app's phrases for several of
// them speak to the caller ("your profile", "you are no longer a member", "not
// among your students"); an admin is told about the master instead. A code with
// no entry here reads as the app's phrase for it, or the caller's fallback.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { t } from '@/locales'

/**
 * The toast of a refused create or edit.
 *
 * @remarks Field refusals (catalog, service kind) are taken by the form before
 * this is asked.
 * @param fallback - what a failure with no words of its own reads; the create
 * failure when omitted
 */
export function adminPracticeRefusalText(e: unknown, fallback?: string): string {
  const otherwise = fallback ?? t('masterScreens.createPractice.toast.createFailed')
  if (!(e instanceof ApiResponseError)) return otherwise
  switch (e.code) {
    case 'admin_own_practice':
      return t('console.masters.actions.ownProfile')
    case 'curator_cannot_add_occurrence':
      return t('console.masters.newPractice.refusal.occurrence')
    case 'master_not_verified':
      return t('console.masters.newPractice.refusal.notVerified')
    case 'school_not_usable':
      return t('console.masters.newPractice.refusal.schoolNotUsable')
    case 'direction_not_confirmed':
      return t('console.masters.newPractice.refusal.direction')
    case 'style_not_confirmed':
      return t('console.masters.newPractice.refusal.style')
    case 'practice_exists_in_other_school':
      return t('console.masters.newPractice.refusal.otherSchool')
    case 'addressee_not_student':
      return t('console.masters.newPractice.refusal.addresseeNotStudent')
    case 'addressee_is_master':
      return t('console.masters.newPractice.refusal.addresseeIsMaster')
    // The price of a practice somebody has booked (BE-404): the words of the locked field.
    case 'active_bookings':
      return t('practice.price.locked')
    default:
      return extractApiError(e, otherwise)
  }
}
