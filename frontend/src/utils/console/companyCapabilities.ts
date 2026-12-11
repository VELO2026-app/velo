// =============================================================================
// VELO Frontend -- what the schools and companies screens can do on real data (FE-357)
// =============================================================================
//
// In a normal build the schools table and the company card run on the real API:
// the list, the type (a company is a closed school, BE-247), the change of the
// type and the price of a session with its history (BE-246). The rest of the
// screens has no endpoint yet and shows only in a demo build
// (VITE_FINANCE_DEMO=true), which answers all of it, the real parts too, from
// invented data: a new company and its requisites, the employees with their
// limit and mail domains (BE-315, BE-317), the invoices of one company by
// half-months (the API has no history of one company).
//
// One record keeps the line in one place. When an endpoint ships, its flag
// turns on in a normal build and the demo branch of its function in
// api/adminCompanies.ts goes.
// =============================================================================

/** The parts of the schools and companies screens a build can show. */
export interface CompanyCapabilities {
  /** The data on screen is invented: the screens say so. */
  demo: boolean
  /** A new company, and the contact and contract of a company. */
  requisites: boolean
  /** The employees of a company: the list, adding, taking out. */
  employees: boolean
  /** The invoices of a company by half-months. */
  invoices: boolean
}

/**
 * What this build shows of the schools and companies screens.
 *
 * @returns the flags; a function so that a test can replace the whole answer
 */
export function companyCapabilities(): CompanyCapabilities {
  // The literal guards the demo chunks: a normal build drops them.
  const demo = __FINANCE_DEMO__
  return { demo, requisites: demo, employees: demo, invoices: demo }
}
