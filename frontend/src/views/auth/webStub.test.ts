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
      expect(showsWebStub(destination)).toBe(true)
    })

    it.each(['/admin', '/admin/', '/admin/users?page=2', '/admin?tab=x', '/admin#top'])(
      'the console sign-in for %s',
      (destination) => {
        applyInstanceConfig({ options: { login_email: 'false' } })
        expect(showsWebStub(destination)).toBe(false)
      },
    )
  })

  it.each([null, '/user/diary', '/admin'])(
    'login_email on: the sign-in screen for %s (an e-mail account has no other way in)',
    (destination) => {
      applyInstanceConfig({ options: { login_email: 'true' } })
      expect(showsWebStub(destination)).toBe(false)
    },
  )
})
