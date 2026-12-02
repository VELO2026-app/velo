import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LAYOUT_FAMILIES as BUILD_FAMILIES,
  LAYOUT_MODES as BUILD_MODES,
} from '../../scripts/lib/skin-package.mjs'
import {
  LAYOUT_FAMILIES,
  LAYOUT_MODES,
  applyLayoutAttributes,
  layoutModeOf,
} from '@/platform/layout'

// The build's brand module is the core's (no package): every family draws classic.
vi.mock('virtual:skin-brand', () => ({ SKIN_LAYOUTS: {} }))

// This project runs in node: the one dom helper the module calls writes into a map.
const attributes = vi.hoisted(() => new Map<string, string>())
vi.mock('@/platform/dom', () => ({
  setRootAttribute: (name: string, value: string) => attributes.set(name, value),
}))

describe('layout modes (FE-303, contract 2.6)', () => {
  beforeEach(() => attributes.clear())

  it('the runtime lists equal the build-side lists the validator checks against', () => {
    expect([...LAYOUT_FAMILIES].sort()).toEqual([...BUILD_FAMILIES].sort())
    expect([...LAYOUT_MODES].sort()).toEqual([...BUILD_MODES].sort())
  })

  it('the core build and an older package (no record, no family) draw classic', () => {
    for (const family of LAYOUT_FAMILIES) {
      expect(layoutModeOf(family)).toBe('classic')
      expect(layoutModeOf(family, {})).toBe('classic')
    }
  })

  it('a family takes the mode the record names, and only that family', () => {
    expect(layoutModeOf('diary', { diary: 'alt' })).toBe('alt')
    expect(layoutModeOf('diary', { diary: 'classic' })).toBe('classic')
    expect(layoutModeOf('analytics', { diary: 'alt' })).toBe('classic')
  })

  it('an unknown value reads as classic, never as a mode of its own', () => {
    for (const value of ['Alt', 'modern', '', undefined])
      expect(layoutModeOf('diary', { diary: value })).toBe('classic')
  })

  it('the core build puts classic on <html> for every family (the start-up call)', () => {
    applyLayoutAttributes()
    expect(Object.fromEntries(attributes)).toEqual({
      'data-layout-diary': 'classic',
      'data-layout-analytics': 'classic',
      'data-layout-checkin': 'classic',
    })
  })

  it('a record changes only the families it names', () => {
    applyLayoutAttributes({ diary: 'alt' })
    expect(attributes.get('data-layout-diary')).toBe('alt')
    expect(attributes.get('data-layout-analytics')).toBe('classic')
    expect(attributes.get('data-layout-checkin')).toBe('classic')
  })
})
