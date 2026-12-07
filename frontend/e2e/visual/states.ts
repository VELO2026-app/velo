/**
 * How a state row of ./screens.ts is brought up (FE-338): a window or an overlay of a screen that a Figma
 * sheet shows on its own (`sheet:<route>:<state>`, docs/figma-protocol.md 8.5). The recording and the
 * replay run the same steps, so the requests a state makes are in the HAR.
 */
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { ParamKey } from '../sweep/routes'
import { harOf } from './har'
import type { VisualScreen, VisualState } from './screens'

/** What runs a state: the recording (`record`) or the replay of the HAR. */
export type StateMode = 'record' | 'replay'

export interface StateStep {
  /**
   * Route parameters of the state over the sweep row's: the state needs another record of the
   * same route (a window of a practice the student has not booked).
   */
  params?: Record<string, ParamKey>
  /** Replay only, before the load: change what the HAR answers. */
  prepare?: (page: Page, screen: VisualScreen) => Promise<void>
  /** After the screen has settled: bring the state up, and fail when it did not come up. */
  enter: (page: Page, mode: StateMode) => Promise<void>
}

/** The answer a role's HAR holds for `GET <path>` (the recorded one, not a made-up one). */
function recordedAnswer(screen: VisualScreen, path: string): Record<string, unknown> {
  const har = JSON.parse(readFileSync(harOf(screen.role), 'utf8')) as {
    log: {
      entries: Array<{
        request: { method: string; url: string }
        response: { content: { text?: string } }
      }>
    }
  }
  const entry = har.log.entries.find(
    (e) => e.request.method === 'GET' && new URL(e.request.url).pathname === path,
  )
  if (!entry?.response.content.text)
    throw new Error(`visual: no GET ${path} in the ${screen.role} HAR -- re-record`)
  return JSON.parse(entry.response.content.text) as Record<string, unknown>
}

export const STATES: Record<VisualState, StateStep> = {
  // The "Book" button of a practice nobody has booked opens the window (BookingPopup).
  'booking-window': {
    params: { id: 'practicePaidId' },
    enter: async (page) => {
      await page.getByRole('button', { name: 'Book', exact: true }).click()
      await page.getByRole('dialog').waitFor()
    },
  },
  // The carousel shows to a verified master whose `master_onboarding_completed` is false
  // (utils/masterOnboarding.ts). The seeded master has finished it, so the replay answers /users/me
  // with the recorded user and that flag off; nothing else about the screen changes. The recording
  // needs no state: it opens the dashboard.
  'master-onboarding': {
    prepare: async (page, screen) => {
      const me = {
        ...recordedAnswer(screen, '/api/v1/users/me'),
        master_onboarding_completed: false,
      }
      await page.route(/\/api\/v1\/users\/me(\?|$)/, (route) => route.fulfill({ json: me }))
    },
    enter: async (page, mode) => {
      if (mode === 'replay') await page.locator('.master-onboarding').waitFor()
    },
  },
}
