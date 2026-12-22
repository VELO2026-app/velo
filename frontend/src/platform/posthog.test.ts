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
// texts, the payment window. Also: the keys of the heatmap's points are cut
// like any URL (a screen may carry a name in its query), an invite's token in
// the path becomes `:token`, a recording masks every attribute but the
// layout's (maskAttribute), no /flags request leaves (it would carry the
// start address past before_send), and nothing leaves during a Zoom meeting
// -- not even the taps.
//
// posthog-js itself is mocked: these are our settings and our seams. The
// recording's DOM under these settings is checked in a real browser (PR).
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { CaptureResult } from 'posthog-js'
import type { AnalyticsPerson } from './analytics'
import {
  BLOCK_CLASS,
  BLOCK_SELECTOR,
  follow,
  maskAttribute,
  maskPath,
  posthogConfig,
  scrubEvent,
  sendGate,
  startPosthog,
  stripUrl,
  type MeetingWatch,
  type PosthogDriver,
} from './posthog'

const { posthogMock, pageClasses } = vi.hoisted(() => ({
  pageClasses: new Set<string>(),
  posthogMock: {
    init: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn(),
    heatmaps: { discardPending: vi.fn() },
  },
}))
vi.mock('posthog-js/no-external', () => ({ posthog: posthogMock }))
vi.mock('posthog-js/dist/posthog-recorder', () => ({}))
// A node test (no window): the page's seams are stubs; the meeting watch is a fake below.
vi.mock('./host', () => ({
  host: {
    document: {
      documentElement: { classList: { contains: (name: string) => pageClasses.has(name) } },
    },
  },
}))
vi.mock('./zoom-sdk', () => ({ MEETING_CLASS: 'velo-zoom-meeting' }))

const TARGET = { key: 'phc_test_not_a_key', host: 'https://ph.example.test' }
const open = { blocked: () => false }
const noMeeting: MeetingWatch = { active: () => false, observe: () => {} }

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
    [
      'an invite link: its token in the path',
      'https://app.example.test/students/join/inv-secret-42?from=tg',
      'https://app.example.test/students/join/:token',
    ],
  ])('%s', (_name, url, cut) => {
    expect(stripUrl(url)).toBe(cut)
  })
})

describe('maskAttribute (the attributes of a recording)', () => {
  const HTML = 'http://www.w3.org/1999/xhtml'
  const SVG = 'http://www.w3.org/2000/svg'
  const el = (tagName: string, namespaceURI = HTML) => ({ tagName, namespaceURI }) as Element

  it.each([
    ['title', 'Ada Lovelace', 'BUTTON'],
    ['aria-label', 'Open Ada Lovelace', 'A'],
    ['alt', 'Ada Lovelace', 'IMG'],
    ['href', '/master/students/42?name=Ada', 'A'],
    ['placeholder', 'Ada', 'INPUT'],
    ['value', 'Ada', 'INPUT'],
    ['data-name', 'Ada', 'DIV'],
    ['label', 'Ada', 'DIV'],
    ['src', '/media/avatar-42.png', 'IMG'],
  ])('%s is masked', (name, value, tag) => {
    expect(maskAttribute(name, value, el(tag))).toBe('*'.repeat(value.length))
  })

  it.each([
    ['class', 'btn btn--primary', 'BUTTON'],
    ['style', 'position:absolute;left:100px', 'DIV'],
    ['_cssText', '.btn { color: red }', 'LINK'],
    ['id', 'go', 'BUTTON'],
    ['type', 'button', 'BUTTON'],
    ['role', 'dialog', 'DIV'],
    ['href', '/assets/index.css', 'LINK'],
    ['rr_width', '97px', 'IMG'],
  ])('%s stays: it draws the layout', (name, value, tag) => {
    expect(maskAttribute(name, value, el(tag))).toBe(value)
  })

  it('an icon keeps its geometry, not its label or link', () => {
    expect(maskAttribute('d', 'M12 2L2 22h20z', el('path', SVG))).toBe('M12 2L2 22h20z')
    expect(maskAttribute('viewBox', '0 0 24 24', el('svg', SVG))).toBe('0 0 24 24')
    expect(maskAttribute('aria-label', 'Ada', el('svg', SVG))).toBe('***')
    expect(maskAttribute('href', '#ada', el('a', SVG))).toBe('****')
  })

  it('without the element: masked, but the layout', () => {
    expect(maskAttribute('title', 'Ada')).toBe('***')
    expect(maskAttribute('class', 'btn')).toBe('btn')
  })
})

