// =============================================================================
// VELO Frontend -- the admin roles data layer and its demo (FE-270)
// =============================================================================
//
// In a normal build every function rejects: nothing about access exists there.
// In a demo build the demo stands in for the backend, so what it enforces is
// pinned here: the owner's role never changes hands, a change lands in the
// journal, and the levels survive the reload of a typed link.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Api = typeof import('@/api/adminAccess')

/** The layer as a freshly loaded page has it. */
async function load(): Promise<Api> {
  vi.resetModules()
  return import('@/api/adminAccess')
}

const MONTH = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }
const PAGE = { limit: 100, offset: 0 }

describe('admin access without a data source (a normal build)', () => {
  it('rejects every request', async () => {
    const api = await load()
    const calls = [
      () => api.getMyAdminAccess(),
      () => api.previewAdminRole(null),
      () => api.getAdminRoles(),
      () => api.createAdminRole('x'),
      () => api.setAdminRoleAccess('r', 'analytics', 'view'),
      () => api.getAdminTeam(),
      () => api.setAdminMemberRole('u', 'r'),
      () => api.renameAdminRole('r', 'x'),
      () => api.deleteAdminRole('r'),
      () => api.getAdminCandidates(''),
      () => api.addAdminMember('u', 'r'),
      () => api.removeAdminMember('u'),
      () => api.getAdminAudit({ ...MONTH, ...PAGE }),
    ]
    for (const call of calls) await expect(call()).rejects.toThrow('no data source')
  })
})

