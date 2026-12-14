// =============================================================================
// VELO Frontend -- BirthDateSheet Unit Tests (FE-101)
// =============================================================================
//
// Pins the sheet's contracts that do not need a real scroll:
//   1. the three wheel columns render with their month/day/year labels
//      (i18n:auth.onboarding.birth.month, i18n:auth.onboarding.birth.day,
//      i18n:auth.onboarding.birth.year);
//   2. save with no prior pick emits the DEFAULT position (January 1, 2000) --
//      the repo's "the untouched value travels" idiom (see
//      ExternalActivityCreateView.test.ts, pickDefaultTime);
//   3. a modelValue initializes the wheels and round-trips on save;
//   4. reopening re-initializes from the CURRENT modelValue, not the state
//      left over from the previous open;
//   5. save takes the row on screen even before the scroll has settled, and
//      never composes a date that does not exist or lies in the future;
//   6. a swipe inside the picker beside a wheel does not drag the sheet away.
//
// happy-dom has no layout and fires no scroll events for a programmatic
// scrollTo: a scroll is a hand-set scrollTop plus its event, and a swipe is
// hand-built touch events.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, defineComponent, h, reactive, nextTick, type App } from 'vue'
import BirthDateSheet from './BirthDateSheet.vue'

let app: App | null = null
let host: HTMLElement | null = null
const emitted: string[] = []
const closed = vi.fn()

function mount(modelValue = ''): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(BirthDateSheet, {
    open: true,
    modelValue,
    'onUpdate:modelValue': (v: string) => emitted.push(v),
    onClose: closed,
  }).use(createTestI18n())
  app.mount(host)
}

/** A reactive wrapper so one mount can CLOSE the sheet and reopen it with a
 *  different modelValue -- the reopen path createApp(Component, props)
 *  cannot reach (those props are not reactive). */
const state = reactive({ open: true, modelValue: '1995-03-07' })

function mountReactive(): void {
  const Wrapper = defineComponent({
    setup: () => () =>
      h(BirthDateSheet, {
        open: state.open,
        modelValue: state.modelValue,
        'onUpdate:modelValue': (v: string) => emitted.push(v),
      }),
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(Wrapper).use(createTestI18n())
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

function sheet(): HTMLElement {
  const el = document.body.querySelector('.v-sheet__panel')
  if (!el) throw new Error('the sheet did not render')
  return el as HTMLElement
}

function saveBtn(): HTMLButtonElement {
  const btn = sheet().querySelector('.v-sheet__save')
  if (!(btn instanceof HTMLButtonElement)) throw new Error('save did not render')
  return btn
}

function columnLabels(): string[] {
  return Array.from(sheet().querySelectorAll('.bds__label')).map((l) => l.textContent?.trim() ?? '')
}

/** Put row `index` of a wheel column in the centre, the way a finger's scroll does. */
function scrollWheel(column: 'month' | 'day' | 'year', index: number): void {
  const wheel = sheet().querySelector<HTMLElement>(`.bds__col--${column} .v-wheel`)
  if (!wheel) throw new Error(`no ${column} wheel`)
  wheel.scrollTop = index * 38
  wheel.dispatchEvent(new Event('scroll'))
}

/** A swipe down that starts on `el`, long enough to close a sheet it drags. */
function swipeDown(el: Element): void {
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
afterEach(() => {
  unmount()
  vi.useRealTimers()
})

describe('BirthDateSheet (FE-101)', () => {
  it('renders the three wheel columns with Месяц/День/Год labels', async () => {
    mount()
    await flush()

    expect(sheet().querySelectorAll('.v-wheel')).toHaveLength(3)
    expect(columnLabels()).toEqual(['Месяц', 'День', 'Год'])
  })

  it('save with no prior pick emits the default position as ISO', async () => {
    mount()
    await flush()

    saveBtn().click()
    await flush()

    expect(emitted).toEqual(['2000-01-01'])
  })

  it('a modelValue initializes the wheels and round-trips on save', async () => {
    mount('2001-10-14')
    await flush()

    saveBtn().click()
    await flush()

    expect(emitted).toEqual(['2001-10-14'])
  })

  it('reopening re-initializes from the current modelValue, not the leftover state', async () => {
    mountReactive()
    await flush()

    saveBtn().click()
    await flush()
    expect(emitted).toEqual(['1995-03-07'])

    // Close, change the value elsewhere, reopen: the wheels must follow the
    // fresh modelValue (the watch on `open` re-runs initFromModel).
    state.open = false
    await flush()
    state.modelValue = '2010-12-31'
    state.open = true
    await flush()

    saveBtn().click()
    await flush()
    expect(emitted).toEqual(['1995-03-07', '2010-12-31'])
  })
})

describe('BirthDateSheet (FE-449: what the finger left on screen)', () => {
  it('save right after a scroll takes the row on screen, not the value before it', async () => {
    mount('2001-10-14')
    await flush()

    scrollWheel('year', new Date().getFullYear() - 1999)
    saveBtn().click()

    expect(emitted).toEqual(['1999-10-14'])
  })

  it('a month that has not settled still limits the day', async () => {
    mount('2001-01-31')
    await flush()

    scrollWheel('month', 1)
    saveBtn().click()

    expect(emitted).toEqual(['2001-02-28'])
  })

  it('a year that has not settled cannot make a date in the future', async () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 12) })
    mount('2025-12-25')
    await flush()

    scrollWheel('year', 0)
    saveBtn().click()

    expect(emitted).toEqual(['2026-03-10'])
  })

  it('a swipe down beside the wheels leaves the sheet open', async () => {
    mount()
    await flush()
    const label = sheet().querySelector('.bds__label')
    if (!label) throw new Error('no column label')

    swipeDown(label)

    expect(closed).not.toHaveBeenCalled()
  })
})
