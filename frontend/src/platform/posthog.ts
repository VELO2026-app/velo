// =============================================================================
// VELO Frontend -- PostHog: session recordings and heatmaps (FE-491)
// =============================================================================
//
// A lazy chunk: platform/analytics.ts imports it only on an instance that has
// PostHog (the option `posthog`, its key and address in the passport). This is
// the only module that imports posthog-js.
//
// NO SCRIPT FROM ELSEWHERE. The build of posthog-js used here never loads
// code at run time (`no-external`, disable_external_dependency_loading), and
// the recorder is bundled into this chunk. The page talks to PostHog's address
// only: events, recordings, and the project's configuration as JSON (the CSP's
// connect-src carries the address, nginx/46-connect-src.sh).
//
// WHAT A RECORDING SHOWS -- the layout of the screens, the taps and the
// scrolling, the paths. It does not show:
//   - any text: every text node is masked (MASK_TEXT_SELECTOR), every field's
//     value too (maskAllInputs);
//   - images, video, canvases and frames (BLOCK_SELECTOR) -- the person's own
//     photo, a meeting, the payment page -- they are recorded as empty boxes;
//   - the blocks marked with BLOCK_CLASS: the diary, the chats, the check-in,
//     the payment window; nothing of them is recorded at all;
//   - the attributes of an element that may hold a name (`title`,
//     `aria-label`, `href`, `data-*` ...): a recording keeps only those that
//     draw the layout (maskAttribute), autocapture keeps none;
//   - a meeting, on Zoom or on meet: nothing at all leaves while it holds the
//     page (MEETING_CLASS on <html>, platform/zoom-sdk.ts; MEET_CALL_CLASS,
//     platform/dom.ts): no recording, no taps, no heatmap points;
//   - the address's query and fragment (a Telegram launch carries the
//     person's data in the fragment, a screen may carry a name in the query,
//     a sign-in link its code): every URL that leaves -- a value or the key
//     of the heatmap's points -- is cut to origin + path (stripUrl);
//   - the token of an invite link in the path (SECRET_PATH): replaced by
//     `:token`;
//   - the network, the console and the page's errors: not captured;
//   - no feature flags (advanced_disable_feature_flags): the flags request
//     carries the address the app started on, query and all, past
//     before_send. The remote config, a GET without a body, still loads.
//
// WHO -- PostHog knows the account's internal id and its role (`user`, the
// client; `master`, the specialist). No name, email, phone or Telegram id is
// ever passed. A signed-out visitor stays anonymous. Sign-out resets the
// device's PostHog identity, so the next account starts afresh.
//
// NOT RECORDED AT ALL -- the admin role: nothing is sent while the account in
// the app is an admin (the console shows other people's data).
// =============================================================================

import { watch } from 'vue'
import { posthog } from 'posthog-js/no-external'
import 'posthog-js/dist/posthog-recorder'
import type { CaptureResult, PostHogConfig } from 'posthog-js'
import type { AnalyticsPersonSource } from './analytics'
import type { PosthogTarget } from './instance'
import { host } from './host'
import { MEET_CALL_CLASS } from './dom'
import { MEETING_CLASS } from './zoom-sdk'

/** Marks a block whose content a recording never has (posthog-js's own class). */
export const BLOCK_CLASS = 'ph-no-capture'

/** Recorded as empty boxes: Zoom's root, frames (the payment page), media, canvases. */
export const BLOCK_SELECTOR = '#zmmtg-root, iframe, img, picture, video, canvas'

/** Every text node of a recording is masked. */
export const MASK_TEXT_SELECTOR = '*'

/**
 * The attributes a recording keeps as they are: they draw the layout, not the
 * person. rrweb's own (`rr_*`: the size of a blocked box) and an inlined
 * stylesheet (`_cssText`) stay too.
 */
