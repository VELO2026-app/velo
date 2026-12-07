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
      () => api.setAdminRoleAccess('r', 'mail', 'view'),
      () => api.getAdminTeam(),
      () => api.setAdminMemberRole('u', 'r'),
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
    await expect(api.setAdminRoleAccess('demo-role-owner', 'mail', 'none')).rejects.toThrow()

    await api.setAdminRoleAccess('demo-role-support', 'mail', 'view')
    const reloaded = await load()
    const support = (await reloaded.getAdminRoles()).find((r) => r.id === 'demo-role-support')
    expect(support?.access.mail).toBe('view')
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
