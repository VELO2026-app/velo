// =============================================================================
// VELO Frontend -- WeekStrip day-ribbon tests (owner pass, 2026-08-27)
// =============================================================================
//
// The strip is a DAY RIBBON: dragging slides day pills through the viewport
// one by one (the ribbon renders -beforeDays..+27 days around the window
// start); release snaps to the NEAREST WHOLE DAY and commits via `shift-days`
// with the day delta. Back is clamped by maxBackDays (rubber band at today).
// No arrows (owner pass): the drag IS the navigation.
//
// Pointer events are dispatched as MouseEvent('pointer...') -- the handlers
// only read clientX/clientY/button, and the event TYPE is what routes, so
// no PointerEvent polyfill is needed in happy-dom. Pills have no layout
// there (offsetWidth 0), so the component's stride fallback (50px) drives
// the snap math: -60px -> 1 day, -120px -> 2, +80px -> 2 back, -20px -> 0.
//
// The commit sleeps ~220ms before the emit -- tests await real timers
// (~700ms worst case), comfortably inside the 5s per-test budget.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { setLocale } from '@/locales'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import WeekStrip from './WeekStrip.vue'

// A stable week: Mon 2026-08-24 .. Sun 2026-08-30.
const DAYS = [24, 25, 26, 27, 28, 29, 30].map((d) => new Date(2026, 7, d))

function keyOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A day of the stable week; a missing index fails the test instead of passing `undefined` on. */
function dayAt(i: number): Date {
  const d = DAYS[i]
  if (!d) throw new Error(`no day ${i} in the stable week`)
  return d
}

let host: HTMLElement | null = null
let app: App | null = null
let shiftDays: ReturnType<typeof vi.fn>
let selectDay: ReturnType<typeof vi.fn>
let openMonth: ReturnType<typeof vi.fn>

function mount(maxBackDays = 7, days: Date[] = DAYS): void {
  shiftDays = vi.fn()
  selectDay = vi.fn()
  openMonth = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(WeekStrip, {
    days,
    selectedDate: keyOf(dayAt(3)),
    daysWithPractices: new Set([keyOf(dayAt(2))]),
    localDateKey: keyOf,
    maxBackDays,
    onShiftDays: shiftDays,
    onSelectDay: selectDay,
    onOpenMonth: openMonth,
  }).use(createTestI18n())
  app.mount(host)
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  host = null
}

/** The mounted host; reading it before `mount()` fails the test. */
function root(): HTMLElement {
  if (!host) throw new Error('mount() first')
  return host
}

function viewport(): HTMLElement {
  const el = host?.querySelector('.week-strip__viewport')
  if (!el) throw new Error('viewport did not render')
  return el as HTMLElement
}

function monthButton(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('.week-strip__month-chip')
  if (!el) throw new Error('the month button did not render')
  return el
}

interface PointerExtras {
  /** MouseEvent has no pointerType; the handlers read it. */
  pointerType?: string
  buttons?: number
}

function ptr(type: string, x: number, y = 10, extras: PointerExtras = {}): void {
  const event = new MouseEvent(type, {
    clientX: x,
    clientY: y,
    buttons: extras.buttons ?? 0,
    bubbles: true,
  })
  if (extras.pointerType) Object.defineProperty(event, 'pointerType', { value: extras.pointerType })
  viewport().dispatchEvent(event)
}

async function settle(): Promise<void> {
  // The snap animation (220ms) commits on a timer; fake timers run it out.
  await vi.advanceTimersByTimeAsync(300)
  await nextTick()
}