const LAYOUT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'class',
  'style',
  '_csstext',
  'id',
  'type',
  'role',
  'rel',
  'media',
  'sizes',
  'width',
  'height',
  'dir',
  'lang',
  'tabindex',
  'disabled',
  'hidden',
  'colspan',
  'rowspan',
  'for',
  'open',
  'viewbox',
  'preserveaspectratio',
  'xmlns',
])

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * The attribute masking of a recording (session_recording.maskAttributeFn):
 * an allowlist. A `title`, an `aria-label`, an `alt`, a link's `href` (a
 * name in its query), a `placeholder`, a `value`, any `data-*`, and any
 * attribute not known to draw the layout become asterisks. The layout stays:
 * class, style and the inlined CSS, ids, a stylesheet's `href`, an icon's
 * geometry (SVG attributes, but its links and labels).
 *
 * @param name - the attribute's name
 * @param value - its value
 * @param element - the element that has it (posthog-js's type leaves it optional)
 * @returns the value as recorded
 */
export function maskAttribute(name: string, value: string, element?: Element): string {
  const key = name.toLowerCase()
  if (key.startsWith('rr_') || LAYOUT_ATTRIBUTES.has(key)) return value
  if (key === 'href' && element?.tagName.toUpperCase() === 'LINK') return value
  const textual =
    key === 'href' || key === 'xlink:href' || key.startsWith('aria-') || key.startsWith('data-')
  if (element?.namespaceURI === SVG_NS && !textual) return value
  return '*'.repeat(value.length)
}

/** The roles PostHog may see; an admin is not recorded at all. */
const RECORDED_ROLES: ReadonlySet<string> = new Set(['user', 'master'])

/**
 * The app's paths whose segment after the prefix is a secret: an invite's
 * token, a one-time value (router/routes). posthog.test.ts holds this list
 * to the router: a new route with `:token` or `:value` fails it.
 */
export const SECRET_PATH =
  /^(\/(?:groups\/join|master\/invite|one-on-one|open|schools\/join|students\/join))\/[^/?#]+/

/**
 * A path with the secret segment of an invite link replaced.
 *
 * @param path - a path of the app (`/students/join/abc`)
 * @returns the path with `:token` instead of the secret (`/students/join/:token`)
 */
export function maskPath(path: string): string {
  return path.replace(SECRET_PATH, '$1/:token')
}

/**
 * The URL cut to origin + path: no query, no fragment, no invite token.
 *
 * @param url - an absolute URL, or anything else
 * @returns the URL without `?...` and `#...`; a non-URL string loses them too
 */
export function stripUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${maskPath(parsed.pathname)}`
  } catch {
    return maskPath(url.split(/[?#]/, 1)[0] ?? '')
  }
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i

/** A value that is an address: an absolute URL, or a path (`$pathname`). */
function scrubAddress(value: string): string {
  if (ABSOLUTE_URL.test(value)) return stripUrl(value)
  return value.startsWith('/') ? maskPath(value.split(/[?#]/, 1)[0] ?? '') : value
}

/**
 * An object keyed by URLs ($heatmap_data: the points of each page), keyed by
 * the cut URLs; the points of keys that cut to the same URL are merged.
 */
function scrubUrlKeys(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, points] of Object.entries(value)) {
    const url = scrubAddress(key)
    const held = out[url]
    out[url] =
      Array.isArray(held) && Array.isArray(points)
        ? [...(held as unknown[]), ...(points as unknown[])]
        : points
  }
  return out
}

/**
 * Every address in `props`, cut: the string values (and those of $set /
 * $set_once in it), and the keys of an object keyed by URLs ($heatmap_data).
 */
function stripUrls(props: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'string') props[name] = scrubAddress(value)
    else if ((name === '$set' || name === '$set_once') && value && typeof value === 'object') {
      stripUrls(value as Record<string, unknown>)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      if (Object.keys(record).some((key) => ABSOLUTE_URL.test(key) || key.startsWith('/'))) {
        props[name] = scrubUrlKeys(record)
      }
    }
  }
}

/** What the gate of sending reads at the moment an event leaves. */
export interface SendGate {
  /** True while nothing may leave (an admin is in the app, or a Zoom meeting is open). */
  blocked(): boolean
}

/**
 * The last word before an event leaves: nothing while the gate is shut, and
 * no URL with its query or fragment.
 *
 * @param gate - whether sending is shut now
 * @returns the before_send of the config
 */
export function scrubEvent(gate: SendGate): (event: CaptureResult | null) => CaptureResult | null {
  return (event) => {
    if (event === null || gate.blocked()) return null
    stripUrls(event.properties)
    if (event.$set) stripUrls(event.$set)
    if (event.$set_once) stripUrls(event.$set_once)
    return event
  }
}

/**
 * The PostHog config of the app: what is captured and how it is masked.
 * Recording starts switched off; follow() switches it on once it knows who
 * is in the app.
 *
 * @param target - the instance's key and address
 * @param gate - whether sending is shut now
 */
export function posthogConfig(target: PosthogTarget, gate: SendGate): Partial<PostHogConfig> {
  return {
    api_host: target.host,
    // No code from PostHog's servers, ever: the recorder is in this chunk.
    disable_external_dependency_loading: true,
    // No /flags request: it sends the address the app started on
    // ($initial_current_url, query and invite token included) as a person
    // property, past before_send. Flags and A/B tests are out of scope. The
    // remote config (/array/<key>/config, a GET without a body) still loads:
    // it is what switches recording on.
    advanced_disable_feature_flags: true,
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    capture_pageview: 'history_change',
    capture_pageleave: true,
    // Taps for the heatmaps, without the text or the attributes of what was tapped.
    autocapture: true,
    mask_all_text: true,
    mask_all_element_attributes: true,
    capture_heatmaps: true,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_performance: false,
    enable_recording_console_log: false,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_capture_url_hashes: true,
    mask_personal_data_properties: true,
    disable_session_recording: true,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: MASK_TEXT_SELECTOR,
      // A name can sit in a `title`, an `aria-label`, a link's query: every
      // attribute but the layout's is masked. Not maskAllElementAttributes:
      // it masks `class` and `style` too, and a recording loses its layout.
      maskAllElementAttributes: false,
      maskAttributeFn: maskAttribute,
      blockClass: BLOCK_CLASS,
      blockSelector: BLOCK_SELECTOR,
      recordHeaders: false,
      recordBody: false,
      recordCrossOriginIframes: false,
      // The page's address in a recording goes through here too.
      maskCapturedNetworkRequestFn: (request) => ({ ...request, name: stripUrl(request.name) }),
    },
    before_send: scrubEvent(gate),
  }
}

/** The part of PostHog that follow() drives (a seam for the tests). */
export interface PosthogDriver {
  identify(id: string, props: { role: string }): void
  reset(): void
  startSessionRecording(): void
  stopSessionRecording(): void
  /**
   * Drop the heatmap points not sent yet, and a pending mousemove point (the
   * taps of a meeting that just ended; the unsent points before it go too).
   */
  dropHeatmapPoints(): void
}

/** Where follow() learns that a meeting holds the page. */
export interface MeetingWatch {
  /** True while the meeting holds the page. */
  active(): boolean
  /** Call `changed` whenever that may have changed. */
  observe(changed: () => void): void
}

/** The meeting as its screen marks it on <html>: MEETING_CLASS (Zoom), MEET_CALL_CLASS (meet). */
function hostMeetingWatch(): MeetingWatch {
  const root = host.document.documentElement
  return {
    active: () =>
      root.classList.contains(MEETING_CLASS) || root.classList.contains(MEET_CALL_CLASS),
    observe: (changed) => {
      new MutationObserver(changed).observe(root, { attributes: true, attributeFilter: ['class'] })
    },
  }
}

/**
 * The gate of sending: shut while the account in the app has a role that is
 * not recorded (any but `user` and `master`), and while a meeting holds
 * the page (its taps and heatmap points never leave). Read live, at the
 * moment each event leaves. A signed-out visitor passes, anonymous.
 *
 * @param person - the signed-in person, read reactively
 * @param meeting - whether a meeting holds the page
 */
export function sendGate(person: AnalyticsPersonSource, meeting: MeetingWatch): SendGate {
  return {
    blocked: () => {
      if (meeting.active()) return true
      const current = person()
      return current !== null && !RECORDED_ROLES.has(current.role)
    },
  }
}

/**
 * Keep PostHog in step with the app: who is signed in, and whether the
 * recording may run (not for a role that is not recorded, not in a meeting).
 *
 * @param driver - PostHog
 * @param person - the signed-in person, read reactively
 * @param meeting - whether a meeting holds the page
 */
export function follow(
  driver: PosthogDriver,
  person: AnalyticsPersonSource,
  meeting: MeetingWatch,
): void {
  const gate = sendGate(person, meeting)
  let identified: string | null = null
  let recording = false
  let inMeeting = meeting.active()

  const sync = (): void => {
    const nowInMeeting = meeting.active()
    // Points of the meeting's taps wait in the heatmap's buffer: drop them
    // before the gate opens again.
    if (inMeeting && !nowInMeeting) driver.dropHeatmapPoints()
    inMeeting = nowInMeeting
    const wanted = !gate.blocked()
    if (wanted === recording) return
    recording = wanted
    if (wanted) driver.startSessionRecording()
    else driver.stopSessionRecording()
  }

  watch(
    () => {
      const current = person()
      return current ? `${current.id}\n${current.role}` : ''
    },
    () => {
      const current = person()
      if (current === null) {
        // Signed out: the next account on this device starts afresh.
        if (identified !== null) driver.reset()
        identified = null
      } else if (RECORDED_ROLES.has(current.role)) {
        if (identified !== null && identified !== current.id) driver.reset()
        driver.identify(current.id, { role: current.role })
        identified = current.id
      }
      sync()
    },
    { immediate: true },
  )
  meeting.observe(sync)
}

/**
 * Start PostHog for this page (once; platform/analytics.ts calls it).
 *
 * @param target - the instance's key and address
 * @param person - the signed-in person, read reactively
 */
export function startPosthog(target: PosthogTarget, person: AnalyticsPersonSource): void {
  const meeting = hostMeetingWatch()
  posthog.init(target.key, posthogConfig(target, sendGate(person, meeting)))
  follow(
    {
      identify: (id, props) => posthog.identify(id, props),
      reset: () => posthog.reset(),
      startSessionRecording: () => posthog.startSessionRecording(),
      stopSessionRecording: () => posthog.stopSessionRecording(),
      dropHeatmapPoints: () => posthog.heatmaps?.discardPending(),
    },
    person,
    meeting,
  )
}
