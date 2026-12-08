// =============================================================================
// VELO Frontend -- admin roles, permissions and the action journal (FE-270, FE-368)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. The backend has one service role
// (admin) and records no admin actions. The types below are the frontend's
// reading of what BE-252 (roles: module x level) and BE-253 (journal) ask for,
// and are not part of generated.ts. When the backend ships them, the functions
// become HTTP requests and the screens stay as they are. BE-252 only says that
// roles can be added: renaming and deleting a role and adding and removing a
// team member (FE-368) are the frontend's proposal on top of it. PM-34 sets
// who joins the team: any user of the instance who has signed in, found by
// name, e-mail or Telegram, and only the owner adds.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented people from a lazy module that a normal build does not contain. A
// normal build never asks: no module is hidden, no screen is closed, nothing
// here decides anybody's access. In a demo build the levels only change what
// the console draws: the server keeps checking the admin role alone.
// =============================================================================

import { ensureCatalogs } from '@/locales'
import type { AccessLevel, ConsoleModuleKey, ModuleAccess } from '@/utils/console/modules'

export type { AccessLevel, ModuleAccess }

/** Every level a role may have in a module, from nothing to everything. */
export const ACCESS_LEVELS: readonly AccessLevel[] = ['none', 'view', 'manage']

/** One admin role. */
export interface AdminRole {
  id: string
  name: string
  /** The instance owner's role: every module is `manage` and cannot change. */
  is_owner: boolean
  access: ModuleAccess
}

/** The signed-in admin's role and levels: what the console hides is read from it. */
export interface MyAdminAccess {
  role: Pick<AdminRole, 'id' | 'name' | 'is_owner'>
  access: ModuleAccess
}

/** One member of the admin team. */
export interface AdminTeamMember {
  user_id: string
  name: string
  username: string | null
  avatar_url: string | null
  role_id: string
}

/** A person who can be added to the admin team: a user of the instance. */
export interface AdminCandidate extends Omit<AdminTeamMember, 'role_id'> {
  email: string | null
  telegram_id: number | null
}

/** The journal actions the console has words for; another code shows as it came. */
export const AUDIT_ACTIONS = [
  'ticket_replied',
  'rate_changed',
  'withdrawal_approved',
  'report_dismissed',
  'report_resolved',
  'profile_verified',
  'role_assigned',
  'role_access_changed',
  'role_created',
  'role_renamed',
  'role_deleted',
  'member_added',
  'member_removed',
] as const

/** A journal action the console has words for. */
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/** One recorded admin action: who, when, what, on which object, in which module. */
export interface AuditEntry {
  id: string
  /** When, ISO 8601. */
  at: string
  actor: { user_id: string; name: string; role_name: string }
  module: ConsoleModuleKey
  /** An action code (AUDIT_ACTIONS, or a newer one). */
  action: string
  /** The object acted on, in words. */
  object: string
}

/** The journal's filters and one page of it. */
export interface AuditQuery {
  /** Only this person's actions. */
  actor_id?: string | undefined
  module?: ConsoleModuleKey | undefined
  /** The period, ISO 8601: from inclusive, to exclusive. */
  from: string
  to: string
  /** Search in the object. */
  q?: string | undefined
  limit: number
  offset: number
}

/** One page of the journal, newest first, and how many entries match. */
export interface AuditPage {
  items: AuditEntry[]
  total: number
}

const NO_SOURCE = 'admin access: this build has no data source'

/**
 * The signed-in admin's role and levels.
 *
 * @returns the access; a normal build has no source and rejects (nothing asks)
 */
export async function getMyAdminAccess(): Promise<MyAdminAccess> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    // The router asks before the route has merged the console's catalog
    // (router/catalogs.ts holds only beforeResolve) and the demo names its
    // preset roles from it: without the wait the raw key stays in the cache.
    const [{ demoMyAccess }] = await Promise.all([
      import('@/components/console/settings/adminAccessDemo'),
      ensureCatalogs(['admin']),
    ])
    return demoMyAccess()
  }
  throw new Error(NO_SOURCE)
}

/**
 * DEMO ONLY, not part of the proposed API: look at the console as another
 * role, in this browser tab. The real API answers for the signed-in admin only.
 *
 * @param roleId - the role to look as, or null to be the owner again
 */
export async function previewAdminRole(roleId: string | null): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoPreviewRole } = await import('@/components/console/settings/adminAccessDemo')
    return demoPreviewRole(roleId)
  }
  throw new Error(NO_SOURCE)
}

