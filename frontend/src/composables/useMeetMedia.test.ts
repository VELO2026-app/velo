// =============================================================================
// VELO Frontend -- useMeetMedia: the person's own devices (FE-197)
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import { FakeTrack } from '@/platform/meet-lib.testing'
import type { MeetMedia } from '@/composables/useMeetMedia'

class MeetDeviceError extends Error {
  constructor(readonly problem: string) {
    super(problem)
  }
}
const device = {
  openMeetDevice: vi.fn(),
  openMeetDevices: vi.fn(),
  listMeetDevices: vi.fn(),
  setMeetSpeaker: vi.fn(),
}
let onLevel: (level: number) => void
let onEnd: Map<unknown, () => void>
vi.mock('@/platform/meet-media', () => ({
  MeetDeviceError,
  openMeetDevice: (...a: unknown[]) => device.openMeetDevice(...a),
  openMeetDevices: () => device.openMeetDevices(),
  listMeetDevices: () => device.listMeetDevices(),
  setMeetSpeaker: (id: string) => device.setMeetSpeaker(id),
  currentMeetSpeaker: async () => 'default',
  watchMeetDevices: async () => () => undefined,
  watchMeetLevel: async (_track: unknown, handler: typeof onLevel) => {
    onLevel = handler
    return () => undefined
  },
  watchMeetTrackEnd: async (track: unknown, handler: () => void) => {
    onEnd.set(track, handler)
    return () => onEnd.delete(track)
  },
}))

const { useMeetMedia } = await import('@/composables/useMeetMedia')

const swap = vi.fn()
let scope: EffectScope
let media: MeetMedia
let mic: FakeTrack
let camera: FakeTrack
const START = { mic: true, camera: true, askCamera: true }

beforeEach(() => {
  onEnd = new Map()
  mic = new FakeTrack('audio', null, 'mic-1')
  camera = new FakeTrack('video', null, 'cam-1')
  swap.mockReset().mockResolvedValue(undefined)
  device.openMeetDevices.mockReset().mockResolvedValue({ mic, camera })
  device.openMeetDevice.mockReset()
  device.setMeetSpeaker.mockReset().mockResolvedValue(undefined)
  device.listMeetDevices.mockReset().mockResolvedValue({ mic: [], camera: [], speaker: [] })
  scope = effectScope()
  scope.run(() => (media = useMeetMedia(swap)))
})
afterEach(() => scope.stop())

describe('opening', () => {
  it('both on, the picture is there, the tracks are ready for the entry', async () => {
    await media.open(START)
    expect(media.mic.on.value).toBe(true)
    expect(media.picture.value).toBe(camera)
    expect(media.tracks()).toEqual([mic, camera])
    onLevel(0.4)
    expect(media.level.value).toBe(0.4)
  })

  it('a microphone that should start off is muted before anybody can hear it', async () => {
    await media.open({ ...START, mic: false })
    expect(mic.mute).toHaveBeenCalled()
    expect(media.mic.on.value).toBe(false)
    expect(media.tracks()).toContain(mic)
  })

  it('a host app that blacks out the camera is not asked for it', async () => {
    device.openMeetDevice.mockResolvedValue(mic)
    await media.open({ ...START, askCamera: false })
    expect(device.openMeetDevices).not.toHaveBeenCalled()
    expect(media.tracks()).toEqual([mic])
    expect(media.camera.problem.value).toBeNull()
  })

  it('closed while the prompt was up: what opens late is given back', async () => {
    let answer: (value: unknown) => void = () => undefined
    device.openMeetDevices.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const opening = media.open(START)
    scope.stop()
    answer({ mic, camera })
    await opening
    expect(mic.dispose).toHaveBeenCalled()
    expect(camera.dispose).toHaveBeenCalled()
  })
})

