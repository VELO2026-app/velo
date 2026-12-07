// =============================================================================
// VELO Frontend -- what a demo build adds to moderation (FE-271)
// =============================================================================
//
// The pieces the moderation panels need where the build has a source of the
// new fields (api/adminModeration.ts), loaded on demand. Each function answers
// null in a normal build; the build literal guards both.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { REASON_CODES, type ReportReasonCode } from '@/utils/reportReasons'

/** The reason filter of the complaints list, or null in a build without one. */
export function useReportReasonFilter() {
  if (__FINANCE_DEMO__) {
    const route = useRoute()
    return {
      bar: defineAsyncComponent(() => import('@/components/console/demo/ReportReasonFilter.vue')),
      /** The reason in the URL (`?reason=`); an unknown one is none. */
      category: computed<ReportReasonCode | ''>(
        () => REASON_CODES.find((code) => code === route.query.reason) ?? '',
      ),
    }
  }
  return null
}

/** The comment and attachment of a method-change request, or null in a build without them. */
export function methodEvidence() {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/demo/MethodChangeEvidence.vue'))
  }
  return null
}
