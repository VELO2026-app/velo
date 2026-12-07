// =============================================================================
// VELO Frontend -- invented roles, team and journal of the admin demo (FE-270)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminAccess.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns the roles, enforces that the owner's role never changes and
// writes each change into the journal, the way the real API will. The people
// are invented. The state, and the role one looks as, live in sessionStorage:
// a typed link reloads the page, and the levels must survive it. It lives with
// the console screens because it names the preset roles from the console's
// lazy catalog (admin.json). Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { t } from '@/locales'
import type {
  AccessLevel,
  AdminRole,
  AdminTeamMember,
  AuditAction,
  AuditEntry,
  AuditPage,
  AuditQuery,
  ModuleAccess,
  MyAdminAccess,
} from '@/api/adminAccess'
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
  [1, 'mail', 'announcement_sent', '№ A-12'],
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
  state = { roles: seedRoles(), team, log: seedLog(team), preview: null }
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

/**
 * Add a role with no access.
 *
 * @param name - the name, unique without regard to case
 */
export function demoCreateRole(name: string): AdminRole {
  const { roles } = load()
  const trimmed = name.trim()
  if (roles.some((r) => roleName(r).toLowerCase() === trimmed.toLowerCase()))
    throw new Error(`demo: role "${trimmed}" exists`)
  const role: StoredRole = {
    id: `demo-role-custom-${roles.length + 1}`,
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

/**
 * One page of the journal, newest first.
 *
 * @param query - the filters and the page
 */
export function demoAudit(query: AuditQuery): AuditPage {
  const { team, log } = load()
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
  const items = matched.slice(query.offset, query.offset + query.limit).map((entry): AuditEntry => {
    const actor = team.find((m) => m.user_id === entry.actor_id) as StoredMember
    return {
      id: entry.id,
      at: entry.at,
      actor: {
        user_id: actor.user_id,
        name: actor.name,
        role_name: roleName(storedRole(actor.role_id)),
      },
      module: entry.module,
      action: entry.action,
      object: entry.object,
    }
  })
  return { items, total: matched.length }
}
