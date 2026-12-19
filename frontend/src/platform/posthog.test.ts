// =============================================================================
// VELO Frontend -- platform/posthog.ts: what PostHog gets (FE-491)
// =============================================================================
//
// Pinned here: the masking of a recording (every field, every text, the
// blocks, media and frames, Zoom's root), no code from elsewhere, no network
// or console capture; every URL that leaves loses its query and fragment;
// nothing leaves while an admin is in the app; PostHog learns the account's id
// and role and nothing else, and forgets them on sign-out; the recording
// stops while a Zoom meeting holds the page. And the census of the blocks
// marked ph-no-capture in the templates: the diary, the chats, the check-in
// texts, the payment window.
//
// posthog-js itself is mocked: these are our settings and our seams. The
// recording's DOM under these settings is checked in a real browser (PR).
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CaptureResult } from 'posthog-js'
import type { AnalyticsPerson } from './analytics'
import {
  BLOCK_CLASS,
  BLOCK_SELECTOR,
  follow,
  posthogConfig,
  scrubEvent,
  sendGate,
  startPosthog,
  stripUrl,
  type MeetingWatch,
  type PosthogDriver,
} from './posthog'

const { posthogMock } = vi.hoisted(() => ({
  posthogMock: {
    init: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn(),
  },
}))
vi.mock('posthog-js/no-external', () => ({ posthog: posthogMock }))
vi.mock('posthog-js/dist/posthog-recorder', () => ({}))
// A node test (no window): the page's seams are stubs; the meeting watch is a fake below.
vi.mock('./host', () => ({
  host: { document: { documentElement: { classList: { contains: () => false } } } },
}))
vi.mock('./zoom-sdk', () => ({ MEETING_CLASS: 'velo-zoom-meeting' }))

const TARGET = { key: 'phc_test_not_a_key', host: 'https://ph.example.test' }
const open = { blocked: () => false }

/** An event as posthog-js hands it to before_send. */
function event(properties: Record<string, unknown>, extra: Partial<CaptureResult> = {}) {
  return { uuid: 'e-1', event: '$pageview', properties, ...extra } as CaptureResult
}

describe('stripUrl', () => {
  it.each([
    [
      'a Telegram launch: the person in the fragment',
      'https://app.example.test/#tgWebAppData=user%3D%7B%22first_name%22%7D&tgWebAppVersion=8.0',
      'https://app.example.test/',
    ],
    [
      'a sign-in link: its code in the query',
      'https://app.example.test/auth/return?code=secret&state=x',
      'https://app.example.test/auth/return',
    ],
    [
      'a path with ids stays',
      'https://app.example.test/user/practice/7f1c',
      'https://app.example.test/user/practice/7f1c',
    ],
    ['not a URL: the query and fragment go anyway', '/user?x=1#y', '/user'],
  ])('%s', (_name, url, cut) => {
    expect(stripUrl(url)).toBe(cut)
  })
})

describe('scrubEvent (before_send)', () => {
  it('cuts every URL of the event, in $set and $set_once too', () => {
    const scrub = scrubEvent(open)
    const out = scrub(
      event(
        {
          $current_url: 'https://app.example.test/user?token=t#tgWebAppData=x',
          $referrer: 'https://t.me/bot?start=abc',
          $pathname: '/user',
          $set_once: { $initial_current_url: 'https://app.example.test/?a=1' },
        },
        { $set: { $current_url: 'https://app.example.test/x#y' } },
      ),
    )

    expect(out?.properties).toEqual({
      $current_url: 'https://app.example.test/user',
      $referrer: 'https://t.me/bot',
      $pathname: '/user',
      $set_once: { $initial_current_url: 'https://app.example.test/' },
    })
    expect(out?.$set).toEqual({ $current_url: 'https://app.example.test/x' })
  })

  it('sends nothing while the gate is shut', () => {
    expect(scrubEvent({ blocked: () => true })(event({}))).toBeNull()
  })

  it('a dropped event stays dropped', () => {
    expect(scrubEvent(open)(null)).toBeNull()
  })
})