describe('WeekStrip -- day ribbon', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a one-day drag (-60px) commits shift-days(1) -- ONE day, not a week', async () => {
    mount()
    ptr('pointerdown', 200)
    ptr('pointermove', 140)
    ptr('pointerup', 140)
    await settle()
    expect(shiftDays).toHaveBeenCalledTimes(1)
    expect(shiftDays).toHaveBeenCalledWith(1)
    unmount()
  })

  it('a longer drag (-120px) commits TWO days -- days flow one by one', async () => {
    mount()
    ptr('pointerdown', 200)
    ptr('pointermove', 80)
    ptr('pointerup', 80)
    await settle()
    expect(shiftDays).toHaveBeenCalledWith(2)
    unmount()
  })

  it('a right drag (+80px) commits shift-days(-2) when there is room back', async () => {
    mount(7)
    ptr('pointerdown', 100)
    ptr('pointermove', 180)
    ptr('pointerup', 180)
    await settle()
    expect(shiftDays).toHaveBeenCalledWith(-2)
    unmount()
  })

  it('at today (maxBackDays 0) a right drag rubber-bands, renders NO past pills, and NEVER commits back', async () => {
    mount(0)
    // The backward headroom is ZERO at the today limit: nothing renders
    // before day 0 (indices 0..RIBBON_AFTER only = 28 pills, not 42).
    expect(root().querySelectorAll('.week-strip__day').length).toBe(28)
    ptr('pointerdown', 100)
    ptr('pointermove', 300) // +200px raw -> ~70px after the 0.35 band
    ptr('pointerup', 300)
    await settle()
    expect(shiftDays).not.toHaveBeenCalled()
    unmount()
  })

  it('backward drag is bounded by the ribbon headroom (14 days), even when maxBackDays is larger', async () => {
    mount(30)
    ptr('pointerdown', 100)
    ptr('pointermove', 800) // +700px = exactly 14 strides (fallback 50px)
    ptr('pointerup', 800)
    await settle()
    expect(shiftDays).toHaveBeenCalledTimes(1)
    expect(shiftDays).toHaveBeenCalledWith(-14)
    unmount()
  })

  it('a sub-day drag (-20px) snaps back -- no shift, no week emit', async () => {
    mount()
    ptr('pointerdown', 200)
    ptr('pointermove', 180)
    ptr('pointerup', 180)
    await settle()
    expect(shiftDays).not.toHaveBeenCalled()
    unmount()
  })

  it('the pointer is captured when a horizontal drag starts, not on the press: a mouse click still reaches its pill', () => {
    // Chromium sends the click of a CAPTURED mouse pointer to the capturing
    // element, so a capture at pointerdown made every mouse tap a no-op.
    mount()
    const capture = vi.fn()
    viewport().setPointerCapture = capture

    ptr('pointerdown', 200)
    ptr('pointermove', 197) // jitter, below the axis lock
    ptr('pointerup', 197)
    expect(capture).not.toHaveBeenCalled()

    ptr('pointerdown', 200)
    ptr('pointermove', 180) // 20 px sideways: the drag begins
    expect(capture).toHaveBeenCalledTimes(1)
    ptr('pointerup', 180)
    unmount()
  })

  it('a mouse press released OUTSIDE the strip does not leave the gesture running', async () => {
    // Before the axis lock nothing is captured, so the pointerup of a press that
    // ends outside the strip never arrives. A hover afterwards (no button) must
    // not drag the ribbon, and the next click must still select its day.
    mount()
    const days = root().querySelector<HTMLElement>('.week-strip__days')
    const rest = days?.style.transform
    const mouse = { pointerType: 'mouse', buttons: 1 }

    ptr('pointerdown', 200, 10, mouse)
    ptr('pointermove', 196, 10, mouse) // 4 px: below the axis lock, no capture
    // ... the button goes up outside: no pointerup. The cursor comes back over the strip:
    ptr('pointermove', 100, 10, { pointerType: 'mouse', buttons: 0 })
    ptr('pointermove', 40, 10, { pointerType: 'mouse', buttons: 0 })
    await settle()

    expect(days?.style.transform).toBe(rest)
    expect(viewport().classList.contains('week-strip__viewport--dragging')).toBe(false)
    expect(shiftDays).not.toHaveBeenCalled()

    // The next click is a click.
    ptr('pointerdown', 200, 10, mouse)
    ptr('pointerup', 200, 10, { pointerType: 'mouse', buttons: 0 })
    root().querySelectorAll<HTMLElement>('.week-strip__day')[9]?.click()
    await nextTick()
    expect(selectDay).toHaveBeenCalledWith(keyOf(dayAt(2)))
    unmount()
  })

  it('a touch drag reporting buttons 0 is still a drag (only the mouse is cancelled that way)', async () => {
    mount()
    const touch = { pointerType: 'touch', buttons: 0 }
    ptr('pointerdown', 200, 10, touch)
    ptr('pointermove', 140, 10, touch)
    ptr('pointerup', 140, 10, touch)
    await settle()
    expect(shiftDays).toHaveBeenCalledWith(1)
    unmount()
  })

  it('a clean day tap still selects (the drag guard did not eat it)', async () => {
    mount()
    // The ribbon renders -beforeDays..+27 around the window (beforeDays =
    // min(14, maxBackDays) = 7 here); the VISIBLE first pill (day 0) is at
    // array index beforeDays, so DAYS[2] is at index 9.
    const day = root().querySelectorAll<HTMLElement>('.week-strip__day')[9]
    day?.click()
    await nextTick()
    expect(selectDay).toHaveBeenCalledWith(keyOf(dayAt(2)))
    unmount()
  })

  it('the selected day pill says so to a screen reader; the others do not', () => {
    // maxBackDays 7 -> beforeDays 7: DAYS[3] (the selected date) is pill 10.
    mount(7)
    const pills = Array.from(root().querySelectorAll<HTMLElement>('.week-strip__day'))
    expect(pills[10]?.getAttribute('aria-pressed')).toBe('true')
    expect(pills.filter((p) => p.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    expect(pills[9]?.getAttribute('aria-pressed')).toBe('false')
    unmount()
  })

  it('[baseline] the resting transform pins day 0 at column 0: -beforeDays strides', () => {
    // At today (beforeDays 0): identity.
    mount(0)
    const t0 = root().querySelector<HTMLElement>('.week-strip__days')?.style.transform
    expect(t0).toBe('translateX(0px)')
    unmount()

    // A week past today (beforeDays 7, fallback stride 50): -350px. THE
    // SIGN is the assertion -- a + here is the ribbon-flys-away bug.
    mount(7)
    const t7 = root().querySelector<HTMLElement>('.week-strip__days')?.style.transform
    expect(t7).toBe('translateX(-350px)')
    unmount()
  })

  it('[month chip] one month visible -> a single line; a straddling span -> TWO stacked lines', async () => {
    mount()
    // Visible five: 24..28 Aug.
    const lines = () =>
      Array.from(root().querySelectorAll('.week-strip__month-chip-months span')).map((s) =>
        s.textContent?.trim(),
      )
    expect(lines()).toEqual(['Авг'])
    unmount()

    // Aug 28 .. Sep 3: visible five = 28,29,30,31,01 -> two lines, no dash.
    const straddle = [28, 29, 30, 31].map((d) => new Date(2026, 7, d))
    straddle.push(new Date(2026, 8, 1))
    mount(7, straddle)
    expect(lines()).toEqual(['Авг', 'Сен'])
    unmount()
  })
})

