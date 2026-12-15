// =============================================================================
// VELO Frontend -- what an admin reads when a practice for a master is refused
// (FE-451)
// =============================================================================
//
// POST /admin/practices (BE-373) refuses with its own codes, and with the
// master's own ones. The app's phrases for several of them speak to the caller
// ("your profile", "you are no longer a member"); an admin is told about the
// master instead. A code with no entry here reads as the app's phrase for it,
// or the create failure.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { extractApiError } from '@/composables/useApiError'
import { t } from '@/locales'

/**
 * The toast of a refused create.
 *
 * @remarks Field refusals (catalog, service kind) are taken by the form before
 * this is asked.
 */
export function adminPracticeRefusalText(e: unknown): string {
  const fallback = t('masterScreens.createPractice.toast.createFailed')
  if (!(e instanceof ApiResponseError)) return fallback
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
    default:
      return extractApiError(e, fallback)
  }
}