describe('posthogConfig', () => {
  const config = posthogConfig(TARGET, open)
  const recording = config.session_recording ?? {}

  it('sends to the instance address and never loads code from elsewhere', () => {
    expect(config.api_host).toBe(TARGET.host)
    expect(config.disable_external_dependency_loading).toBe(true)
  })

  it('masks every field and every text of a recording', () => {
    expect(recording.maskAllInputs).toBe(true)
    expect(recording.maskTextSelector).toBe('*')
  })

  it('blocks the marked blocks, Zoom, frames and media', () => {
    expect(recording.blockClass).toBe(BLOCK_CLASS)
    expect(BLOCK_CLASS).toBe('ph-no-capture')
    for (const selector of ['#zmmtg-root', 'iframe', 'img', 'video', 'canvas']) {
      expect(BLOCK_SELECTOR.split(', ')).toContain(selector)
    }
    expect(recording.blockSelector).toBe(BLOCK_SELECTOR)
    expect(recording.recordCrossOriginIframes).toBe(false)
  })

  it('captures no network, console or errors, and no text or attribute of a tap', () => {
    expect(recording.recordHeaders).toBe(false)
    expect(recording.recordBody).toBe(false)
    expect(config.capture_performance).toBe(false)
    expect(config.enable_recording_console_log).toBe(false)
    expect(config.capture_exceptions).toBe(false)
    expect(config.mask_all_text).toBe(true)
    expect(config.mask_all_element_attributes).toBe(true)
  })

  it('records heatmaps and pageviews; recording starts off until follow() knows who it is', () => {
    expect(config.capture_heatmaps).toBe(true)
    expect(config.capture_pageview).toBe('history_change')
    expect(config.disable_session_recording).toBe(true)
    expect(config.person_profiles).toBe('identified_only')
  })

  it('the page address inside a recording loses its query and fragment', () => {
    const mask = recording.maskCapturedNetworkRequestFn
    // The recorder passes the page's address as `name` alone (lazy-loaded-session-recorder).
    const href = { name: 'https://app.example.test/?code=1#tgWebAppData=x' } as Parameters<
      NonNullable<typeof mask>
    >[0]
    expect(mask?.(href)).toEqual({ name: 'https://app.example.test/' })
  })

  it('before_send is the scrub, with the gate', () => {
    const shut = posthogConfig(TARGET, { blocked: () => true })
    expect(typeof shut.before_send).toBe('function')
    expect((shut.before_send as (e: CaptureResult) => unknown)(event({}))).toBeNull()
  })
})

/** The fakes follow() drives. */
function harness(start: AnalyticsPerson | null) {
  const person = ref<AnalyticsPerson | null>(start)
  const driver = {
    identify: vi.fn<PosthogDriver['identify']>(),
    reset: vi.fn<PosthogDriver['reset']>(),
    startSessionRecording: vi.fn<PosthogDriver['startSessionRecording']>(),
    stopSessionRecording: vi.fn<PosthogDriver['stopSessionRecording']>(),
  }
  let inMeeting = false
  let changed: () => void = () => {}
  const meeting: MeetingWatch = {
    active: () => inMeeting,
    observe: (fn) => {
      changed = fn
    },
  }
  const setMeeting = (value: boolean) => {
    inMeeting = value
    changed()
  }
  follow(driver, () => person.value, meeting)
  return { person, driver, setMeeting }
}