/** Every role, the owner's first. */
export async function getAdminRoles(): Promise<AdminRole[]> {
  if (__FINANCE_DEMO__) {
    const { demoRoles } = await import('@/components/console/settings/adminAccessDemo')
    return demoRoles()
  }
  throw new Error(NO_SOURCE)
}

/**
 * Add a role with no access to anything.
 *
 * @param name - the role's name, unique
 */
export async function createAdminRole(name: string): Promise<AdminRole> {
  if (__FINANCE_DEMO__) {
    const { demoCreateRole } = await import('@/components/console/settings/adminAccessDemo')
    return demoCreateRole(name)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Give a role another name. The owner's role cannot be renamed.
 *
 * @param roleId - the role
 * @param name - the new name, unique
 */
export async function renameAdminRole(roleId: string, name: string): Promise<AdminRole> {
  if (__FINANCE_DEMO__) {
    const { demoRenameRole } = await import('@/components/console/settings/adminAccessDemo')
    return demoRenameRole(roleId, name)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Delete a role nobody holds. The owner's role cannot be deleted.
 *
 * @param roleId - the role
 */
export async function deleteAdminRole(roleId: string): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoDeleteRole } = await import('@/components/console/settings/adminAccessDemo')
    return demoDeleteRole(roleId)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Set one role's level in one module. The owner's role cannot change.
 *
 * @param roleId - the role
 * @param module - the module
 * @param level - the new level
 */
export async function setAdminRoleAccess(
  roleId: string,
  module: ConsoleModuleKey,
  level: AccessLevel,
): Promise<AdminRole> {
  if (__FINANCE_DEMO__) {
    const { demoSetRoleAccess } = await import('@/components/console/settings/adminAccessDemo')
    return demoSetRoleAccess(roleId, module, level)
  }
  throw new Error(NO_SOURCE)
}

/** The admin team. */
export async function getAdminTeam(): Promise<AdminTeamMember[]> {
  if (__FINANCE_DEMO__) {
    const { demoTeam } = await import('@/components/console/settings/adminAccessDemo')
    return demoTeam()
  }
  throw new Error(NO_SOURCE)
}

/**
 * Give a team member another role. The owner keeps the owner's role.
 *
 * @param userId - the member
 * @param roleId - the new role
 */
export async function setAdminMemberRole(userId: string, roleId: string): Promise<AdminTeamMember> {
  if (__FINANCE_DEMO__) {
    const { demoSetMemberRole } = await import('@/components/console/settings/adminAccessDemo')
    return demoSetMemberRole(userId, roleId)
  }
  throw new Error(NO_SOURCE)
}

/** How much of a search the candidates need: a shorter one finds nobody. */
export const CANDIDATE_QUERY_MIN = 2

/**
 * The users who can be added to the team: nobody who is in it already. An
 * instance has too many to list, so a search shorter than
 * CANDIDATE_QUERY_MIN answers nobody. Proposed on top of BE-252; the demo has
 * no Telegram usernames, the server is to match them as well.
 *
 * @param q - part of a name, an e-mail, a Telegram username or id
 */
export async function getAdminCandidates(q: string): Promise<AdminCandidate[]> {
  if (__FINANCE_DEMO__) {
    const { demoCandidates } = await import('@/components/console/settings/adminAccessDemo')
    return demoCandidates(q)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Add a person to the team in a role that is not the owner's. Only the owner
 * may.
 *
 * @param userId - the person
 * @param roleId - the role
 */
export async function addAdminMember(userId: string, roleId: string): Promise<AdminTeamMember> {
  if (__FINANCE_DEMO__) {
    const { demoAddMember } = await import('@/components/console/settings/adminAccessDemo')
    return demoAddMember(userId, roleId)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Remove a person from the team: the account stays, the admin access goes. The
 * owner cannot be removed.
 *
 * @param userId - the member
 */
export async function removeAdminMember(userId: string): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoRemoveMember } = await import('@/components/console/settings/adminAccessDemo')
    return demoRemoveMember(userId)
  }
  throw new Error(NO_SOURCE)
}

/**
 * One page of the action journal under its filters.
 *
 * @param query - the filters and the page
 */
export async function getAdminAudit(query: AuditQuery): Promise<AuditPage> {
  if (__FINANCE_DEMO__) {
    const { demoAudit } = await import('@/components/console/settings/adminAccessDemo')
    return demoAudit(query)
  }
  throw new Error(NO_SOURCE)
}
