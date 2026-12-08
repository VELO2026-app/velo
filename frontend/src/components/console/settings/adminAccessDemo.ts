// =============================================================================
// VELO Frontend -- invented roles, team and journal of the admin demo (FE-270, FE-368)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminAccess.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns the roles and the team, enforces that the owner's role never
// changes and that a role somebody holds is not deleted, and writes each change
// into the journal, the way the real API will. A person removed from the team
// stays known to the journal under the role they left with. The people are
// invented. The state, and the role one looks as, live in sessionStorage:
// a typed link reloads the page, and the levels must survive it. It lives with
// the console screens because it names the preset roles from the console's
// lazy catalog (admin.json). Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { t } from '@/locales'
import type {
  AccessLevel,
  AdminCandidate,
  AdminRole,
  AdminTeamMember,
  AuditAction,
  AuditEntry,
  AuditPage,
  AuditQuery,
  ModuleAccess,
  MyAdminAccess,
} from '@/api/adminAccess'
import { CANDIDATE_QUERY_MIN } from '@/api/adminAccess'
import { textMatches } from '@/components/console/demo/demoData'
import { CONSOLE_MODULES, type ConsoleModuleKey } from '@/utils/console/modules'

const STORAGE_KEY = 'velo-demo-admin-access'

type Preset = 'owner' | 'admin' | 'moderator' | 'support' | 'finance'

const OWNER_ROLE = 'demo-role-owner'

/** A stored role: a preset is named from the catalog, an added one by hand. */
interface StoredRole {
  id: string
  preset: Preset | null
  name: string
  access: ModuleAccess
}

interface StoredMember {
  user_id: string
  name: string
  username: string | null
  role_id: string
}

/** Somebody removed from the team: the journal keeps naming them. */
interface FormerMember {
  user_id: string
  name: string
  /** The role as it was when they left: it may be renamed or deleted since. */
  role: StoredRole
}

interface StoredEntry {
  id: string
  at: string
  actor_id: string
  module: ConsoleModuleKey
  action: AuditAction
  object: string
}

interface DemoState {
  roles: StoredRole[]
  team: StoredMember[]
  /** Absent in a state stored before the team could change. */
  former?: FormerMember[]
  log: StoredEntry[]
  /** The role the console is looked at as; null -- the owner. */
  preview: string | null
}

/** Every module at `none`, but the ones named. */
function access(levels: Partial<ModuleAccess>): ModuleAccess {
  const all = Object.fromEntries(CONSOLE_MODULES.map((m) => [m.key, 'none'])) as ModuleAccess
  return { ...all, ...levels }
}

const everything = (): ModuleAccess =>
  Object.fromEntries(CONSOLE_MODULES.map((m) => [m.key, 'manage'])) as ModuleAccess

// BE-252 names the five presets; the levels follow the design's matrix, with
// its four money rows read as the one finance module. The administrator is
// BE-252's "everything but finance and rights", where the design differs.
function seedRoles(): StoredRole[] {
  const preset = (key: Preset, levels: ModuleAccess): StoredRole => ({
    id: `demo-role-${key}`,
    preset: key,
    name: '',
    access: levels,
  })
  return [
    preset('owner', everything()),
    preset('admin', {
      ...everything(),
      finance: 'none',
      settings: 'none',
    }),
    preset(
      'moderator',
      access({
        dashboard: 'view',
        masters: 'view',
        users: 'view',
        practices: 'view',
        moderation: 'manage',
        support: 'view',
      }),
    ),
    preset(
      'support',
      access({
        dashboard: 'view',
        masters: 'view',
        users: 'view',
        practices: 'view',
        support: 'manage',
      }),
    ),
    preset(
      'finance',
      access({ dashboard: 'view', schools: 'view', finance: 'manage', analytics: 'view' }),
    ),
  ]
}

const seedTeam = (): StoredMember[] =>
  (
    [
      ['Alina Vyshnia', 'owner'],
      ['Marko Dubenko', 'admin'],
      ['Lesia Hnatiuk', 'moderator'],
      ['Taras Koval', 'support'],
      ['Vira Oliinyk', 'finance'],
    ] as const
  ).map(([name, preset], i) => ({
    user_id: `demo-admin-${i + 1}`,
    name,
    // No handles: an invented one may belong to somebody.
    username: null,
    role_id: `demo-role-${preset}`,
  }))

