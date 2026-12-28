// =============================================================================
// VELO Frontend -- DiaryFilterModal Unit Tests
// =============================================================================
//
// FE-525: the title of the calendar grid names the month it shows on a device
// west of UTC, for today's month and for the month of an applied from-date.
//
// FE-533: a filter reopened with an applied range shows the day that was picked
// and applies the same bounds again, east and west of UTC and across DST.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import DiaryFilterModal from './DiaryFilterModal.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(dateFrom?: string, extra: Record<string, unknown> = {}): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DiaryFilterModal, {
    open: true,
    categories: [],
    dateFrom,
    timezone: 'America/New_York',
    ...extra,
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

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

afterEach(() => {
  unmount()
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

/** Press Apply, the last button of the filter. */
function apply(): void {
  const buttons = document.body.querySelectorAll<HTMLButtonElement>('.diary-filter__actions button')
  buttons[buttons.length - 1]?.click()
}

describe('DiaryFilterModal reopened with an applied range (FE-533)', () => {
  // The device stays in New York: the day is read in the profile's zone, not the device's.
  it.each([
    {
      zone: 'Europe/Kyiv',
      day: '2027-01-01',
      from: '2026-12-31T22:00:00.000Z',
      to: '2027-01-01T21:59:59.999Z',
    },
    {
      zone: 'America/New_York',
      day: '2027-01-01',
      from: '2027-01-01T05:00:00.000Z',
      to: '2027-01-02T04:59:59.999Z',
    },
    // Clocks go forward that night: the day is 23 hours long.
    {
      zone: 'Australia/Sydney',
      day: '2026-10-04',
      from: '2026-10-03T14:00:00.000Z',
      to: '2026-10-04T12:59:59.999Z',
    },
    // Clocks fall back over midnight: the day starts at the first of its two midnights.
    // A past night, so that every tzdata agrees on it: 2026f cancelled Cuba's fall-back of
    // 2026-11-01, and under it that day has one midnight and 24 hours.
    {
      zone: 'America/Havana',
      day: '2025-11-02',
      from: '2025-11-02T04:00:00.000Z',
      to: '2025-11-03T04:59:59.999Z',
    },
  ])('shows and applies $day again as picked in $zone', async ({ zone, day, from, to }) => {
    vi.setSystemTime(new Date(`${day}T12:00:00Z`))
    const applied: { date_from?: string; date_to?: string }[] = []
    const onApply = (payload: { date_from?: string; date_to?: string }): void => {
      applied.push(payload)
    }

    mount(undefined, { timezone: zone, onApply })
    document.body.querySelector<HTMLButtonElement>('.diary-filter__date-toggle')?.click()
    await nextTick()
    const dayNumber = String(Number(day.slice(8)))
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.diary-filter__cal-day'))
      .find((button) => button.textContent?.trim() === dayNumber)
      ?.click()
    apply()
    expect(applied[0]).toMatchObject({ date_from: from, date_to: to })
    unmount()

    mount(from, { timezone: zone, dateTo: to, onApply })

    expect(document.body.querySelector('.diary-filter__date-summary')?.textContent?.trim()).toBe(
      `${day} — ${day}`,
    )
    apply()
    expect(applied[1]).toMatchObject({ date_from: from, date_to: to })
  })
})
