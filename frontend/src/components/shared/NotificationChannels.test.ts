// =============================================================================
// VELO Frontend -- NotificationChannels (FE-286): the switches of the outside channels
// =============================================================================
//
// The block over a stand-in for the write (`updateNotificationPrefs`). What is
// pinned here is what the person sees and can press: which switches exist (only
// the channels the read named), the write each press makes (the one channel,
// nothing else), the save (one at a time, locked, released in `finally`), the
// refusals (a plain failure takes the switch back; 422 channel_unavailable takes
// the switch away), and the line that says only the bell is left. The screens'
// own reads (loading, failed) are NotificationsView's and MasterNotificationsView's.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import NotificationChannels from './NotificationChannels.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import * as notificationsApi from '@/api/notifications'
import type { NotificationChannelSwitches } from '@/api/notifications'

vi.mock('@/api/notifications')

const PUT_ANSWER = { categories: {}, schedule: null, timezone: null }

let wrapper: VueWrapper | null = null

beforeEach(() => {
  vi.mocked(notificationsApi.updateNotificationPrefs).mockReset().mockResolvedValue(PUT_ANSWER)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

function mountBlock(channels?: NotificationChannelSwitches): VueWrapper {
  wrapper = mount(NotificationChannels, { props: { channels }, attachTo: document.body })
  return wrapper
}

const switches = (w: VueWrapper) => w.findAll('[role="switch"]')
const switchOf = (w: VueWrapper, name: 'email' | 'telegram') =>
  w.get(`[data-testid="channel-${name}"]`)
const isOn = (w: VueWrapper, name: 'email' | 'telegram') =>
  switchOf(w, name).attributes('aria-checked') === 'true'
const allOffLine = (w: VueWrapper) => w.find('[data-testid="channels-all-off"]')
const alertLine = (w: VueWrapper) => w.find('[role="alert"]')

/** A write that stays open until the test lets it go. */
function held<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('NotificationChannels -- which switches there are', () => {
  it('draws nothing, not even the title, when the person has no outside channel', () => {
    const w = mountBlock({})
    expect(w.find('[data-testid="notification-channels"]').exists()).toBe(false)
    expect(w.text()).toBe('')
  })

  it('draws nothing before a read has answered, and the channels a later read brings', async () => {
    const w = mountBlock()
    expect(w.find('[data-testid="notification-channels"]').exists()).toBe(false)

    await w.setProps({ channels: { telegram: true } })

    expect(switches(w)).toHaveLength(1)
    expect(isOn(w, 'telegram')).toBe(true)
  })

  it('draws a switch for each channel the read named, email first, with its state', () => {
    const w = mountBlock({ telegram: true, email: false })
    expect(w.get('h2').text()).toBe('Куда присылать')
    expect(switches(w).map((s) => s.attributes('aria-label'))).toEqual(['Почта', 'Telegram'])
    expect(isOn(w, 'email')).toBe(false)
    expect(isOn(w, 'telegram')).toBe(true)
  })

  it('draws no switch for a channel the read did not name', () => {
    const w = mountBlock({ telegram: true })
    expect(switches(w)).toHaveLength(1)
    expect(w.find('[data-testid="channel-email"]').exists()).toBe(false)
    expect(w.text()).not.toContain('Почта')
  })

  it('shows what a new read says in place of the old one', async () => {
    const w = mountBlock({ email: true, telegram: true })
    await w.setProps({ channels: { telegram: false } })

    expect(switches(w)).toHaveLength(1)
    expect(isOn(w, 'telegram')).toBe(false)
  })
})

describe('NotificationChannels -- the write', () => {
  it('writes the one channel pressed and nothing else', async () => {
    const w = mountBlock({ email: true, telegram: true })

    await switchOf(w, 'email').trigger('click')
    await flushPromises()

    expect(notificationsApi.updateNotificationPrefs).toHaveBeenCalledTimes(1)
    expect(notificationsApi.updateNotificationPrefs).toHaveBeenCalledWith({
      channels: { email: false },
    })
    expect(isOn(w, 'email')).toBe(false)
    expect(isOn(w, 'telegram')).toBe(true)
  })

  it('switches a channel back on with the same one-channel write', async () => {
    const w = mountBlock({ email: false, telegram: true })

    await switchOf(w, 'email').trigger('click')
    await flushPromises()

    expect(notificationsApi.updateNotificationPrefs).toHaveBeenCalledWith({
      channels: { email: true },
    })
    expect(isOn(w, 'email')).toBe(true)
  })

  it('locks every switch while it saves, and releases them when it ends', async () => {
    const w = mountBlock({ email: true, telegram: true })
    const answer = held<typeof PUT_ANSWER>()
    vi.mocked(notificationsApi.updateNotificationPrefs).mockReturnValue(answer.promise)

    await switchOf(w, 'telegram').trigger('click')

    expect(switches(w).every((s) => s.attributes('disabled') !== undefined)).toBe(true)
    // The switch shows the press at once; the save has not answered yet.
    expect(isOn(w, 'telegram')).toBe(false)

    answer.resolve(PUT_ANSWER)
    await flushPromises()

    expect(switches(w).every((s) => s.attributes('disabled') === undefined)).toBe(true)
  })

  it('drops a second press that comes before the redraw: one write', async () => {
    const w = mountBlock({ email: true, telegram: true })
    const answer = held<typeof PUT_ANSWER>()
    vi.mocked(notificationsApi.updateNotificationPrefs).mockReturnValue(answer.promise)

    // Synchronous clicks: no render between them, so no switch is disabled yet.
    const email = switchOf(w, 'email').element as HTMLButtonElement
    const telegram = switchOf(w, 'telegram').element as HTMLButtonElement
    email.click()
    email.click()
    telegram.click()
    answer.resolve(PUT_ANSWER)
    await flushPromises()

    expect(notificationsApi.updateNotificationPrefs).toHaveBeenCalledTimes(1)
    expect(isOn(w, 'telegram')).toBe(true)
  })
})

describe('NotificationChannels -- when every outside channel is off', () => {
  it('says only the bell is left once the last channel goes off, and takes it back when one returns', async () => {
    const w = mountBlock({ email: true, telegram: false })
    expect(allOffLine(w).exists()).toBe(false)

    await switchOf(w, 'email').trigger('click')
    await flushPromises()

    expect(allOffLine(w).text()).toBe(
      'Все каналы выключены. Уведомления остаются только в колокольчике в приложении.',
    )

    await switchOf(w, 'telegram').trigger('click')
    await flushPromises()

    expect(allOffLine(w).exists()).toBe(false)
  })

  it('counts only the channels the person has: one channel, switched off, is all of them', () => {
    const w = mountBlock({ telegram: false })
    expect(allOffLine(w).exists()).toBe(true)
  })

  it('is not said while one channel is still on', () => {
    const w = mountBlock({ email: false, telegram: true })
    expect(allOffLine(w).exists()).toBe(false)
  })
})

describe('NotificationChannels -- a refusal', () => {
  it('a failed save takes the switch back, says so, and releases the switches', async () => {
    const w = mountBlock({ email: true, telegram: true })
    vi.mocked(notificationsApi.updateNotificationPrefs).mockRejectedValue(new ApiNetworkError())

    await switchOf(w, 'email').trigger('click')
    await flushPromises()

    expect(isOn(w, 'email')).toBe(true)
    expect(alertLine(w).text()).toBe('Не удалось сохранить настройку')
    expect(switches(w).every((s) => s.attributes('disabled') === undefined)).toBe(true)
    expect(allOffLine(w).exists()).toBe(false)
  })

  it('a channel with no address of the person (422 channel_unavailable) leaves the block, with the reason', async () => {
    const w = mountBlock({ email: true, telegram: true })
    vi.mocked(notificationsApi.updateNotificationPrefs).mockRejectedValue(
      new ApiResponseError(422, 'no address', 'channel_unavailable'),
    )

    await switchOf(w, 'telegram').trigger('click')
    await flushPromises()

    expect(w.find('[data-testid="channel-telegram"]').exists()).toBe(false)
    expect(isOn(w, 'email')).toBe(true)
    expect(alertLine(w).text()).toBe(
      'На этом канале у вас нет адреса, поэтому его нельзя переключить',
    )
    expect(switches(w).every((s) => s.attributes('disabled') === undefined)).toBe(true)
  })

  it('the last channel gone with the 422 leaves only the reason on screen: no switch, no title, the phrase', async () => {
    const w = mountBlock({ email: true })
    vi.mocked(notificationsApi.updateNotificationPrefs).mockRejectedValue(
      new ApiResponseError(422, 'no address', 'channel_unavailable'),
    )

    await switchOf(w, 'email').trigger('click')
    await flushPromises()

    // The person pressed a switch: what happened to it must be said, not only shown.
    expect(alertLine(w).text()).toBe(
      'На этом канале у вас нет адреса, поэтому его нельзя переключить',
    )
    expect(switches(w)).toHaveLength(0)
    expect(w.find('h2').exists()).toBe(false)
    expect(allOffLine(w).exists()).toBe(false)
  })

  it('clears the previous refusal when the next save starts', async () => {
    const w = mountBlock({ email: true, telegram: true })
    vi.mocked(notificationsApi.updateNotificationPrefs).mockRejectedValueOnce(new ApiNetworkError())
    await switchOf(w, 'email').trigger('click')
    await flushPromises()
    expect(alertLine(w).exists()).toBe(true)

    await switchOf(w, 'telegram').trigger('click')
    await flushPromises()

    expect(alertLine(w).exists()).toBe(false)
    expect(isOn(w, 'telegram')).toBe(false)
  })
})
