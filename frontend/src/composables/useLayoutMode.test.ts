import { beforeEach, describe, expect, it, vi } from 'vitest'

const skin = vi.hoisted(() => ({ layouts: {} as Record<string, string> }))
vi.mock('virtual:skin-brand', () => ({
  get SKIN_LAYOUTS() {
    return skin.layouts
  },
}))

import { useLayoutMode } from '@/composables/useLayoutMode'

describe('useLayoutMode', () => {
  beforeEach(() => {
    skin.layouts = {}
  })

  it('is classic without the skin field: the core, gold and every older package', () => {
    expect(useLayoutMode('diary')).toBe('classic')
  })

  it("is the mode the skin's layouts names for the family", () => {
    skin.layouts = { diary: 'goodo' }
    expect(useLayoutMode('diary')).toBe('goodo')
  })
})
