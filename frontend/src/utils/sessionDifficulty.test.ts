import { describe, it, expect, vi } from 'vitest'

const mode = vi.hoisted(() => ({ diary: 'classic' }))
vi.mock('@/platform/layout', () => ({
  layoutModeOf: (family: string) => (family === 'diary' ? mode.diary : 'classic'),
}))

import { isDifficultyShown } from '@/utils/sessionDifficulty'

describe('isDifficultyShown', () => {
  it.each([
    ['classic', true],
    ['alt', false],
  ])('diary layout %s -> %s', (diary, shown) => {
    mode.diary = diary
    expect(isDifficultyShown()).toBe(shown)
  })
})
