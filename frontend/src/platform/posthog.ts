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
// connect-src carries the address, nginx/46-posthog.sh).
//
// WHAT A RECORDING SHOWS -- the layout of the screens, the taps and the
// scrolling, the paths. It does not show:
//   - any text: every text node is masked (MASK_TEXT_SELECTOR), every field's
//     value too (maskAllInputs);
//   - images, video, canvases and frames (BLOCK_SELECTOR) -- the person's own
//     photo, a meeting, the payment page -- they are recorded as empty boxes;
//   - the blocks marked with BLOCK_CLASS: the diary, the chats, the check-in,
//     the payment window; nothing of them is recorded at all;
//   - Zoom: the recording stops while the meeting holds the page
//     (MEETING_CLASS on <html>, platform/zoom-sdk.ts) and its root is blocked
//     in any case;
//   - the address's query and fragment (a Telegram launch carries the
//     person's data in the fragment, a sign-in link its code in the query):
//     every URL that leaves is cut to origin + path (stripUrl);
//   - the network, the console and the page's errors: not captured.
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
import { MEETING_CLASS } from './zoom-sdk'

/** Marks a block whose content a recording never has (posthog-js's own class). */
export const BLOCK_CLASS = 'ph-no-capture'

/** Recorded as empty boxes: Zoom's root, frames (the payment page), media, canvases. */
export const BLOCK_SELECTOR = '#zmmtg-root, iframe, img, picture, video, canvas'

/** Every text node of a recording is masked. */
export const MASK_TEXT_SELECTOR = '*'

/** The roles PostHog may see; an admin is not recorded at all. */
const RECORDED_ROLES: ReadonlySet<string> = new Set(['user', 'master'])

/**
 * The URL cut to origin + path: no query, no fragment.
 *
 * @param url - an absolute URL, or anything else
 * @returns the URL without `?...` and `#...`; a non-URL string loses them too
 */
export function stripUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url.split(/[?#]/, 1)[0] ?? ''
  }
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i

/** Every URL among the values of `props` (and of $set / $set_once in it), cut. */
function stripUrls(props: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'string' && ABSOLUTE_URL.test(value)) props[name] = stripUrl(value)
    else if ((name === '$set' || name === '$set_once') && value && typeof value === 'object') {
      stripUrls(value as Record<string, unknown>)
    }
  }
}

/** What the gate of sending reads at the moment an event leaves. */
export interface SendGate {
  /** True while nothing may leave (an admin is in the app). */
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
}

/** Where follow() learns that a Zoom meeting holds the page. */
export interface MeetingWatch {
  /** True while the meeting holds the page. */
  active(): boolean
  /** Call `changed` whenever that may have changed. */
  observe(changed: () => void): void
}

/** The meeting as platform/zoom-sdk.ts marks it: MEETING_CLASS on <html>. */
function hostMeetingWatch(): MeetingWatch {
  const root = host.document.documentElement
  return {
    active: () => root.classList.contains(MEETING_CLASS),
    observe: (changed) => {
      new MutationObserver(changed).observe(root, { attributes: true, attributeFilter: ['class'] })
    },
  }
}

/**
 * The gate of sending: shut while the account in the app has a role that is
 * not recorded (an admin). Read live, so the very first event already sees it.
 *
 * @param person - the signed-in person, read reactively
 */
export function sendGate(person: AnalyticsPersonSource): SendGate {
  return {
    blocked: () => {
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
 * @param meeting - whether Zoom holds the page
 */
export function follow(
  driver: PosthogDriver,
  person: AnalyticsPersonSource,
  meeting: MeetingWatch,
): void {
  const gate = sendGate(person)
  let identified: string | null = null
  let recording = false

  const sync = (): void => {
    const wanted = !gate.blocked() && !meeting.active()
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
      } else if (!gate.blocked()) {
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
  posthog.init(target.key, posthogConfig(target, sendGate(person)))
  follow(posthog, person, hostMeetingWatch())
}