describe('admin access demo', () => {
  let api: Api

  beforeEach(async () => {
    // The 24th, noon: the demo spreads its journal from the 1st to now.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    vi.stubGlobal('__FINANCE_DEMO__', true)
    sessionStorage.clear()
    api = await load()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('opens as the owner with every module, and the preset admin without money and rights', async () => {
    const mine = await api.getMyAdminAccess()
    expect(mine.role.is_owner).toBe(true)
    expect(new Set(Object.values(mine.access))).toEqual(new Set(['manage']))

    const admin = (await api.getAdminRoles()).find((r) => r.id === 'demo-role-admin')
    // BE-252: everything but finance and rights.
    const notManaged = Object.entries(admin?.access ?? {}).filter(([, level]) => level !== 'manage')
    expect(notManaged).toEqual([
      ['finance', 'none'],
      ['settings', 'none'],
    ])
  })

  it('names the preset role only once the console catalog is in', async () => {
    const locales = await import('@/locales')
    let merged = (): void => {}
    const catalog = vi.spyOn(locales, 'ensureCatalogs').mockReturnValue(
      new Promise<void>((resolve) => {
        merged = resolve
      }),
    )
    let answered = false
    const asked = api.getMyAdminAccess().then(() => {
      answered = true
    })
    await vi.dynamicImportSettled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(answered).toBe(false)

    merged()
    await asked
    expect(catalog).toHaveBeenCalledWith(['admin'])
  })

  it('looks at the console as a role until told otherwise, also after a reload', async () => {
    await api.previewAdminRole('demo-role-support')
    const reloaded = await load()
    expect((await reloaded.getMyAdminAccess()).role.id).toBe('demo-role-support')

    await reloaded.previewAdminRole(null)
    expect((await reloaded.getMyAdminAccess()).role.is_owner).toBe(true)
  })

  it('changes a level of a role, never of the owner, and keeps it over a reload', async () => {
    await expect(api.setAdminRoleAccess('demo-role-owner', 'analytics', 'none')).rejects.toThrow()

    await api.setAdminRoleAccess('demo-role-support', 'analytics', 'view')
    const reloaded = await load()
    const support = (await reloaded.getAdminRoles()).find((r) => r.id === 'demo-role-support')
    expect(support?.access.analytics).toBe('view')
    const [latest] = (await reloaded.getAdminAudit({ ...MONTH, ...PAGE })).items
    expect(latest?.action).toBe('role_access_changed')
    expect(latest?.module).toBe('settings')
  })

  it('adds a role with no access; a name that is taken is refused', async () => {
    const role = await api.createAdminRole('Auditor')
    expect(new Set(Object.values(role.access))).toEqual(new Set(['none']))

    await expect(api.createAdminRole(' auditor ')).rejects.toThrow()
    expect(await api.getAdminRoles()).toHaveLength(6)
  })

  it('gives a member another role, never the owner role, neither way', async () => {
    const [owner, admin] = await api.getAdminTeam()
    await expect(
      api.setAdminMemberRole(owner?.user_id ?? '', 'demo-role-support'),
    ).rejects.toThrow()
    await expect(api.setAdminMemberRole(admin?.user_id ?? '', 'demo-role-owner')).rejects.toThrow()

    const changed = await api.setAdminMemberRole(admin?.user_id ?? '', 'demo-role-support')
    expect(changed.role_id).toBe('demo-role-support')
    const [latest] = (await api.getAdminAudit({ ...MONTH, ...PAGE })).items
    expect(latest?.action).toBe('role_assigned')
    expect(latest?.object).toContain(admin?.name)
  })

  // The preset role names come from the console's catalog, which the console
  // has loaded before any of these calls; getMyAdminAccess loads it here.
  const named = () => api.getMyAdminAccess()

  /** The newest journal entry. */
  const latest = async () => (await api.getAdminAudit({ ...MONTH, ...PAGE })).items[0]

  it('renames a role but not the owner, to a name no other role has', async () => {
    await named()
    await expect(api.renameAdminRole('demo-role-owner', 'Boss')).rejects.toThrow()
    await expect(api.renameAdminRole('demo-role-support', ' модератор ')).rejects.toThrow()

    const renamed = await api.renameAdminRole('demo-role-support', ' Helpdesk ')
    expect(renamed.name).toBe('Helpdesk')
    // Its own name in another case is no clash.
    expect((await api.renameAdminRole('demo-role-support', 'helpdesk')).name).toBe('helpdesk')
    const reloaded = await load()
    expect((await reloaded.getAdminRoles()).map((r) => r.name)).toContain('helpdesk')
    expect((await latest())?.action).toBe('role_renamed')
    expect((await latest())?.object).toBe('Helpdesk → helpdesk')
  })

  it('deletes a role nobody holds, never the owner role, and gives its number away to nobody', async () => {
    const first = await api.createAdminRole('Auditor')
    const second = await api.createAdminRole('Guest')
    // The owner role is refused as the owner's, not merely as one somebody holds.
    await expect(api.deleteAdminRole('demo-role-owner')).rejects.toThrow('owner role')
    await expect(api.deleteAdminRole('demo-role-support')).rejects.toThrow('held')

    await api.deleteAdminRole(first.id)
    const ids = (await api.getAdminRoles()).map((r) => r.id)
    expect(ids).not.toContain(first.id)
    expect(ids).toContain('demo-role-support')
    expect((await latest())?.action).toBe('role_deleted')
    expect((await latest())?.object).toBe('Auditor')
    const third = await api.createAdminRole('Intern')
    expect(third.id).not.toBe(second.id)
  })

  it('adds somebody outside the team, never as the owner, and offers them no more', async () => {
    const [candidate] = await api.getAdminCandidates('@example.com')
    const id = candidate?.user_id ?? ''
    await expect(api.addAdminMember(id, 'demo-role-owner')).rejects.toThrow()
    await expect(api.addAdminMember('demo-admin-2', 'demo-role-support')).rejects.toThrow()

    const added = await api.addAdminMember(id, 'demo-role-support')

    expect(added.role_id).toBe('demo-role-support')
    expect((await api.getAdminTeam()).map((m) => m.user_id)).toContain(id)
    const left = await api.getAdminCandidates('@example.com')
    expect(left.map((c) => c.user_id)).not.toContain(id)
    expect((await latest())?.action).toBe('member_added')
    expect((await latest())?.object).toContain(candidate?.name)
  })

  it('finds a user outside the team by name, e-mail or Telegram id', async () => {
    const found = async (q: string) => (await api.getAdminCandidates(q)).map((c) => c.name)

    // The space keeps the address (first.last@...) from matching too.
    expect(await found('bohdan MELNYK')).toEqual(['Bohdan Melnyk'])
    expect(await found('iryna.savchuk@example.com')).toEqual(['Iryna Savchuk'])
    expect(await found('700000008')).toEqual(['Pavlo Hrytsenko'])
    // A member is not offered, however they are asked for.
    expect(await found('Marko')).toEqual([])
    // Too short a search lists nobody, spaces or not.
    expect(await found('')).toEqual([])
    expect(await found(' a ')).toEqual([])
    expect(await found('sa')).toEqual(['Iryna Savchuk'])
  })

  it('takes a new member from the owner alone', async () => {
    const role = await api.createAdminRole('Hr')
    await api.setAdminRoleAccess(role.id, 'settings', 'manage')
    await api.previewAdminRole(role.id)

    await expect(api.addAdminMember('demo-admin-new-1', 'demo-role-support')).rejects.toThrow(
      'only the owner',
    )

    await api.previewAdminRole(null)
    await api.addAdminMember('demo-admin-new-1', 'demo-role-support')
    expect((await api.getAdminTeam()).map((m) => m.user_id)).toContain('demo-admin-new-1')
  })

  it('removes a member but not the owner, and the journal still names who left', async () => {
    await named()
    await expect(api.removeAdminMember('demo-admin-1')).rejects.toThrow()
    await expect(api.removeAdminMember('nobody')).rejects.toThrow()

    // demo-admin-4 holds "support" and has actions in the journal.
    await api.removeAdminMember('demo-admin-4')
    const reloaded = await load()
    await reloaded.getMyAdminAccess()

    expect((await reloaded.getAdminTeam()).map((m) => m.user_id)).not.toContain('demo-admin-4')
    const outside = await reloaded.getAdminCandidates('@example.com')
    expect(outside.map((c) => c.user_id)).toContain('demo-admin-4')
    // The role they left with may go now; their past actions keep both words.
    await reloaded.deleteAdminRole('demo-role-support')
    const theirs = await reloaded.getAdminAudit({ ...MONTH, ...PAGE, actor_id: 'demo-admin-4' })
    expect(theirs.total).toBeGreaterThan(0)
    expect(theirs.items[0]?.actor).toMatchObject({
      name: 'Taras Koval',
      role_name: 'Поддержка',
    })

    // Back in the team, the journal names the role of today; gone again, the
    // role of the second leaving.
    const theirRole = async () =>
      (await reloaded.getAdminAudit({ ...MONTH, ...PAGE, actor_id: 'demo-admin-4' })).items[0]
        ?.actor.role_name
    await reloaded.addAdminMember('demo-admin-4', 'demo-role-moderator')
    expect(await theirRole()).toBe('Модератор')
    await reloaded.removeAdminMember('demo-admin-4')
    expect(await theirRole()).toBe('Модератор')
  })

  it('reads a state stored before the team could change', async () => {
    await api.getAdminTeam()
    await api.setAdminRoleAccess('demo-role-support', 'analytics', 'view')
    const key = 'velo-demo-admin-access'
    const stored = JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, unknown>
    delete stored.former
    sessionStorage.setItem(key, JSON.stringify(stored))
    const reloaded = await load()

    await reloaded.removeAdminMember('demo-admin-4')

    expect((await reloaded.getAdminAudit({ ...MONTH, ...PAGE })).total).toBeGreaterThan(0)
  })

  it('filters the journal by period, person, module and object, newest first, in pages', async () => {
    const all = await api.getAdminAudit({ ...MONTH, ...PAGE })
    expect(all.total).toBe(26)
    const times = all.items.map((e) => e.at)
    expect([...times].sort().reverse()).toEqual(times)

    const earlier = await api.getAdminAudit({
      from: '2026-10-01T00:00:00Z',
      to: MONTH.from,
      ...PAGE,
    })
    expect(earlier.total).toBe(8)

    const page = await api.getAdminAudit({ ...MONTH, limit: 20, offset: 20 })
    expect(page.total).toBe(26)
    expect(page.items.map((e) => e.id)).toEqual(all.items.slice(20).map((e) => e.id))

    const sample = all.items[0]
    const byPerson = await api.getAdminAudit({
      ...MONTH,
      ...PAGE,
      actor_id: sample?.actor.user_id,
    })
    expect(byPerson.total).toBeLessThan(all.total)
    expect(byPerson.items.every((e) => e.actor.user_id === sample?.actor.user_id)).toBe(true)

    const byModule = await api.getAdminAudit({ ...MONTH, ...PAGE, module: 'finance' })
    expect(byModule.total).toBeGreaterThan(0)
    expect(byModule.items.every((e) => e.module === 'finance')).toBe(true)

    const found = await api.getAdminAudit({ ...MONTH, ...PAGE, q: 's-318' })
    expect(found.total).toBeGreaterThan(0)
    expect(found.items.every((e) => e.object.includes('S-318'))).toBe(true)
  })
})
