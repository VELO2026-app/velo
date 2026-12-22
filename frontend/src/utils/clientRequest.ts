// =============================================================================
// VELO Frontend -- the client's request (FE-483, BE-390)
// =============================================================================
//
// One rule for every psychologist's screen that shows a client's request
// (components/shared/ClientRequest.vue and the sections around it): a request is
// worth a block only with a shown topic or the client's own words. The server
// sends null where the instance setting or the access rules hide it.
// =============================================================================

import type { ClientRequest } from '@/api/types'

/** Whether a request has anything to show: a shown topic or the client's own words. */
export function hasClientRequest(request: ClientRequest | null | undefined): boolean {
  return !!request && (request.topics.length > 0 || !!request.text)
}
