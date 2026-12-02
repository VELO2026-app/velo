import { describe, expect, it, vi } from 'vitest'
import {
  LAYOUT_FAMILIES as BUILD_FAMILIES,
  LAYOUT_MODES as BUILD_MODES,
} from '../../scripts/lib/skin-package.mjs'
import {
  DEFAULT_LAYOUT_MODE,
  LAYOUT_FAMILIES,
  LAYOUT_MODES,
  applyLayoutAttributes,
  layoutAttribute,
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
  it('the runtime lists equal the build-side lists the validator checks against', () => {
    expect([...LAYOUT_FAMILIES]).toEqual(BUILD_FAMILIES)
    expect([...LAYOUT_MODES]).toEqual(BUILD_MODES)
  })

  it('classic is the default and the first mode', () => {
    expect(DEFAULT_LAYOUT_MODE).toBe('classic')
    expect(LAYOUT_MODES[0]).toBe('classic')
  })

  it('the core build and an older package (no record, no family) draw classic', () => {
    expect(layoutModeOf('diary')).toBe('classic')
    expect(layoutModeOf('diary', {})).toBe('classic')
  })

  it('a family takes the mode the record names', () => {
    expect(layoutModeOf('diary', { diary: 'goodo' })).toBe('goodo')
    expect(layoutModeOf('diary', { diary: 'classic' })).toBe('classic')
  })

  it('an unknown value reads as classic, never as a mode of its own', () => {
    for (const value of ['Goodo', 'modern', '', undefined])
      expect(layoutModeOf('diary', { diary: value })).toBe('classic')
  })

  it('applyLayoutAttributes puts data-layout-<family> on <html> for CSS', () => {
    applyLayoutAttributes({ diary: 'goodo' })
    expect(layoutAttribute('diary')).toBe('data-layout-diary')
    expect(attributes.get('data-layout-diary')).toBe('goodo')
    applyLayoutAttributes({})
    expect(attributes.get('data-layout-diary')).toBe('classic')
  })
})
