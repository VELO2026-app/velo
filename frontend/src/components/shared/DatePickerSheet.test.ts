// =============================================================================
// VELO Frontend -- DatePickerSheet Unit Tests
// =============================================================================
//
// The sheet grew an optional upper bound `max` (mirroring `min`) for the
// external-activity form, where nothing that has not happened yet can be
// recorded. These tests pin the bound's four contracts:
//   1. days after `max` are disabled in the grid;
//   2. the › month-nav stops at the max month (no all-disabled dead views);
//   3. `min` and `max` coexist (a window, not one edge winning);
//   4. WITHOUT `max` every existing caller is byte-identical: a wholly
//      future month stays fully pickable (the pre-max behaviour).
//
// FE-460, the month/year wheels:
//   5. save and the way back to the calendar take the row on screen even
//      before the scroll has settled;
//   6. a swipe beside a wheel does not drag the sheet away; on the calendar,
//      which has no wheel, it still does.
//
// FE-461, what the sheet shows and saves:
//   7. a day the month does not have becomes its last one, after a month arrow
//      as after the wheels;
//   8. a date outside min / max becomes the bound, and the arrows and wheels
//      do not reach a month past it.
//
// happy-dom has no layout and fires no scroll events for a programmatic
// scrollTo: a scroll is a hand-set scrollTop plus its event, and a swipe is
// hand-built touch events.
//
// The FE-461 block also fakes today's date: the bounds, the year wheel and the
// view with nothing chosen read it.
//
// Dependency-free SFC mount via createApp + happy-dom (matches
// DiaryComposer.test.ts / MethodTaxonomyPicker.test.ts -- no @vue/test-utils
// in this repo's convention). The sheet teleports to body, so queries go to
// document.body. The viewed month is pinned through modelValue (initFromModel
// derives the view from it), not through the wall clock.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import DatePickerSheet from './DatePickerSheet.vue'

interface MountProps {
  modelValue?: string
  min?: string
  max?: string
}

let app: App | null = null
let host: HTMLElement | null = null
const emitted: string[] = []
const closed = vi.fn()

function mount(props: MountProps = {}): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DatePickerSheet, {
    open: true,
    ...props,
    'onUpdate:modelValue': (v: string) => emitted.push(v),
    onClose: closed,
  }).use(createTestI18n())
  app.mount(host)
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

async function flush(): Promise<void> {
  await nextTick()
}

/** The in-month day button for a day number (adjacent-month cells are dimmed
 *  and carry no .dps__day--dim marker distinction we need here). */
function dayBtn(day: number): HTMLButtonElement {
  const el = document.body.querySelector('.dps__grid')?.querySelectorAll('.dps__day')
  const btn = Array.from(el ?? []).find((b) => b.textContent?.trim() === String(day))
  if (!(btn instanceof HTMLButtonElement)) throw new Error(`day ${day} did not render`)
  return btn
}

function nextMonthBtn(): HTMLButtonElement {
  const btn = document.body.querySelector('button[aria-label="Следующий месяц"]')
  if (!(btn instanceof HTMLButtonElement)) throw new Error('next-month nav did not render')
  return btn
}

function saveBtn(): HTMLButtonElement {
  const btn = document.body.querySelector('.v-sheet__save')
  if (!(btn instanceof HTMLButtonElement)) throw new Error('save did not render')
  return btn
}

function monthLabel(): string {
  const el = document.body.querySelector('.dps__month')
  if (!el) throw new Error('month header did not render')
  return el.textContent?.trim() ?? ''
}

/** Open the month/year wheels from the calendar header. */
async function openWheels(): Promise<void> {
  document.body.querySelector<HTMLButtonElement>('.dps__month')?.click()
  await flush()
}

/** Put row `index` of the month (0) or year (1) wheel in the centre, the way a finger's scroll does. */
function scrollWheel(column: 0 | 1, index: number): void {
  const wheel = document.body.querySelectorAll<HTMLElement>('.v-wheel')[column]
  if (!wheel) throw new Error(`no wheel ${column}`)
  wheel.scrollTop = index * 38
  wheel.dispatchEvent(new Event('scroll'))
}

/** A swipe down that starts on `selector`, long enough to close a sheet it drags. */
function swipeDown(selector: string): void {
  const el = document.body.querySelector(selector)
  if (!el) throw new Error(`no ${selector}`)
  const at = (type: string, y: number, t: number): void => {
    const ev = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'timeStamp', { value: t })
    Object.assign(ev, { touches: type === 'touchend' ? [] : [{ clientX: 0, clientY: y }] })
    el.dispatchEvent(ev)
  }
  at('touchstart', 100, 0)
  at('touchmove', 110, 16)
  at('touchmove', 300, 32)
  at('touchend', 300, 48)
}