/** Who the demo can add to the team (and whoever was removed from it). */
const OUTSIDERS: readonly string[] = [
  'Bohdan Melnyk',
  'Iryna Savchuk',
  'Pavlo Hrytsenko',
  'Solomiia Kravets',
]

/**
 * The users of the invented instance: the seeded team first, then the people
 * outside it. The addresses are on a domain reserved for examples.
 */
const everybody = (): Array<Omit<AdminCandidate, 'username' | 'avatar_url'>> =>
  [
    ...seedTeam().map(({ user_id, name }) => ({ user_id, name })),
    ...OUTSIDERS.map((name, i) => ({ user_id: `demo-admin-new-${i + 1}`, name })),
  ].map((person, i) => ({
    ...person,
    email: `${person.name.toLowerCase().replace(' ', '.')}@example.com`,
    telegram_id: 700_000_001 + i,
  }))

/** Actor (index in the team), module, action, object. */
type Seed = readonly [number, ConsoleModuleKey, AuditAction, string]

const SEEDS: readonly Seed[] = [
  [3, 'support', 'ticket_replied', '№ S-318'],
  [0, 'finance', 'rate_changed', 'Olena Sydorenko'],
  [4, 'finance', 'withdrawal_approved', '№ W-107'],
  [2, 'moderation', 'report_dismissed', '№ R-2033'],
  [1, 'masters', 'profile_verified', 'Oleh Kimenko'],
  [0, 'settings', 'role_assigned', 'Vira Oliinyk'],
  [3, 'support', 'ticket_replied', '№ S-317'],
  [2, 'moderation', 'report_resolved', '№ R-2031'],
  [3, 'support', 'ticket_replied', '№ S-311'],
  [1, 'masters', 'profile_verified', 'Nadiia Boiko'],
  [4, 'finance', 'withdrawal_approved', '№ W-104'],
]

/** How many entries the current month and the month before it get. */
const CURRENT_MONTH_ENTRIES = 26
const EARLIER_ENTRIES = 8

// Relative to today, so the journal opens on a month that has entries: the
// current month's are spread from its start to now, the earlier ones over
// the month before.
function seedLog(team: StoredMember[]): StoredEntry[] {
  const now = DateTime.now()
  const start = now.startOf('month')
  const span = now.toMillis() - start.toMillis()
  const previous = start.minus({ months: 1 })
  const at = (i: number): DateTime =>
    i < CURRENT_MONTH_ENTRIES
      ? start.plus({ milliseconds: span * (1 - (i + 1) / (CURRENT_MONTH_ENTRIES + 1)) })
      : previous.plus({ days: 24 - (i - CURRENT_MONTH_ENTRIES) * 3, hours: 11 })
  return Array.from({ length: CURRENT_MONTH_ENTRIES + EARLIER_ENTRIES }, (_, i) => {
    const [actor, module, action, object] = SEEDS[i % SEEDS.length] as Seed
    return {
      id: `demo-audit-${i + 1}`,
      at: at(i).toUTC().toISO() as string,
      actor_id: (team[actor] as StoredMember).user_id,
      module,
      action,
      object,
    }
  })
}

let state: DemoState | null = null

/**
 * TEST-ONLY. Forget the held state, as a reload does; the next call reads
 * sessionStorage again. Never call from production code.
 */
export function __resetAdminDemoForTest(): void {
  state = null
}

function load(): DemoState {
  if (state) return state
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY)
    if (stored) {
      state = JSON.parse(stored) as DemoState
      return state
    }
  } catch {
    // A blocked or garbled storage: the demo starts afresh.
  }
  const team = seedTeam()
  state = { roles: seedRoles(), team, former: [], log: seedLog(team), preview: null }
  return state
}

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // A blocked storage: the changes last until the reload.
  }
}

const roleName = (role: StoredRole): string =>
  role.preset === null ? role.name : t(`console.settings.demo.roles.${role.preset}`)

function storedRole(id: string): StoredRole {
  const found = load().roles.find((r) => r.id === id)
  if (!found) throw new Error(`demo: no role ${id}`)
  return found
}

const asRole = (role: StoredRole): AdminRole => ({
  id: role.id,
  name: roleName(role),
  is_owner: role.id === OWNER_ROLE,
  access: { ...role.access },
})

const asMember = (member: StoredMember): AdminTeamMember => ({
  ...member,
  avatar_url: null,
})