describe('WeekStrip -- the month button (FE-402)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    unmount()
    vi.useRealTimers()
  })

  /** The name a screen reader takes from the button's content. */
  const spokenName = () => monthButton().textContent?.replace(/\s+/g, ' ').trim()

  it('a tap asks for the month sheet; its name says the months and what it does', () => {
    mount()

    // Named by the content itself: an aria-label could drift from the visible text.
    expect(monthButton().hasAttribute('aria-label')).toBe(false)
    expect(spokenName()).toBe('Авг Выберите дату')
    monthButton().click()

    expect(openMonth).toHaveBeenCalledTimes(1)
    expect(openMonth).toHaveBeenCalledWith('2026-08')
  })

  // The selected day of every mount is 27 August.
  it.each([
    ['another month only: that month', [5, 6, 7, 8, 9, 10, 11], 9, '2026-10'],
    ["two months, one the selected day's: that one", [30, 31, 32, 33, 34, 35, 36], 7, '2026-08'],
    [
      'two months, neither the selected: the one with most of the five days',
      [29, 30, 31, 32, 33, 34, 35],
      8,
      '2026-10',
    ],
  ])('opens a month the button names (%s)', (_name, dates, monthIndex, month) => {
    mount(
      7,
      dates.map((d) => new Date(2026, monthIndex, d)),
    )

    monthButton().click()

    expect(openMonth).toHaveBeenCalledWith(month)
  })

  it('a drag that starts on it moves the ribbon and opens nothing', async () => {
    mount()
    const down = new MouseEvent('pointerdown', { clientX: 200, clientY: 10, bubbles: true })
    monthButton().dispatchEvent(down)
    ptr('pointermove', 140)
    ptr('pointerup', 140)
    monthButton().click() // the click a release can still send
    await settle()

    expect(shiftDays).toHaveBeenCalledWith(1)
    expect(openMonth).not.toHaveBeenCalled()
  })

  it('keeps two visible months two words in its name', () => {
    // 28 Aug .. 3 Sep.
    mount(
      7,
      [28, 29, 30, 31, 32, 33, 34].map((d) => new Date(2026, 7, d)),
    )

    expect(spokenName()).toBe('Авг Сен Выберите дату')
  })

  /** The pills the resting strip does not draw, by the day each would select. */
  const undrawn = () =>
    Array.from(root().querySelectorAll<HTMLElement>('.week-strip__day'))
      .map((pill, index) => ({ pill, index }))
      .filter(({ pill }) => pill.matches('.week-strip__days--rest .week-strip__day--under-month'))
      .map(({ index }) => index)

  it('does not draw the pill in its column while the ribbon rests', async () => {
    // maxBackDays 7: seven pills of headroom, then five visible days, then the covered one.
    mount()
    expect(undrawn()).toEqual([12])

    ptr('pointerdown', 200)
    await nextTick()
    expect(undrawn()).toEqual([])

    ptr('pointermove', 180) // short of a day: springs back
    ptr('pointerup', 180)
    await nextTick()
    expect(undrawn()).toEqual([]) // still sliding under the button

    await settle()
    expect(undrawn()).toEqual([12])
  })

  const adjacentMonths = () =>
    Array.from(root().querySelectorAll('.week-strip__month--adjacent'), (s) => s.textContent)

  it('of two months, the one without the selected day is the dimmed one', () => {
    // 30 Aug .. 5 Sep, the selected day (27 August) left of the window.
    mount(
      7,
      [30, 31, 32, 33, 34, 35, 36].map((d) => new Date(2026, 7, d)),
    )

    expect(adjacentMonths()).toEqual(['Сен'])
  })

  it('dims neither month when the selected day is in none of them', () => {
    // 29 Sep .. 5 Oct.
    mount(
      7,
      [29, 30, 31, 32, 33, 34, 35].map((d) => new Date(2026, 8, d)),
    )

    expect(adjacentMonths()).toEqual([])
  })
})

describe('WeekStrip -- month chip west of UTC (FE-525)', () => {
  // ru reads its month names from the catalog; every other locale asks Intl.
  beforeEach(async () => {
    vi.stubEnv('TZ', 'America/New_York')
    await setLocale('en')
  })
  afterEach(async () => {
    unmount()
    vi.unstubAllEnvs()
    await setLocale('ru')
  })

  it('names a January window January', () => {
    mount(
      0,
      [11, 12, 13, 14, 15, 16, 17].map((d) => new Date(2027, 0, d)),
    )

    const months = root().querySelectorAll('.week-strip__month-chip-months span')
    expect(Array.from(months, (m) => m.textContent)).toEqual(['Jan'])
  })
})
