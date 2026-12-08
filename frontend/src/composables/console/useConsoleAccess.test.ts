// =============================================================================
// VELO Frontend -- the console's access where no levels exist (FE-367)
// =============================================================================
//
// A normal build has no roles: the screens that hide their actions by level
// must find everything allowed. The levels of a demo build are tested on the
// screens that read them.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'

describe('useConsoleAccess in a build without levels', () => {
  it('opens every module and lets it be acted in', () => {
    const { allows, manages } = useConsoleAccess()

    expect(allows('support')).toBe(true)
    expect(manages('support')).toBe(true)
  })

  // The money of a build without levels is the server's call alone.
  it('shows money exactly where the server does', () => {
    const { maySeeMoney } = useConsoleAccess()

    expect(maySeeMoney(true)).toBe(true)
    expect(maySeeMoney(false)).toBe(false)
    expect(maySeeMoney(undefined)).toBe(false)
  })
})