/** The role the console is looked at as; a role that is gone counts as the owner's. */
function viewedRole(): StoredRole {
  const { preview, roles } = load()
  return roles.find((r) => r.id === preview) ?? storedRole(OWNER_ROLE)
}

/** Write one action of the viewing admin into the journal. */
function record(action: AuditAction, object: string): void {
  const { team, log } = load()
  const viewed = viewedRole().id
  const actor = team.find((m) => m.role_id === viewed) ?? team[0]
  log.unshift({
    id: `demo-audit-${log.length + 1}`,
    at: DateTime.now().toUTC().toISO(),
    actor_id: (actor as StoredMember).user_id,
    module: 'settings',
    action,
    object,
  })
}

/** The role and levels of the session: the owner's, or the one looked as. */
export function demoMyAccess(): MyAdminAccess {
  const { id, name, is_owner, access: levels } = asRole(viewedRole())
  return { role: { id, name, is_owner }, access: levels }
}

/**
 * Look at the console as another role.
 *
 * @param roleId - the role, or null for the owner
 */
export function demoPreviewRole(roleId: string | null): void {
  if (roleId !== null) storedRole(roleId)
  load().preview = roleId === OWNER_ROLE ? null : roleId
  save()
}

/** Every role. */
export function demoRoles(): AdminRole[] {
  return load().roles.map(asRole)
}

/** The name trimmed; another role with it (case aside) refuses it. */
function freeName(name: string, except?: string): string {
  const trimmed = name.trim()
  const taken = load().roles.some(
    (r) => r.id !== except && roleName(r).toLowerCase() === trimmed.toLowerCase(),
  )
  if (taken) throw new Error(`demo: role "${trimmed}" exists`)
  return trimmed
}

/**
 * Add a role with no access.
 *
 * @param name - the name, unique without regard to case
 */
export function demoCreateRole(name: string): AdminRole {
  const { roles } = load()
  const trimmed = freeName(name)
  // Past every number taken: a deleted role must not hand its id to a new one.
  const numbers = roles.map((r) => Number(r.id.split('demo-role-custom-')[1] ?? 0))
  const role: StoredRole = {
    id: `demo-role-custom-${Math.max(roles.length, ...numbers) + 1}`,
    preset: null,
    name: trimmed,
    access: access({}),
  }
  roles.push(role)
  record('role_created', trimmed)
  save()
  return asRole(role)
}

/**
 * Rename a role that is not the owner's.
 *
 * @param roleId - the role
 * @param name - the new name, unique without regard to case
 */
export function demoRenameRole(roleId: string, name: string): AdminRole {
  if (roleId === OWNER_ROLE) throw new Error('demo: the owner role cannot change')
  const role = storedRole(roleId)
  const trimmed = freeName(name, roleId)
  const before = roleName(role)
  // A renamed preset is a hand-named role from now on.
  role.preset = null
  role.name = trimmed
  record('role_renamed', `${before} → ${trimmed}`)
  save()
  return asRole(role)
}

/**
 * Delete a role that is not the owner's and that nobody holds.
 *
 * @param roleId - the role
 */
export function demoDeleteRole(roleId: string): void {
  if (roleId === OWNER_ROLE) throw new Error('demo: the owner role cannot change')
  const role = storedRole(roleId)
  const demo = load()
  if (demo.team.some((m) => m.role_id === roleId)) throw new Error('demo: the role is held')
  demo.roles = demo.roles.filter((r) => r.id !== roleId)
  record('role_deleted', roleName(role))
  save()
}

/**
 * Set a level of a role that is not the owner's.
 *
 * @param roleId - the role
 * @param module - the module
 * @param level - the new level
 */
export function demoSetRoleAccess(
  roleId: string,
  module: ConsoleModuleKey,
  level: AccessLevel,
): AdminRole {
  if (roleId === OWNER_ROLE) throw new Error('demo: the owner role cannot change')
  const role = storedRole(roleId)
  role.access[module] = level
  record('role_access_changed', `${roleName(role)} · ${t(`console.modules.${module}`)}`)
  save()
  return asRole(role)
}

/** The team. */
export function demoTeam(): AdminTeamMember[] {
  return load().team.map(asMember)
}

/**
 * Give a member who is not the owner another role that is not the owner's.
 *
 * @param userId - the member
 * @param roleId - the new role
 */
