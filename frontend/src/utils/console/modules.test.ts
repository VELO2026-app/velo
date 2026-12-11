import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONSOLE_MODULES,
  consoleManages,
  consoleModuleOf,
  groupHasCaption,
  knownLevels,
  type ModuleAccess,
} from '@/utils/console/modules'
import { consoleNavGroups } from '@/utils/console/nav'
import { consoleRoutes } from '@/router/routes/console'

describe('consoleNavGroups', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // FE-397: the prices and rates need no payments option, so Finance stays in
  // every build; only the payout and promo tabs inside it go (ConsoleFinanceView).
  it.each([false, true])('keeps Finance without the payments option (demo build: %s)', (demo) => {
    vi.stubGlobal('__FINANCE_DEMO__', demo)

    const groups = consoleNavGroups((option) => option !== 'payments')

    expect(groups.find((g) => g.key === 'money')?.modules.map((m) => m.key)).toEqual(['finance'])
  })

  it('lists every module in menu groups when every instance option is on', () => {
    const groups = consoleNavGroups(() => true)

    expect(groups.map((g) => [g.key, g.modules.map((m) => m.key)])).toEqual([
      ['overview', ['dashboard']],
      ['people', ['masters', 'users', 'schools']],
      ['content', ['practices', 'catalog']],
      ['requests', ['moderation', 'support']],
      ['money', ['finance']],
      ['growth', ['analytics']],
      ['system', ['settings']],
    ])
  })

  it('drops nothing without the payments option', () => {
    const groups = consoleNavGroups((option) => option !== 'payments')

    expect(groups.flatMap((g) => g.modules.map((m) => m.key))).toEqual(
      CONSOLE_MODULES.map((m) => m.key),
    )
  })

  it('drops Schools without the schools option, and nothing else with it', () => {
    const groups = consoleNavGroups((option) => option !== 'schools')

    expect(groups.flatMap((g) => g.modules.map((m) => m.key))).toEqual(
      CONSOLE_MODULES.map((m) => m.key).filter((key) => key !== 'schools'),
    )
    expect(groups.find((g) => g.key === 'people')?.modules.map((m) => m.key)).toEqual([
      'masters',
      'users',
    ])
  })

  it('drops the modules the role may not open, and a group left empty', () => {
    const access = Object.fromEntries(CONSOLE_MODULES.map((m) => [m.key, 'none'])) as ModuleAccess
    access.dashboard = 'view'
    access.support = 'manage'

    const groups = consoleNavGroups(() => true, access)

    expect(groups.map((g) => [g.key, g.modules.map((m) => m.key)])).toEqual([
      ['overview', ['dashboard']],
      ['requests', ['support']],
    ])
  })

  it('drops the module of an option the instance does not have', () => {
    const groups = consoleNavGroups((option) => option !== 'schools')

    expect(groups.find((g) => g.key === 'people')?.modules.map((m) => m.key)).toEqual([
      'masters',
      'users',
    ])
  })
})

describe('consoleManages', () => {
  const levels = (support?: string) => (support ? { support } : {}) as ModuleAccess

  it.each([
    ['no levels', null, true],
    ['manage', levels('manage'), true],
    ['view', levels('view'), false],
    ['none', levels('none'), false],
    ['a module the levels do not name', levels(), false],
    ['a level the console does not know', levels('edit'), false],
  ])('answers for %s', (_case, access, expected) => {
    expect(consoleManages(access, 'support')).toBe(expected)
  })
})

describe('consoleModuleOf', () => {
  it.each([
    ['console-masters', 'masters'],
    ['console-masters-detail', 'masters'],
    ['console-analytics', 'analytics'],
    ['admin-masters', null],
    [undefined, null],
  ])('maps route %s to module %s', (name, key) => {
    expect(consoleModuleOf(name)).toBe(key)
  })
})

describe('groupHasCaption', () => {
  it('gives every group a caption except the overview', () => {
    expect(groupHasCaption('overview')).toBe(false)
    expect(groupHasCaption('people')).toBe(true)
  })
})

describe('consoleRoutes', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([false, true])('the Finance route needs no option (demo build: %s)', (demo) => {
    vi.stubGlobal('__FINANCE_DEMO__', demo)

    const financeMeta = consoleRoutes()[0]?.children?.find(
      (r) => r.name === 'console-finance',
    )?.meta

    expect(financeMeta).toEqual({})
  })

  it('the Schools route keeps its option', () => {
    const schoolsMeta = consoleRoutes()[0]?.children?.find(
      (r) => r.name === 'console-schools',
    )?.meta

    expect(schoolsMeta).toEqual({ option: 'schools' })
  })
})

describe('knownLevels', () => {
  const nothing = Object.fromEntries(CONSOLE_MODULES.map((m) => [m.key, 'none']))

  it('keeps view and manage; anything else, or nothing, reads as none', () => {
    const read = knownLevels({
      dashboard: 'manage',
      masters: 'view',
      users: 'none',
      schools: '',
      practices: 'edit',
      catalog: null,
    })

    expect(read).toEqual({ ...nothing, dashboard: 'manage', masters: 'view' })
    expect(knownLevels(undefined)).toEqual(nothing)
  })
})