beforeEach(() => {
  emitted.length = 0
  closed.mockReset()
})
afterEach(unmount)

describe('DatePickerSheet max bound (FE-70)', () => {
  it('disables days after max, keeps earlier days pickable', async () => {
    mount({ modelValue: '2026-07-15', max: '2026-07-20' })
    await flush()

    expect(dayBtn(20).disabled).toBe(false)
    expect(dayBtn(21).disabled).toBe(true)
    expect(dayBtn(31).disabled).toBe(true)
  })

  it('stops the › month-nav at the max month', async () => {
    mount({ modelValue: '2026-07-15', max: '2026-07-20' })
    await flush()

    expect(nextMonthBtn().disabled).toBe(true)
    expect(monthLabel()).toContain('Июль')
  })

  it('allows one › step when max lives in the NEXT month, then stops there', async () => {
    mount({ modelValue: '2026-07-15', max: '2026-08-02' })
    await flush()

    expect(nextMonthBtn().disabled).toBe(false)
    nextMonthBtn().click()
    await flush()
    expect(monthLabel()).toContain('Август')
    // August is the max month: nav forward stops, and its late days are dead.
    expect(nextMonthBtn().disabled).toBe(true)
    expect(dayBtn(2).disabled).toBe(false)
    expect(dayBtn(3).disabled).toBe(true)
  })

  it('min and max coexist as a window', async () => {
    mount({ modelValue: '2026-07-15', min: '2026-07-10', max: '2026-07-20' })
    await flush()

    expect(dayBtn(9).disabled).toBe(true)
    expect(dayBtn(10).disabled).toBe(false)
    expect(dayBtn(20).disabled).toBe(false)
    expect(dayBtn(21).disabled).toBe(true)
  })

  it('emits the picked ISO date on save', async () => {
    mount({ modelValue: '2026-07-15', max: '2026-07-20' })
    await flush()

    dayBtn(18).click()
    saveBtn().click()
    await flush()

    expect(emitted).toEqual(['2026-07-18'])
  })

  it('without max, a wholly future month stays fully pickable (pre-max callers unchanged)', async () => {
    // No max at all: the bound must not have leaked into the default path.
    mount({ modelValue: '2026-07-15' })
    await flush()

    expect(nextMonthBtn().disabled).toBe(false)
    expect(dayBtn(1).disabled).toBe(false)
    expect(dayBtn(31).disabled).toBe(false)
  })
})

describe('DatePickerSheet wheels (FE-460: what the finger left on screen)', () => {
  it('save right after a scroll takes the month and year on screen', async () => {
    mount({ modelValue: '2026-07-15' })
    await openWheels()

    // March, and the second year of a list that starts at the current or the viewed one.
    scrollWheel(0, 2)
    const years = document.body.querySelectorAll('.v-wheel')[1]?.querySelectorAll('.v-wheel__item')
    const year = years?.[1]?.textContent?.trim() ?? ''
    scrollWheel(1, 1)
    saveBtn().click()

    expect(emitted).toEqual([`${year}-03-15`])
  })

  it('back to the calendar right after a scroll shows the month on screen', async () => {
    mount({ modelValue: '2026-07-15' })
    await openWheels()

    scrollWheel(0, 2)
    document.body.querySelector<HTMLButtonElement>('.dps__month--open')?.click()
    await flush()

    expect(monthLabel()).toContain('Март')
  })

  it('a swipe down beside the wheels leaves the sheet open', async () => {
    mount({ modelValue: '2026-07-15' })
    await openWheels()

    swipeDown('.dps__wheelrow')

    expect(closed).not.toHaveBeenCalled()
  })

  it('a swipe down on the calendar still closes the sheet', async () => {
    mount({ modelValue: '2026-07-15' })
    await flush()

    swipeDown('.dps__grid')

    expect(closed).toHaveBeenCalledTimes(1)
  })
})

function prevMonthBtn(): HTMLButtonElement {
  const btn = document.body.querySelector('button[aria-label="Предыдущий месяц"]')
  if (!(btn instanceof HTMLButtonElement)) throw new Error('previous-month nav did not render')
  return btn
}

function selectedDays(): string[] {
  return Array.from(document.body.querySelectorAll('.dps__day--sel'), (b) =>
    (b.textContent ?? '').trim(),
  )
}