export function demoSetMemberRole(userId: string, roleId: string): AdminTeamMember {
  const member = load().team.find((m) => m.user_id === userId)
  if (!member) throw new Error(`demo: no member ${userId}`)
  if (member.role_id === OWNER_ROLE || roleId === OWNER_ROLE)
    throw new Error('demo: the owner role cannot be given or taken')
  const role = storedRole(roleId)
  member.role_id = roleId
  record('role_assigned', `${member.name} · ${roleName(role)}`)
  save()
  return asMember(member)
}

/** The people outside the team. */
function outsiders(): AdminCandidate[] {
  const inTeam = new Set(load().team.map((m) => m.user_id))
  return everybody()
    .filter((person) => !inTeam.has(person.user_id))
    .map((person) => ({ ...person, username: null, avatar_url: null }))
}

/**
 * The people outside the team that a search finds.
 *
 * @param q - part of a name, an e-mail or a Telegram id; too short -- nobody
 */
export function demoCandidates(q: string): AdminCandidate[] {
  if (q.trim().length < CANDIDATE_QUERY_MIN) return []
  return outsiders().filter((person) =>
    textMatches(q, person.name, person.email, person.telegram_id),
  )
}

/**
 * Add somebody outside the team in a role that is not the owner's. As the
 * server will, it takes this from the owner alone.
 *
 * @param userId - the person
 * @param roleId - the role
 */
export function demoAddMember(userId: string, roleId: string): AdminTeamMember {
  if (viewedRole().id !== OWNER_ROLE) throw new Error('demo: only the owner adds to the team')
  const person = outsiders().find((c) => c.user_id === userId)
  if (!person) throw new Error(`demo: ${userId} cannot be added`)
  if (roleId === OWNER_ROLE) throw new Error('demo: the owner role cannot be given or taken')
  const role = storedRole(roleId)
  const member: StoredMember = {
    user_id: userId,
    name: person.name,
    username: person.username,
    role_id: roleId,
  }
  const demo = load()
  demo.team.push(member)
  record('member_added', `${member.name} · ${roleName(role)}`)
  save()
  return asMember(member)
}

/**
 * Remove a member who is not the owner.
 *
 * @param userId - the member
 */
export function demoRemoveMember(userId: string): void {
  const demo = load()
  const member = demo.team.find((m) => m.user_id === userId)
  if (!member) throw new Error(`demo: no member ${userId}`)
  if (member.role_id === OWNER_ROLE) throw new Error('demo: the owner cannot be removed')
  // Written down first: the one removing may be the member removed.
  record('member_removed', member.name)
  const left = { user_id: userId, name: member.name, role: { ...storedRole(member.role_id) } }
  // One record a person: removed a second time, the later role is the one kept.
  demo.former = [...(demo.former ?? []).filter((m) => m.user_id !== userId), left]
  demo.team = demo.team.filter((m) => m.user_id !== userId)
  save()
}

/** Who did a journal entry and in which role: a member now, or one who has left. */
function actorOf(userId: string): AuditEntry['actor'] {
  const { team, former = [] } = load()
  const member = team.find((m) => m.user_id === userId)
  if (member)
    return {
      user_id: userId,
      name: member.name,
      role_name: roleName(storedRole(member.role_id)),
    }
  const left = former.find((m) => m.user_id === userId) as FormerMember
  return { user_id: userId, name: left.name, role_name: roleName(left.role) }
}

/**
 * One page of the journal, newest first.
 *
 * @param query - the filters and the page
 */
export function demoAudit(query: AuditQuery): AuditPage {
  const { log } = load()
  const from = DateTime.fromISO(query.from).toMillis()
  const to = DateTime.fromISO(query.to).toMillis()
  const needle = query.q?.trim().toLowerCase() ?? ''
  const matched = log
    .filter((entry) => {
      const at = DateTime.fromISO(entry.at).toMillis()
      return (
        at >= from &&
        at < to &&
        (query.actor_id === undefined || entry.actor_id === query.actor_id) &&
        (query.module === undefined || entry.module === query.module) &&
        (needle === '' || entry.object.toLowerCase().includes(needle))
      )
    })
    .sort((a, b) => b.at.localeCompare(a.at))
  const items = matched
    .slice(query.offset, query.offset + query.limit)
    .map((entry): AuditEntry => ({
      id: entry.id,
      at: entry.at,
      actor: actorOf(entry.actor_id),
      module: entry.module,
      action: entry.action,
      object: entry.object,
    }))
  return { items, total: matched.length }
}
