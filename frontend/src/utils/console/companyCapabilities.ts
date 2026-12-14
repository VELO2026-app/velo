// =============================================================================
// VELO Frontend -- what the schools and companies screens can do on real data (FE-357)
// =============================================================================
//
// The screens run on the API in every build (api/adminCompanies.ts): the
// schools table, the card, the type, the session price, the employees with
// their limit and the invoices. One part has no endpoint: the requisites of a
// company (contact address and contract). Only a demo build
// (VITE_FINANCE_DEMO=true) shows them, and keeps them in memory.
//
// When an endpoint ships, the flag goes with the demo branch of its function.
// =============================================================================

/** The parts of the schools and companies screens a build can show. */
export interface CompanyCapabilities {
  /** The contact and contract of a company: invented, the screens say so. */
  requisites: boolean
}

/**
 * What this build shows of the schools and companies screens.
 *
 * @returns the flags; a function so that a test can replace the whole answer
 */
export function companyCapabilities(): CompanyCapabilities {
  // The literal guards the demo chunks: a normal build drops them.
  return { requisites: __FINANCE_DEMO__ }
}
