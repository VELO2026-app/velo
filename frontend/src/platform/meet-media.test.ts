// =============================================================================
// VELO Frontend -- platform/meet-media.ts: this device (FE-197)
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeLibrary, FakeTrack } from '@/platform/meet-lib.testing'

let fake = fakeLibrary()
vi.mock('@/platform/meet-lib', () => ({ loadMeetLibrary: async () => fake.library }))
const webkit = vi.fn(() => false)
vi.mock('@/platform/dom', () => ({ isWebKitEngine: () => webkit() }))

const media = await import('@/platform/meet-media')
const refuse = (name: string) => Object.assign(new Error(name), { name: `gum.${name}` })

beforeEach(() => {
  fake = fakeLibrary()
  webkit.mockReturnValue(false)
})

describe('openMeetDevices', () => {
  it('asks for both with one prompt', async () => {
    const mic = new FakeTrack('audio')
    const camera = new FakeTrack('video')
    fake.library.createLocalTracks.mockResolvedValue([camera, mic])
    await expect(media.openMeetDevices()).resolves.toEqual({ mic, camera })
    expect(fake.library.createLocalTracks).toHaveBeenCalledTimes(1)
  })

  it('no camera on the device: the microphone still opens', async () => {
    const mic = new FakeTrack('audio')
    fake.library.createLocalTracks.mockImplementation(async ({ devices }) => {
      if (devices.includes('video')) throw refuse('NOT_FOUND')
      return [mic]
    })
    await expect(media.openMeetDevices()).resolves.toEqual({ mic, camera: 'missing' })
  })

  it('a refusal in Safari is not followed by more prompts', async () => {
    webkit.mockReturnValue(true)
    fake.library.createLocalTracks.mockRejectedValue(refuse('PERMISSION_DENIED'))
    await expect(media.openMeetDevices()).resolves.toEqual({ mic: 'denied', camera: 'denied' })
    expect(fake.library.createLocalTracks).toHaveBeenCalledTimes(1)
  })
})

it.each([
  ['PERMISSION_DENIED', 'denied'],
  ['NOT_FOUND', 'missing'],
  ['GENERAL', 'busy'],
])('%s is told as %s', async (name, problem) => {
  fake.library.createLocalTracks.mockRejectedValue(refuse(name))
  await expect(media.openMeetDevice('mic', 'm2')).rejects.toMatchObject({ problem })
})

it('lists devices by kind; no choice of speaker where the browser gives none', async () => {
  const device = (kind: string, deviceId: string) => ({ kind, deviceId, label: deviceId })
  fake.library.mediaDevices.enumerateDevices.mockImplementation((done) =>
    done([
      device('audioinput', 'm1'),
      device('videoinput', ''),
      device('videoinput', 'c1'),
      device('audiooutput', 's1'),
    ]),
  )
  await expect(media.listMeetDevices()).resolves.toMatchObject({
    mic: [{ id: 'm1' }],
    camera: [{ id: 'c1' }],
    speaker: [{ id: 's1' }],
  })
  fake.library.mediaDevices.isDeviceChangeAvailable.mockReturnValue(false)
  await expect(media.listMeetDevices()).resolves.toMatchObject({ speaker: [] })
})

describe('keepScreenAwake', () => {
  const sentinel = { release: vi.fn().mockResolvedValue(undefined) }
  const request = vi.fn()
  beforeEach(() => {
    sentinel.release.mockClear()
    request.mockReset().mockResolvedValue(sentinel)
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true })
  })
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'wakeLock')
  })

  it('asks at once and after every return to the page; lets go at the end', async () => {
    const letSleep = media.keepScreenAwake()
    await Promise.resolve()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledTimes(2)
    await Promise.resolve()
    letSleep()
    expect(sentinel.release).toHaveBeenCalled()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('granted after the call was closed: released at once', async () => {
    media.keepScreenAwake()()
    await vi.waitFor(() => expect(sentinel.release).toHaveBeenCalled())
  })

  it('refused, or not there at all: nothing breaks', async () => {
    request.mockRejectedValue(new Error('battery'))
    media.keepScreenAwake()()
    Reflect.deleteProperty(navigator, 'wakeLock')
    expect(() => media.keepScreenAwake()()).not.toThrow()
    await Promise.resolve()
  })
})

it('a camera turned off is not a camera that went away', async () => {
  const camera = new FakeTrack('video')
  const gone = vi.fn()
  await media.watchMeetTrackEnd(camera as never, gone)
  camera.emit('track.LOCAL_TRACK_STOPPED')
  expect(gone).not.toHaveBeenCalled()
  camera.ended = true
  camera.emit('track.LOCAL_TRACK_STOPPED')
  expect(gone).toHaveBeenCalledTimes(1)
})