describe('DatePickerSheet: a saved date is real and inside the bounds (FE-461)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T12:00:00'))
  })
  afterEach(() => vi.useRealTimers())

  it('save after the wheel moved to a shorter month takes its last day', async () => {
    mount({ modelValue: '2027-01-31' })
    await openWheels()

    scrollWheel(0, 1)
    saveBtn().click()

    expect(emitted).toEqual(['2027-02-28'])
  })

  it.each([
    { kind: 'common', from: '2027-01-31', saved: '2027-02-28' },
    { kind: 'leap', from: '2028-01-31', saved: '2028-02-29' },
  ])('› into February of a $kind year takes its last day', async ({ from, saved }) => {
    mount({ modelValue: from })
    await flush()

    nextMonthBtn().click()
    await flush()

    expect(selectedDays()).toEqual([saved.slice(8)])
    saveBtn().click()

    expect(emitted).toEqual([saved])
  })

  it('the calendar shows the day a shorter month left selected', async () => {
    mount({ modelValue: '2027-01-31' })
    await openWheels()

    scrollWheel(0, 1)
    document.body.querySelector<HTMLButtonElement>('.dps__month--open')?.click()
    await flush()

    expect(monthLabel()).toContain('Февраль')
    expect(selectedDays()).toEqual(['28'])
  })

  it.each([
    { bound: 'min', props: { modelValue: '2026-11-20', min: '2026-12-15' } },
    { bound: 'max', props: { modelValue: '2027-03-20', max: '2026-12-15' } },
  ])('opens a value outside $bound on the bound itself', async ({ props }) => {
    mount(props)
    await flush()

    expect(selectedDays()).toEqual(['15'])
    saveBtn().click()

    expect(emitted).toEqual(['2026-12-15'])
  })

  it('opens a stored day the month does not have on its last one', async () => {
    mount({ modelValue: '2027-02-31' })
    await flush()

    saveBtn().click()

    expect(emitted).toEqual(['2027-02-28'])
  })

  it('with nothing chosen opens inside max and chooses nothing', async () => {
    mount({ max: '2026-11-30' })
    await flush()

    expect(monthLabel()).toContain('Ноябрь')
    expect(selectedDays()).toEqual([])
    saveBtn().click()

    expect(emitted).toEqual([])
  })

  // The month wheel drops the months past a bound: the year picked leaves it on the
  // nearest one, and the chosen day stays.
  it.each([
    {
      bound: 'min',
      props: { modelValue: '2027-01-20', min: '2026-12-15' },
      row: 0,
      saved: '2026-12-20',
    },
    {
      bound: 'max',
      props: { modelValue: '2025-12-10', max: '2026-07-20' },
      row: 1,
      saved: '2026-07-10',
    },
  ])('a year picked next to $bound takes the month the wheel shows', async (c) => {
    mount(c.props)
    await openWheels()

    scrollWheel(1, c.row)
    saveBtn().click()

    expect(emitted).toEqual([c.saved])
  })

  it('offers no year before min', async () => {
    mount({ modelValue: '2027-03-10', min: '2027-03-01' })
    await openWheels()

    const years = document.body.querySelectorAll('.v-wheel')[1]?.querySelector('.v-wheel__item')
    expect(years?.textContent?.trim()).toBe('2027')
  })

  it('stops the ‹ month-nav at the min month', async () => {
    mount({ modelValue: '2027-01-20', min: '2026-12-15' })
    await flush()

    expect(prevMonthBtn().disabled).toBe(false)
    prevMonthBtn().click()
    await flush()

    expect(monthLabel()).toContain('Декабрь')
    expect(prevMonthBtn().disabled).toBe(true)
  })

  it('‹ into the min month pulls an earlier day up to min', async () => {
    mount({ modelValue: '2027-01-05', min: '2026-12-15' })
    await flush()

    prevMonthBtn().click()
    await flush()

    expect(selectedDays()).toEqual(['15'])
    saveBtn().click()

    expect(emitted).toEqual(['2026-12-15'])
  })
})

describe('DatePickerSheet month names west of UTC (FE-525)', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('names the viewed month and every wheel row by its own month', async () => {
    mount({ modelValue: '2027-01-15' })
    await flush()

    expect(monthLabel()).toContain('Январь')

    await openWheels()
    const months = document.body.querySelector('.v-wheel')?.querySelectorAll('.v-wheel__item')
    expect(Array.from(months ?? [], (row) => row.textContent?.trim())).toEqual([
      'Январь',
      'Февраль',
      'Март',
      'Апрель',
      'Май',
      'Июнь',
      'Июль',
      'Август',
      'Сентябрь',
      'Октябрь',
      'Ноябрь',
      'Декабрь',
    ])
  })
})
