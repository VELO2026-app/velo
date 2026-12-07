// =============================================================================
// VELO Frontend -- a journal entry in words (FE-270, FE-369)
// =============================================================================
//
// Shared by the action journal of the settings and the history of a master.
// =============================================================================

import { AUDIT_ACTIONS, type AuditAction, type AuditEntry } from '@/api/adminAccess'
import { t } from '@/locales'
import { labelOrRaw } from '@/utils/console/labelOrRaw'

const isAction = (value: string): value is AuditAction =>
  (AUDIT_ACTIONS as readonly string[]).includes(value)

/** "Ticket answered: No. S-318" -- the action's word, then the object. */
export function auditText(entry: AuditEntry): string {
  const action = labelOrRaw(entry.action, isAction, (known) =>
    t(`console.settings.journal.actions.${known}`),
  )
  return `${action}: ${entry.object}`
}
