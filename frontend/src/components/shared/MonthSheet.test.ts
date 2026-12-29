// =============================================================================
// VELO Frontend -- MonthSheet tests (FE-402, DSGN-64)
// =============================================================================
//
// The month view of the calendar strip. Pinned here: which days carry a dot
// and which one is filled, which days cannot be picked, what the arrows and a
// day tap ask the screen for, and the foot's loading and failure states. The
// screens' own tests cover what they feed in and do with the answer.
//
// Dependency-free SFC mount via createApp + happy-dom; the sheet teleports to
// document.body.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { setLocale } from '@/locales'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, type App } from 'vue'
import MonthSheet from './MonthSheet.vue'

interface MountProps {
  month?: string
  selectedDate?: string
  minDate?: string
  markedDays?: ReadonlySet<string>
  loading?: boolean
  error?: string | null
}

let app: App | null = null
let host: HTMLElement | null = null
const onMonth = vi.fn()
const onSelect = vi.fn()
const onClose = vi.fn()
const onRetry = vi.fn()

function mount(props: MountProps = {}): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MonthSheet, {
    open: true,
    month: '2026-12',
    selectedDate: '2026-12-30',
    minDate: '2026-12-20',
    markedDays: new Set<string>(),
    ...props,
    'onUpdate:month': onMonth,
    onSelect,
    onClose,
    onRetry,
  }).use(createTestI18n())
  app.mount(host)
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  document.body.innerHTML = ''
  app = null
  host = null
  vi.clearAllMocks()
})

function day(key: string): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(`[data-day="${key}"]`)
  if (!el) throw new Error(`no day ${key} in the grid`)
  return el
}

function button(selector: string): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(selector)
  if (!el) throw new Error(`no ${selector}`)
  return el
}

const markedKeys = () =>
  Array.from(document.body.querySelectorAll('.month-sheet__day--marked'), (el) =>
    el.getAttribute('data-day'),
  )

describe('MonthSheet -- west of UTC', () => {
  // ru reads its month names from the catalog's locale too; en shows the trap plainly.
  beforeEach(async () => {
    vi.stubEnv('TZ', 'America/New_York')
    await setLocale('en')
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await setLocale('ru')
  })

  it('names a January January', () => {
    mount({ month: '2027-01' })

    expect(document.body.querySelector('.month-sheet__month')?.textContent?.trim()).toBe(
      'January 2027',
    )
  })
})

describe('MonthSheet -- the grid', () => {
  it('names the month and its year', () => {
    mount()

    expect(document.body.querySelector('.month-sheet__month')?.textContent?.trim()).toBe(
      'Декабрь 2026',
    )
  })

  it('dots only the days that can be picked, and says so in their names', () => {
    // A past day of the month, a neighbour's day and a day ahead.
    mount({ markedDays: new Set(['2026-12-01', '2027-01-02', '2026-12-31']) })

    expect(markedKeys()).toEqual(['2026-12-31'])
    expect(day('2026-12-31').getAttribute('aria-label')).toContain('Практики')
    expect(day('2026-12-29').getAttribute('aria-label')).not.toContain('Практики')
  })

  it('fills the day the screen shows', () => {
    mount()

    expect(day('2026-12-30').getAttribute('aria-pressed')).toBe('true')
    expect(day('2026-12-31').getAttribute('aria-pressed')).toBe('false')
  })

  it('does not fill the shown day where it is a neighbour of the month on view', () => {
    // The January grid opens on Monday 28 December.
    mount({ month: '2027-01' })

    expect(day('2026-12-30').getAttribute('aria-pressed')).toBe('false')
  })

  it('does not pick a past day or a neighbouring month day', () => {
    mount()

    expect(day('2026-12-19').disabled).toBe(true)
    expect(day('2026-12-20').disabled).toBe(false)
    expect(day('2027-01-01').disabled).toBe(true)
  })
})

describe('MonthSheet -- what it asks the screen for', () => {
  it('a day tap picks it and closes the sheet', () => {
    mount()

    day('2026-12-31').click()

    expect(onSelect).toHaveBeenCalledWith('2026-12-31')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the arrows ask for the months around, over the year boundary', () => {
    mount({ minDate: '2026-11-05' })

    button('.month-sheet__next').click()
    button('.month-sheet__prev').click()

    expect(onMonth.mock.calls).toEqual([['2027-01'], ['2026-11']])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('the back arrow stops at the month of the first pickable day', () => {
    mount()

    expect(button('.month-sheet__prev').disabled).toBe(true)
  })
})

describe('MonthSheet -- the dots on their way', () => {
  it('shows a loader in place of the legend', () => {
    mount({ loading: true })

    expect(document.body.querySelector('.month-sheet__foot [role="status"]')).not.toBeNull()
    expect(document.body.querySelector('.month-sheet__legend-dot')).toBeNull()
  })

  it('says a failure and retries it, the days still pickable', () => {
    // A failure outranks the loader.
    mount({ error: 'No connection', loading: true })

    const foot = document.body.querySelector('.month-sheet__foot')
    expect(foot?.textContent).toContain('No connection')
    foot?.querySelector('button')?.click()
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(day('2026-12-31').disabled).toBe(false)
  })
})
