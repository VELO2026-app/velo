import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONSOLE_MODULES,
  consoleManages,
  consoleModuleOf,
  consoleAllows,
  groupHasCaption,
  type ModuleAccess,
} from '@/utils/console/modules'
import { consoleNavGroups } from '@/utils/console/nav'
import { consoleRoutes } from '@/router/routes/console'

describe('consoleNavGroups', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps Finance without the payments option in a build with the finance reports', () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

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
      ['growth', ['analytics', 'mail']],
      ['system', ['settings']],
    ])
  })

  it('drops Finance without the payments option, and nothing else with it', () => {
    const groups = consoleNavGroups((option) => option !== 'payments')

    expect(groups.flatMap((g) => g.modules.map((m) => m.key))).toEqual([
      'dashboard',
      'masters',
      'users',
      'schools',
      'practices',
      'catalog',
      'moderation',
      'support',
      'analytics',
      'mail',
      'settings',
    ])
    // The group goes with its only module.
    expect(groups.map((g) => g.key)).not.toContain('money')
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
  const levels = (mail?: string) => (mail ? { mail } : {}) as ModuleAccess

  it.each([
    ['no levels', null, true],
    ['manage', levels('manage'), true],
    ['view', levels('view'), false],
    ['none', levels('none'), false],
    ['a module the levels do not name', levels(), false],
    ['a level the console does not know', levels('edit'), false],
  ])('answers for %s', (_case, access, expected) => {
    expect(consoleManages(access, 'mail')).toBe(expected)
  })
})

describe('consoleModuleOf', () => {
  it.each([
    ['console-masters', 'masters'],
    ['console-masters-detail', 'masters'],
    ['console-mail', 'mail'],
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

  it('the Finance route drops the payments requirement in that build only', () => {
    const financeMeta = () =>
      consoleRoutes()[0]?.children?.find((r) => r.name === 'console-finance')?.meta

    expect(financeMeta()).toEqual({ option: 'payments' })
    vi.stubGlobal('__FINANCE_DEMO__', true)
    expect(financeMeta()).toEqual({})
  })
})

describe('consoleAllows', () => {
  const levels = (mail?: string) => (mail === undefined ? {} : { mail }) as ModuleAccess

  it.each([
    ['levels not received', null, true],
    ['manage', levels('manage'), true],
    ['view', levels('view'), true],
    ['none', levels('none'), false],
    ['a module the levels do not name', levels(), false],
    ['an empty level', levels(''), false],
    ['a level the console does not know', levels('edit'), false],
  ])('answers for %s', (_case, access, expected) => {
    expect(consoleAllows(access, 'mail')).toBe(expected)
  })
})
