// =============================================================================
// VELO Frontend -- how a half-month invoice's status looks (FE-354, FE-357)
// =============================================================================
//
// One tone per status for every console screen that lists invoices.
// =============================================================================

import type { FinanceInvoiceStatus } from '@/api/financeReports'
import type { ConsoleTone } from '@/utils/console/tone'

/** The badge tone of each invoice status. */
export const INVOICE_STATUS_TONES: Record<FinanceInvoiceStatus, ConsoleTone> = {
  open: 'muted',
  due: 'warning',
  issued: 'success',
}
