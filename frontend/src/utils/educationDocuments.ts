// =============================================================================
// VELO Frontend -- the words for a refusal about an education document
// =============================================================================
//
// Shared by the master's application and the console's card. The words are the
// brand package's (texts/ui, masterScreens.masterApply.document): not in
// api/errorMessages.ts, whose phrases load at startup for everyone.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import { t } from '@/locales'

/** The words for a refusal of the server; any other failure is the common one. */
export function documentRefusal(e: unknown): string {
  switch (e instanceof ApiResponseError ? e.code : '') {
    case 'document_empty':
    case 'document_type_unsupported':
      return t('masterScreens.masterApply.document.wrongFile')
    case 'document_too_large':
      return t('masterScreens.masterApply.document.tooLarge')
    case 'documents_limit':
      return t('masterScreens.masterApply.document.tooMany')
    default:
      return t('masterScreens.masterApply.document.failed')
  }
}
