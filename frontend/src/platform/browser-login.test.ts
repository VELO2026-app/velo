// =============================================================================
// VELO Frontend -- platform/browser-login.ts (Standalone phase 3)
// =============================================================================
//
// The mark (one-time, localStorage) and the return (read once, wiped from
// the address bar). Driven on happy-dom's real window: history.replaceState
// moves window.location the way a browser does.
// =============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import {
  BOT_HINT_KEY,
  LOGIN_MARK_KEY,
  RETURN_PATH,
  carryBotHint,
  safeLoginDestination,
  takeBotHint,
  newMark,
  rememberLoginMark,
  takeLoginMark,
  takeLoginReturn,
} from '@/platform/browser-login'

function openAt(url: string): void {
  window.history.replaceState(null, '', url)
}

describe('newMark', () => {
  it('is 43 base64url characters -- within the backend bounds (32..128, [A-Za-z0-9_-])', () => {
    const mark = newMark()
    expect(mark).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('is fresh every time', () => {
    const marks = new Set(Array.from({ length: 50 }, () => newMark()))
    expect(marks.size).toBe(50)
  })
})

describe('the mark', () => {
  beforeEach(() => localStorage.clear())

  it('is taken once: the second take finds nothing', () => {
    rememberLoginMark({ state: 'S1', mark: 'M1' })
    expect(takeLoginMark()).toEqual({ state: 'S1', mark: 'M1' })
    expect(takeLoginMark()).toBeNull()
    expect(localStorage.getItem(LOGIN_MARK_KEY)).toBeNull()
  })

  it('a later start replaces the earlier one', () => {
    rememberLoginMark({ state: 'S1', mark: 'M1' })
    rememberLoginMark({ state: 'S2', mark: 'M2' })
    expect(takeLoginMark()).toEqual({ state: 'S2', mark: 'M2' })
  })

  it.each([
    ['not JSON', '{oops'],
    ['no mark', JSON.stringify({ state: 'S' })],
    ['empty mark', JSON.stringify({ state: 'S', mark: '' })],
    ['empty state', JSON.stringify({ state: '', mark: 'M' })],
    ['wrong types', JSON.stringify({ state: 1, mark: 2 })],
    ['null', 'null'],
  ])('garbage (%s) reads as no mark -- and is removed', (_label, raw) => {
    localStorage.setItem(LOGIN_MARK_KEY, raw)
    expect(takeLoginMark()).toBeNull()
    expect(localStorage.getItem(LOGIN_MARK_KEY)).toBeNull()
  })

  it('carries the destination of the sign-in; a destination that is not an app path is dropped', () => {
    rememberLoginMark({ state: 'S1', mark: 'M1', destination: '/admin/masters' })
    expect(takeLoginMark()).toEqual({ state: 'S1', mark: 'M1', destination: '/admin/masters' })

    localStorage.setItem(
      LOGIN_MARK_KEY,
      JSON.stringify({ state: 'S1', mark: 'M1', destination: 'https://evil.example/' }),
    )
    expect(takeLoginMark()).toEqual({ state: 'S1', mark: 'M1' })
  })

  it('FE-281: a link keeps its kind; a mark written without one is a sign-in; garbage is a sign-in', () => {
    rememberLoginMark({ state: 'S1', mark: 'M1', kind: 'link' })
    expect(takeLoginMark()).toMatchObject({ state: 'S1', mark: 'M1', kind: 'link' })

    rememberLoginMark({ state: 'S2', mark: 'M2' })
    expect(takeLoginMark()?.kind).toBeUndefined()

    localStorage.setItem(
      LOGIN_MARK_KEY,
      JSON.stringify({ state: 'S3', mark: 'M3', kind: 'something else' }),
    )
    expect(takeLoginMark()?.kind).toBeUndefined()
  })

  it('storage that throws: no mark (the return is then refused -- the safe side)', () => {
    const blocked = (): Storage => {
      throw new DOMException('blocked', 'SecurityError')
    }
    expect(() => rememberLoginMark({ state: 'S', mark: 'M' }, blocked)).not.toThrow()
    expect(takeLoginMark(blocked)).toBeNull()
  })
})

describe('the bot hint flag', () => {
  beforeEach(() => sessionStorage.clear())

  it('is taken once: it serves one landing', () => {
    carryBotHint(true)
    expect(takeBotHint()).toBe(true)
    expect(takeBotHint()).toBe(false)
    expect(sessionStorage.getItem(BOT_HINT_KEY)).toBeNull()
  })

  it('carrying "no hint" clears a flag an earlier sign-in left', () => {
    carryBotHint(true)
    carryBotHint(false)
    expect(takeBotHint()).toBe(false)
  })

  it('nothing carried reads as no hint', () => {
    expect(takeBotHint()).toBe(false)
  })

  it('storage that throws reads as no hint and carries nothing, without throwing', () => {
    const blocked = (): Storage => {
      throw new Error('blocked')
    }
    expect(() => carryBotHint(true, blocked)).not.toThrow()
    expect(takeBotHint(blocked)).toBe(false)
  })
})

describe('takeLoginReturn', () => {
  beforeEach(() => openAt('/'))

  it('reads code and state and wipes them from the address -- history.state kept', () => {
    openAt(`${RETURN_PATH}?code=C1&state=S1`)
    window.history.replaceState({ router: 'owned' }, '', window.location.href)

    expect(takeLoginReturn()).toEqual({ code: 'C1', state: 'S1', error: null })
    expect(window.location.pathname).toBe('/')
    expect(window.location.search).toBe('')
    expect(window.history.state).toEqual({ router: 'owned' })
  })

  it('a second read of the same page finds nothing -- a reload cannot replay the state', () => {
    openAt(`${RETURN_PATH}?code=C1&state=S1`)
    takeLoginReturn()
    expect(takeLoginReturn()).toBeNull()
  })

  it('reads an error from Telegram', () => {
    openAt(`${RETURN_PATH}?error=access_denied&state=S1`)
    expect(takeLoginReturn()).toEqual({ code: null, state: 'S1', error: 'access_denied' })
    expect(window.location.search).toBe('')
  })

  it('the return path with nothing on it is not a return', () => {
    openAt(RETURN_PATH)
    expect(takeLoginReturn()).toBeNull()
  })

  it('empty parameters count as absent', () => {
    openAt(`${RETURN_PATH}?code=&state=`)
    expect(takeLoginReturn()).toBeNull()
  })

  it('any other page is left alone -- its query untouched', () => {
    openAt('/user/dashboard?code=C1&state=S1')
    expect(takeLoginReturn()).toBeNull()
    expect(window.location.pathname).toBe('/user/dashboard')
    expect(window.location.search).toBe('?code=C1&state=S1')
  })
})

describe('safeLoginDestination', () => {
  it.each(['/admin', '/admin/masters?status=pending'])('an app path is kept: %s', (path) => {
    expect(safeLoginDestination(path)).toBe(path)
  })

  it.each([
    ['another host', '//evil.example/console'],
    ['another host, backslash', '/\\evil.example'],
    ['an absolute URL', 'https://evil.example/console'],
    ['the root', '/'],
    ['the root with a query', '/?x=1'],
    ['the return path', `${RETURN_PATH}?code=C&state=S`],
    ['too long', `/${'a'.repeat(1024)}`],
    ['a control character', '/console\n/masters'],
    ['a NUL', '/console\u0000'],
    ['not a string', 42],
  ])('not a destination: %s', (_label, path) => {
    expect(safeLoginDestination(path)).toBeNull()
  })
})