describe('the buttons', () => {
  it('turn an open device off and on', async () => {
    await media.open(START)
    await media.toggle('camera')
    expect(camera.mute).toHaveBeenCalled()
    expect(media.picture.value).toBeNull()
    await media.toggle('camera')
    expect(media.picture.value).toBe(camera)
    // Only the two of the opening.
    expect(swap).toHaveBeenCalledTimes(2)
  })

  it('ask again for a device that was refused, and bring it into the call', async () => {
    device.openMeetDevices.mockResolvedValue({ mic: 'denied', camera })
    await media.open(START)
    expect(media.mic.problem.value).toBe('denied')
    device.openMeetDevice.mockRejectedValueOnce(new MeetDeviceError('denied'))
    await media.toggle('mic')
    expect(media.mic.problem.value).toBe('denied')
    device.openMeetDevice.mockResolvedValueOnce(mic)
    await media.toggle('mic')
    expect(media.mic.problem.value).toBeNull()
    expect(media.mic.on.value).toBe(true)
    expect(swap).toHaveBeenCalledWith(null, mic)
  })

  it('a second press while the first is being carried out does nothing', async () => {
    await media.open(START)
    await Promise.all([media.toggle('mic'), media.toggle('mic')])
    expect(mic.mute).toHaveBeenCalledTimes(1)
    expect(mic.unmute).not.toHaveBeenCalled()
  })
})

describe('what goes wrong with a device', () => {
  it('a press while the first question is open does not open a second track', async () => {
    let answer: (value: unknown) => void = () => undefined
    device.openMeetDevices.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const opening = media.open(START)
    await media.toggle('mic')
    expect(device.openMeetDevice).not.toHaveBeenCalled()
    answer({ mic, camera })
    await opening
    expect(media.mic.busy.value).toBe(false)
  })

  it('unplugged while off: turning it on takes any other one', async () => {
    await media.open({ ...START, camera: false })
    camera.unmute.mockRejectedValueOnce(new Error('gone'))
    const other = new FakeTrack('video', null, 'cam-2')
    device.openMeetDevice.mockResolvedValue(other)
    await media.toggle('camera')
    expect(camera.dispose).toHaveBeenCalled()
    expect(device.openMeetDevice).toHaveBeenCalledWith('camera', undefined)
    expect(media.picture.value).toBe(other)
  })

  it('after it was taken away a press asks for any device, not for the lost one', async () => {
    await media.open(START)
    onEnd.get(mic)?.()
    device.openMeetDevice.mockResolvedValue(new FakeTrack('audio', null, 'mic-2'))
    await media.toggle('mic')
    expect(device.openMeetDevice).toHaveBeenCalledWith('mic', undefined)
    expect(media.mic.on.value).toBe(true)
  })

  it('closed while the camera is being turned on: closed after it opened, not before', async () => {
    await media.open({ ...START, camera: false })
    let turnedOn: () => void = () => undefined
    camera.unmute.mockReturnValueOnce(
      new Promise<undefined>((resolve) => (turnedOn = () => resolve(undefined))),
    )
    const pressed = media.toggle('camera')
    media.close()
    await Promise.resolve()
    expect(camera.dispose).not.toHaveBeenCalled()
    turnedOn()
    await pressed
    await vi.waitFor(() => expect(camera.dispose).toHaveBeenCalled())
    expect(media.picture.value).toBeNull()
  })

  it('the conference refuses the exchange: the device is given back all the same', async () => {
    await media.open(START)
    swap.mockRejectedValueOnce(new Error('no'))
    device.openMeetDevice.mockResolvedValue(new FakeTrack('video', null, 'cam-2'))
    await media.choose('camera', 'cam-2')
    expect(camera.dispose).toHaveBeenCalled()
    expect(media.camera.deviceId.value).toBe('cam-2')
  })

  it('a track the conference did not take is not shown as on', async () => {
    device.openMeetDevices.mockResolvedValue({ mic: 'denied', camera })
    await media.open(START)
    device.openMeetDevice.mockResolvedValue(mic)
    swap.mockRejectedValueOnce(new Error('no'))
    await media.toggle('mic')
    expect(media.mic.on.value).toBe(false)
    expect(mic.dispose).toHaveBeenCalled()
  })
})

