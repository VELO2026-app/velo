import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyInstanceConfig } from '@/platform/instance'
import { showsSignInColumns, showsWebStub } from './webStub'
import { stubBotUrl } from './webStubParts'

// FE-293: the web stub or the sign-in screen for a signed-out browser visitor.
// FE-297: the stub's link to the bot carries an `/open/<value>` address on.

const computer = vi.hoisted(() => ({ large: false }))
vi.mock('@/utils/masterWeb', () => ({ isComputerWindow: () => computer.large }))

afterEach(() => {
  applyInstanceConfig(null)
  computer.large = false
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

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

// FE-411: a build with the master's computer workplace lets a guest at a
// computer sign in; without the build switch the computer sees the stub as before.
describe('showsWebStub, the master workplace build switch', () => {
  it.each([
    { built: true, large: true, stub: false },
    { built: true, large: false, stub: true },
    { built: false, large: true, stub: true },
  ])('built $built, computer window $large -> stub $stub', ({ built, large, stub }) => {
    vi.stubGlobal('__MASTER_WEB__', built)
    computer.large = large
    applyInstanceConfig({ options: { login_email: 'false' } })

    expect(showsWebStub(null, null)).toBe(stub)
    expect(showsWebStub('/master/dashboard', null)).toBe(stub)
  })
})

// FE-427: the way to the bot beside the sign-in needs a computer, the build
// switch and a bot the instance names -- never the default link of INSTANCE.
describe('showsSignInColumns', () => {
  const BOT = 'https://t.me/velo_app_bot'

  it.each([
    { built: true, large: true, bot: BOT, columns: true },
    { built: true, large: true, bot: '', columns: false },
    { built: true, large: false, bot: BOT, columns: false },
    { built: false, large: true, bot: BOT, columns: false },
  ])(
    'built $built, computer window $large, bot "$bot" -> columns $columns',
    ({ built, large, bot, columns }) => {
      vi.stubGlobal('__MASTER_WEB__', built)
      vi.stubEnv('VITE_TELEGRAM_BOT_URL', '')
      computer.large = large
      applyInstanceConfig({ telegramBotUrl: bot })

      expect(showsSignInColumns()).toBe(columns)
    },
  )

  it('a bot named by the build is enough where /config.json names none', () => {
    vi.stubGlobal('__MASTER_WEB__', true)
    vi.stubEnv('VITE_TELEGRAM_BOT_URL', BOT)
    computer.large = true
    applyInstanceConfig({ telegramBotUrl: '' })

    expect(showsSignInColumns()).toBe(true)
  })
})

// FE-297: what an `/open/<value>` address hands on to the bot. The value is read
// by a private function, so the tables go through stubBotUrl: the value reaches
// the link, or the link stays the bot's own.
describe('stubBotUrl', () => {
  const BOT = 'https://t.me/velo_app_bot'

  it.each([
    ['/open/open_wallet', 'open_wallet'],
    ['/open/notification_settings', 'notification_settings'],
    [
      '/open/open_thread__0e9f6a5c-6d8e-4f73-9b4a-3c2d1e0f9a8b',
      'open_thread__0e9f6a5c-6d8e-4f73-9b4a-3c2d1e0f9a8b',
    ],
    // The router matches the path without regard to case and to the slash at the end.
    ['/Open/open_wallet/', 'open_wallet'],
    // What follows the path is no part of the value.
    ['/open/open_wallet?utm=mail', 'open_wallet'],
    ['/open/open_wallet#top', 'open_wallet'],
    // The router reads the value decoded; so does the stub.
    ['/open/open%5Fwallet', 'open_wallet'],
    ['/open/' + 'a'.repeat(64), 'a'.repeat(64)],
  ])('%s: the bot with ?startapp=%s', (destination, value) => {
    expect(stubBotUrl(BOT, destination)).toBe(`${BOT}?startapp=${value}`)
  })

  it.each([
    null,
    '/',
    '/user/diary',
    '/admin/users',
    '/open',
    '/open/',
    '/opening/open_wallet',
    '/user/open/open_wallet',
    '/open/open_wallet/more',
    // Not a value Telegram carries: too long, a character outside [A-Za-z0-9_-].
    '/open/' + 'a'.repeat(65),
    '/open/open.wallet',
    '/open/a%2Fb',
    '/open/a%20b',
    '/open/%E0%A4%A',
    '/open/%3Cscript%3E',
  ])('%s: the bot link as it is', (destination) => {
    expect(stubBotUrl(BOT, destination)).toBe(BOT)
  })

  it('keeps another query of the bot link and replaces a startapp of its own', () => {
    expect(stubBotUrl(`${BOT}?start=x`, '/open/open_wallet')).toBe(
      `${BOT}?start=x&startapp=open_wallet`,
    )
    expect(stubBotUrl(`${BOT}?startapp=old`, '/open/open_wallet')).toBe(
      `${BOT}?startapp=open_wallet`,
    )
  })

  it('a bot link that is no URL: left as it is', () => {
    expect(stubBotUrl('velo_app_bot', '/open/open_wallet')).toBe('velo_app_bot')
  })
})