describe('follow', () => {
  it('a signed-out visitor: anonymous, and the recording runs', () => {
    const { driver } = harness(null)

    expect(driver.identify).not.toHaveBeenCalled()
    expect(driver.startSessionRecording).toHaveBeenCalledTimes(1)
  })

  it('a client: identified by the account id, with the role and nothing else', () => {
    const { driver } = harness({ id: 'u-1', role: 'user' })

    expect(driver.identify).toHaveBeenCalledWith('u-1', { role: 'user' })
    expect(driver.identify.mock.calls[0]?.[1]).toEqual({ role: 'user' })
    expect(driver.startSessionRecording).toHaveBeenCalledTimes(1)
  })

  it('sign-out resets the identity; another account starts afresh', async () => {
    const { person, driver } = harness({ id: 'u-1', role: 'master' })

    person.value = null
    await nextTick()
    expect(driver.reset).toHaveBeenCalledTimes(1)

    person.value = { id: 'u-2', role: 'user' }
    await nextTick()
    expect(driver.identify).toHaveBeenLastCalledWith('u-2', { role: 'user' })

    person.value = { id: 'u-3', role: 'user' }
    await nextTick()
    expect(driver.reset).toHaveBeenCalledTimes(2)
    expect(driver.identify).toHaveBeenLastCalledWith('u-3', { role: 'user' })
  })

  it('an admin: not identified, not recorded, nothing sent', async () => {
    const { person, driver } = harness({ id: 'u-1', role: 'user' })

    person.value = { id: 'u-1', role: 'admin' }
    await nextTick()

    expect(driver.identify).toHaveBeenCalledTimes(1)
    expect(driver.stopSessionRecording).toHaveBeenCalledTimes(1)
    expect(sendGate(() => person.value).blocked()).toBe(true)
  })

  it('an admin from the start: the recording never starts', () => {
    const { driver } = harness({ id: 'a-1', role: 'admin' })

    expect(driver.identify).not.toHaveBeenCalled()
    expect(driver.startSessionRecording).not.toHaveBeenCalled()
  })

  it('a Zoom meeting stops the recording; leaving it starts it again', () => {
    const { driver, setMeeting } = harness({ id: 'u-1', role: 'user' })

    setMeeting(true)
    expect(driver.stopSessionRecording).toHaveBeenCalledTimes(1)
    setMeeting(true)
    expect(driver.stopSessionRecording).toHaveBeenCalledTimes(1)
    setMeeting(false)
    expect(driver.startSessionRecording).toHaveBeenCalledTimes(2)
  })
})

describe('sendGate', () => {
  it.each([
    [null, false],
    [{ id: 'u', role: 'user' }, false],
    [{ id: 'm', role: 'master' }, false],
    [{ id: 'a', role: 'admin' }, true],
  ] as const)('%j -> blocked %s', (person, blocked) => {
    expect(sendGate(() => person).blocked()).toBe(blocked)
  })
})

describe('startPosthog', () => {
  beforeEach(() => {
    for (const fn of Object.values(posthogMock)) fn.mockClear()
  })

  it('starts PostHog with the instance key and our config, then follows the person', () => {
    const observe = vi.fn()
    vi.stubGlobal(
      'MutationObserver',
      class {
        observe = observe
      },
    )
    startPosthog(TARGET, () => ({ id: 'u-1', role: 'user' }))

    expect(posthogMock.init).toHaveBeenCalledTimes(1)
    const [key, config] = posthogMock.init.mock.calls[0] ?? []
    expect(key).toBe(TARGET.key)
    expect(config).toMatchObject({
      api_host: TARGET.host,
      disable_external_dependency_loading: true,
    })
    expect(posthogMock.identify).toHaveBeenCalledWith('u-1', { role: 'user' })
    // The meeting is watched on <html>'s class.
    expect(observe).toHaveBeenCalledWith(expect.anything(), {
      attributes: true,
      attributeFilter: ['class'],
    })
    vi.unstubAllGlobals()
  })
})

describe('the blocks a recording never has (ph-no-capture in the templates)', () => {
  const SRC = resolve(__dirname, '..')

  it.each([
    ['the diary feed, its composer and search', 'views/user/DiaryFeedView.vue', 'diary-feed'],
    ['a diary entry', 'views/user/DetailView.vue', 'detail'],
    [
      'a chat (with the master, with support)',
      'components/shared/ChatThreadScreen.vue',
      'chat-thread',
    ],
    [
      'the chat list: names and last messages',
      'components/shared/ChatListRow.vue',
      'chat-row__main',
    ],
    [
      'the check-in comments the master reads',
      'views/master/AttendanceView.vue',
      'checkins__comment',
    ],
    ['the payment window', 'components/shared/VelpayWindow.vue', 'velpay-window'],
  ])('%s', (_name, file, block) => {
    const template = readFileSync(resolve(SRC, file), 'utf8')

    expect(template).toMatch(new RegExp(`class="${block} ${BLOCK_CLASS}"`))
  })

  it('the comment field of the check-in, feedback and reflection (FormShell), both kinds', () => {
    const template = readFileSync(resolve(SRC, 'components/shared/FormShell.vue'), 'utf8')

    expect(template.match(new RegExp(`class="${BLOCK_CLASS}"`, 'g'))).toHaveLength(2)
  })
})
