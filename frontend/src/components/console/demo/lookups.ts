// =============================================================================
// VELO Frontend -- the names and roles the console demos join (FE-271)
// =============================================================================
//
// DEMO ONLY. Imported by the demo modules behind the __FINANCE_DEMO__ literal,
// so a normal build does not carry this file. A backend would answer these
// joined; here they are looked up in the admin lists and held (lookupById)
// until the session ends.
// =============================================================================

import { getAdminPractices, getUsersList } from '@/api/admin'
import { lookupById } from '@/components/console/demo/demoData'
import { onSessionEnd } from '@/platform/session'

/** The name and the role of a user. */
export const demoUsers = lookupById(
  (limit, offset) => getUsersList(undefined, limit, offset),
  (user) => ({
    name: [user.first_name, user.last_name].filter(Boolean).join(' '),
    role: user.role,
  }),
)

/** The title of a practice. */
export const demoPracticeTitles = lookupById(
  (limit, offset) => getAdminPractices('all', limit, offset),
  (practice) => practice.title,
)

/** Drop everything the lookups hold. */
export function forgetDemoLookups(): void {
  demoUsers.forget()
  demoPracticeTitles.forget()
}

// What one account looked up is not the next one's.
onSessionEnd(forgetDemoLookups)
