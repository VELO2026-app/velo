import { afterEach, describe, expect, it } from 'vitest'
import { applyInstanceConfig } from '@/platform/instance'
import { showsWebStub } from './webStub'

// FE-293: the web stub or the sign-in screen for a signed-out browser visitor.

afterEach(() => applyInstanceConfig(null))

describe('showsWebStub', () => {
  describe('login_email off', () => {
    it.each([
      null,
      '/user/diary',
      '/open/notification_settings',
      '/administrator',
      '/master/apply',
    ])('the stub for %s', (destination) => {
      applyInstanceConfig({ options: { login_email: 'false' } })
      expect(showsWebStub(destination, null)).toBe(true)
    })

    it.each(['/admin', '/admin/', '/admin/users?page=2', '/admin?tab=x', '/admin#top'])(
      'the console sign-in for %s',
      (destination) => {
        applyInstanceConfig({ options: { login_email: 'false' } })
        expect(showsWebStub(destination, null)).toBe(false)
      },
    )
  })

  // A refused or expired return from Telegram: the sign-in screen says why,
  // whatever the destination (a foreign return carries none).
  it.each(['foreign', 'expired', 'cancelled'] as const)(
    'login_email off, a %s notice: the sign-in screen, not the stub',
    (notice) => {
      applyInstanceConfig({ options: { login_email: 'false' } })
      expect(showsWebStub(null, notice)).toBe(false)
      expect(showsWebStub('/user/diary', notice)).toBe(false)
    },
  )

  it.each([null, '/user/diary', '/admin'])(
    'login_email on: the sign-in screen for %s (an e-mail account has no other way in)',
    (destination) => {
      applyInstanceConfig({ options: { login_email: 'true' } })
      expect(showsWebStub(destination, null)).toBe(false)
    },
  )
})