describe('at rest', () => {
  it('nothing opens without a press; a press opens that one device only', async () => {
    await media.open(START)
    media.close()
    await vi.waitFor(() => expect(camera.dispose).toHaveBeenCalled())
    device.openMeetDevices.mockClear()
    media.rest()
    await vi.waitFor(() => expect(device.listMeetDevices).toHaveBeenCalledTimes(2))
    expect(device.openMeetDevices).not.toHaveBeenCalled()
    expect(device.openMeetDevice).not.toHaveBeenCalled()
    expect(media.tracks()).toEqual([])

    const again = new FakeTrack('video')
    device.openMeetDevice.mockResolvedValue(again)
    await media.toggle('camera')
    expect(media.tracks()).toEqual([again])
    expect(media.mic.on.value).toBe(false)
  })

  it('left off, it is not opened by the next try either', async () => {
    await media.open(START)
    media.rest()
    media.close()
    device.openMeetDevices.mockClear()
    await media.reopen()
    expect(device.openMeetDevices).not.toHaveBeenCalled()
  })

  it('a press opens the camera the person had chosen, if it is still there', async () => {
    device.listMeetDevices.mockResolvedValue({
      mic: [],
      camera: [{ id: 'cam-1', label: '' }],
      speaker: [],
    })
    await media.open(START)
    media.rest()
    device.openMeetDevice.mockResolvedValue(new FakeTrack('video', null, 'cam-1'))
    await media.toggle('camera')
    expect(device.openMeetDevice).toHaveBeenCalledWith('camera', 'cam-1')
  })
})

it('closed and opened again: as the person had them', async () => {
  await media.open(START)
  await media.toggle('mic')
  media.close()
  await vi.waitFor(() => expect(camera.dispose).toHaveBeenCalled())
  const again = { mic: new FakeTrack('audio'), camera: new FakeTrack('video') }
  device.openMeetDevices.mockResolvedValue(again)
  await media.reopen()
  expect(media.mic.on.value).toBe(false)
  expect(media.picture.value).toBe(again.camera)
  await media.toggle('mic')
  expect(media.mic.on.value).toBe(true)
})

describe('choosing another device', () => {
  it('gives the old one back first, keeps it off if it was off', async () => {
    await media.open({ ...START, camera: false })
    const other = new FakeTrack('video', null, 'cam-2')
    device.openMeetDevice.mockImplementation(async () => {
      expect(camera.dispose).toHaveBeenCalled()
      return other
    })
    swap.mockClear()
    await media.choose('camera', 'cam-2')
    expect(device.openMeetDevice).toHaveBeenCalledWith('camera', 'cam-2')
    expect(swap.mock.calls).toEqual([
      [camera, null],
      [null, other],
    ])
    expect(other.muted).toBe(true)
    expect(media.camera.deviceId.value).toBe('cam-2')
  })

  it('that does not open: back to the one that worked, and the reason is shown', async () => {
    await media.open(START)
    const again = new FakeTrack('video', null, 'cam-1')
    device.openMeetDevice
      .mockRejectedValueOnce(new MeetDeviceError('busy'))
      .mockResolvedValueOnce(again)
    await media.choose('camera', 'cam-2')
    expect(media.picture.value).toBe(again)
    expect(media.camera.problem.value).toBe('busy')
  })
})

it('a device taken away leaves the call and says so', async () => {
  await media.open(START)
  onEnd.get(mic)?.()
  await vi.waitFor(() => expect(swap).toHaveBeenCalledWith(mic, null))
  expect(media.mic.on.value).toBe(false)
  expect(media.mic.problem.value).toBe('missing')
  expect(media.tracks()).toEqual([camera])
})

it('a speaker that cannot be used is not shown as chosen', async () => {
  await media.open(START)
  await media.chooseSpeaker('s2')
  expect(media.speakerId.value).toBe('s2')
  device.setMeetSpeaker.mockRejectedValueOnce(new Error('no'))
  await media.chooseSpeaker('s3')
  expect(media.speakerId.value).toBe('s2')
})