describe('maskPath', () => {
  it.each([
    ['/groups/join/abc', '/groups/join/:token'],
    ['/master/invite/abc', '/master/invite/:token'],
    ['/one-on-one/abc', '/one-on-one/:token'],
    ['/open/abc', '/open/:token'],
    ['/schools/join/abc', '/schools/join/:token'],
    ['/students/join/abc', '/students/join/:token'],
    ['/master/students/42', '/master/students/42'],
    ['/user/groups/join', '/user/groups/join'],
  ])('%s -> %s', (path, masked) => {
    expect(maskPath(path)).toBe(masked)
  })

  it('covers every route of the app with a token or a one-time value in its path', () => {
    const dir = resolve(__dirname, '../router/routes')
    const secret = readdirSync(dir)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) => [...readFileSync(resolve(dir, file), 'utf8').matchAll(/path: '([^']*)'/g)])
      .map((match) => match[1] ?? '')
      .filter((path) => /:(token|value|code)\b/.test(path))

    expect(secret.length).toBeGreaterThan(0)
    for (const path of secret) {
      expect(maskPath(path.replace(/:(token|value|code)\b/, 's3cr3t')), path).not.toContain(
        's3cr3t',
      )
    }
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

  it('a $$heatmap: the keys of its points are cut, points of one page merged', () => {
    // As posthog-js sends it: the points keyed by location.href, which loses
    // only its fragment (heatmaps.ts _heatmapUrlFor).
    const click = { x: 10, y: 20, target_fixed: false, type: 'click' }
    const out = scrubEvent(open)(
      event(
        {
          $heatmap_data: {
            'https://app.example.test/master/students/42?name=Ada%20Lovelace': [click],
            'https://app.example.test/master/students/42?name=Mira': [click, click],
            'https://app.example.test/students/join/inv-secret-42': [click],
          },
          $current_url: 'https://app.example.test/master/students/42?name=Mira',
        },
        { event: '$$heatmap' },
      ),
    )

    expect(out?.properties.$heatmap_data).toEqual({
      'https://app.example.test/master/students/42': [click, click, click],
      'https://app.example.test/students/join/:token': [click],
    })
    expect(JSON.stringify(out)).not.toMatch(/Ada|Mira|name=|inv-secret/)
  })

  it('an invite token in a path property becomes :token', () => {
    const out = scrubEvent(open)(
      event({
        $pathname: '/one-on-one/inv-secret-42',
        $prev_pageview_pathname: '/students/join/inv-secret-43?x=1',
        $set_once: { $initial_pathname: '/open/one-time-44' },
      }),
    )

    expect(out?.properties).toEqual({
      $pathname: '/one-on-one/:token',
      $prev_pageview_pathname: '/students/join/:token',
      $set_once: { $initial_pathname: '/open/:token' },
    })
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

  it('sends no /flags request: it carries the start address past before_send', () => {
    // /flags puts $initial_current_url ($initial_pathname) of init time, query
    // and invite token included, into person_properties. The remote config
    // (a GET without a body) stays on: it switches recording on.
    expect(config.advanced_disable_feature_flags).toBe(true)
    expect(config.advanced_disable_flags).toBeUndefined()
  })

  it('masks every field, every text, and every attribute but the layout of a recording', () => {
    expect(recording.maskAllInputs).toBe(true)
    expect(recording.maskTextSelector).toBe('*')
    // Not the blanket flag: it masks class, style and the CSS too.
    const options = recording as {
      maskAllElementAttributes?: boolean
      maskAttributeFn?: unknown
    }
    expect(options.maskAllElementAttributes).toBe(false)
    expect(options.maskAttributeFn).toBe(maskAttribute)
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

  it('the page address inside a recording loses its query, fragment and invite token', () => {
    const mask = recording.maskCapturedNetworkRequestFn
    type Request = Parameters<NonNullable<typeof mask>>[0]
    // The recorder passes the page's address as `name` alone (lazy-loaded-session-recorder).
    const href = { name: 'https://app.example.test/?code=1#tgWebAppData=x' } as Request
    expect(mask?.(href)).toEqual({ name: 'https://app.example.test/' })
    const invite = { name: 'https://app.example.test/groups/join/inv-secret-42' } as Request
    expect(mask?.(invite)).toEqual({ name: 'https://app.example.test/groups/join/:token' })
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
    dropHeatmapPoints: vi.fn<PosthogDriver['dropHeatmapPoints']>(),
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
  return { person, driver, meeting, setMeeting }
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
    expect(sendGate(() => person.value, noMeeting).blocked()).toBe(true)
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

  it('in a meeting no event leaves; its heatmap points are dropped when it ends', () => {
    const { person, driver, meeting, setMeeting } = harness({ id: 'u-1', role: 'user' })
    const scrub = scrubEvent(sendGate(() => person.value, meeting))

    setMeeting(true)
    expect(scrub(event({}, { event: '$autocapture' }))).toBeNull()
    expect(scrub(event({}, { event: '$$heatmap' }))).toBeNull()
    expect(driver.dropHeatmapPoints).not.toHaveBeenCalled()

    setMeeting(false)
    expect(driver.dropHeatmapPoints).toHaveBeenCalledTimes(1)
    expect(scrub(event({}, { event: '$autocapture' }))).not.toBeNull()
  })
})

describe('sendGate', () => {
  it.each([
    [null, false],
    [{ id: 'u', role: 'user' }, false],
    [{ id: 'm', role: 'master' }, false],
    [{ id: 'a', role: 'admin' }, true],
  ] as const)('%j -> blocked %s', (person, blocked) => {
    expect(sendGate(() => person, noMeeting).blocked()).toBe(blocked)
  })

  it('any role but user and master is not recorded', () => {
    expect(sendGate(() => ({ id: 's', role: 'support' }) as never, noMeeting).blocked()).toBe(true)
  })

  it('shut during a meeting, whoever is in the app', () => {
    const inMeeting: MeetingWatch = { active: () => true, observe: () => {} }
    expect(sendGate(() => null, inMeeting).blocked()).toBe(true)
    expect(sendGate(() => ({ id: 'u', role: 'user' }), inMeeting).blocked()).toBe(true)
  })
})

describe('startPosthog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
    expect(posthogMock.startSessionRecording).toHaveBeenCalledTimes(1)
    // The meeting is watched on <html>'s class.
    expect(observe).toHaveBeenCalledWith(expect.anything(), {
      attributes: true,
      attributeFilter: ['class'],
    })
    vi.unstubAllGlobals()
  })

  it.each(['velo-zoom-meeting', 'velo-meet-call'])(
    '%s on <html> shuts before_send; its end discards the pending heatmap points',
    (mark) => {
      let changed: () => void = () => {}
      vi.stubGlobal(
        'MutationObserver',
        class {
          constructor(callback: () => void) {
            changed = callback
          }
          observe = vi.fn()
        },
      )
      startPosthog(TARGET, () => ({ id: 'u-1', role: 'user' }))
      const config = posthogMock.init.mock.calls[0]?.[1] as {
        before_send: (e: CaptureResult) => unknown
      }
      const tap = event({}, { event: '$autocapture' })

      pageClasses.add(mark)
      changed()
      expect(config.before_send(tap)).toBeNull()
      expect(config.before_send(event({}, { event: '$$heatmap' }))).toBeNull()
      expect(posthogMock.stopSessionRecording).toHaveBeenCalledTimes(1)
      expect(posthogMock.heatmaps.discardPending).not.toHaveBeenCalled()

      pageClasses.delete(mark)
      changed()
      expect(posthogMock.heatmaps.discardPending).toHaveBeenCalledTimes(1)
      expect(config.before_send(tap)).not.toBeNull()
      vi.unstubAllGlobals()
    },
  )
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
