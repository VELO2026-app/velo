// =============================================================================
// VELO Frontend -- platform/meet-lib.ts: loading the library (FE-197)
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lib = {
  setLogLevel: vi.fn(),
  logLevels: { ERROR: 'error' },
  isWebRtcSupported: vi.fn(() => true),
  init: vi.fn(),
}
/** How many times the chunk was asked for, and whether it comes. */
const chunk = { asked: 0, comes: true }

/** A page that has not loaded anything yet. */
async function fresh() {
  vi.resetModules()
  vi.doMock('lib-jitsi-meet/dist/umd/lib-jitsi-meet.min.js', () => {
    chunk.asked += 1
    if (!chunk.comes) throw new Error('404')
    return { default: lib }
  })
  return import('@/platform/meet-lib')
}

beforeEach(() => {
  chunk.asked = 0
  chunk.comes = true
  lib.init.mockReset()
  lib.setLogLevel.mockReset()
  lib.isWebRtcSupported.mockReset().mockReturnValue(true)
  Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
})
afterEach(() => {
  vi.doUnmock('lib-jitsi-meet/dist/umd/lib-jitsi-meet.min.js')
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('loadMeetLibrary', () => {
  it('nothing of the call goes to third parties or stays on the device', async () => {
    const { loadMeetLibrary } = await fresh()
    await loadMeetLibrary()
    expect(lib.init).toHaveBeenCalledTimes(1)
    const [options] = lib.init.mock.calls[0] as [Record<string, unknown>]
    expect(options).toMatchObject({
      disableThirdPartyRequests: true,
      enableAnalyticsLogging: false,
    })
    const storage = options.externalStorage as Storage
    storage.setItem('jitsiLocalStorage', '1')
    expect(storage.getItem('jitsiLocalStorage')).toBe('1')
    expect(localStorage.length).toBe(0)
    expect(lib.setLogLevel).toHaveBeenCalledWith('error')
  })

  it('two callers at once set it up once', async () => {
    const { loadMeetLibrary } = await fresh()
    const [a, b] = await Promise.all([loadMeetLibrary(), loadMeetLibrary()])
    expect(a).toBe(b)
    expect(lib.init).toHaveBeenCalledTimes(1)
  })

  it('a chunk that did not come is asked for again by the next call', async () => {
    chunk.comes = false
    const { loadMeetLibrary } = await fresh()
    await expect(loadMeetLibrary()).rejects.toMatchObject({ reason: 'load' })
    chunk.comes = true
    await expect(loadMeetLibrary()).resolves.toBe(lib)
    expect(chunk.asked).toBe(2)
  })

  it.each([
    ['no calls in this browser', () => lib.isWebRtcSupported.mockReturnValue(false)],
    ['a page without media devices', () => Reflect.deleteProperty(navigator, 'mediaDevices')],
  ])('%s: unsupported, and the library is not started', async (_, take) => {
    take()
    const { loadMeetLibrary } = await fresh()
    await expect(loadMeetLibrary()).rejects.toMatchObject({ reason: 'unsupported' })
    expect(lib.init).not.toHaveBeenCalled()
  })
})
