// =============================================================================
// VELO Frontend -- the title of a complaint in the console (FE-262, slice 2)
// =============================================================================
//
// A complaint is titled by what it is about: the type label of the admin
// helpers, as written there, and the target's name where the answer carries
// one (api/adminModeration.ts: the API has no names yet, FE-271).
// =============================================================================

import { t } from '@/locales'
import type { NamedReport } from '@/api/adminModeration'
import { reportTargetLabel } from '@/utils/adminHelpers'

/**
 * The one-line title of a complaint: who or what it is about.
 *
 * @param report - the complaint (`target_type` and, if given, `target_name`)
 */
export function reportTitle(report: Pick<NamedReport, 'target_type' | 'target_name'>): string {
  const target = reportTargetLabel(report.target_type)
  return report.target_name
    ? t('console.moderation.aboutNamed', { target, name: report.target_name })
    : t('console.moderation.about', { target })
}
