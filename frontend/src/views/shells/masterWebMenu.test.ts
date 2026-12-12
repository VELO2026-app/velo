// =============================================================================
// VELO Frontend -- the screens the workplace menu opens (FE-429)
// =============================================================================
//
// The list of screens whose header has no "back" at a computer.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { isMasterWebMenuPath } from '@/views/shells/masterWebMenu'

describe('isMasterWebMenuPath', () => {
  it.each([
    '/master/dashboard',
    '/master/practices',
    '/master/groups',
    '/master/students',
    '/master/messages',
    '/master/analytics',
    '/master/schools',
    '/master/notifications',
    '/master/finance',
    '/master/promocodes',
    '/master/support',
  ])('%s is a section of the menu', (path) => {
    expect(isMasterWebMenuPath(path)).toBe(true)
  })

  it.each([
    '/master/groups/new',
    '/master/practices/42',
    '/master/messages/42',
    '/master/profile',
    '/master/profile/notifications',
    '/user/dashboard',
  ])('%s is not (a sub-screen, the profile, another zone)', (path) => {
    expect(isMasterWebMenuPath(path)).toBe(false)
  })
})
