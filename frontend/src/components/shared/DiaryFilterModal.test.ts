// =============================================================================
// VELO Frontend -- DiaryFilterModal Unit Tests
// =============================================================================
//
// FE-525: the title of the calendar grid names the month it shows on a device
// west of UTC, for today's month and for the month of an applied from-date.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import DiaryFilterModal from './DiaryFilterModal.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(dateFrom?: string): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DiaryFilterModal, {
    open: true,
    categories: [],
    dateFrom,
    timezone: 'America/New_York',
  }).use(createTestI18n())
  app.mount(host)
}

/** Expand the date section and read the title over the grid. */
async function monthTitle(): Promise<string> {
  document.body.querySelector<HTMLButtonElement>('.diary-filter__date-toggle')?.click()
  await nextTick()
  const title = document.body.querySelector('.diary-filter__cal-title')
  if (!title) throw new Error('month title did not render')
  return title.textContent?.trim() ?? ''
}

beforeEach(() => {
  vi.stubEnv('TZ', 'America/New_York')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-03-15T12:00:00Z'))
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('DiaryFilterModal month title west of UTC (FE-525)', () => {
  it("names today's month", async () => {
    mount()

    expect(await monthTitle()).toBe('Март 2027')
  })

  it('opens on the month of a from-date that is the 1st', async () => {
    // Midnight of 1 January in New York, as Apply emits it.
    mount('2027-01-01T05:00:00.000Z')

    expect(await monthTitle()).toBe('Январь 2027')
  })
})
