// =============================================================================
// VELO Frontend -- MasterNotificationsView Screen Tests (probekit-screen-test)
// =============================================================================
//
// Phase 6 / T1 REWIRE (the SC-10 changelog-as-red moment the previous
// banner promised): the screen now PERSISTS its category toggles and the
// delivery schedule through the comms proxy
// (GET/PUT /api/v1/notifications/prefs, @/api/notifications) -- so the old
// honest-stub assertions went red exactly as designed, and this file was
// updated with them. The seam is mocked below (vi.mock('@/api/notifications')).
//
// WHAT PERSISTS WHERE (mirror of the .vue header):
//   new_booking + booking_cancelled -> comms category `bookings` (ONE
//       category behind TWO rows: they flip together BY DESIGN -- the
//       locked grid §3 has a single bookings category; splitting it is a
//       profile edit later, not a UI bug)
//   reminder / msg_participants / msg_support -> their own categories
//   schedule {from,to,days} -> comms quiet hours (proxy converts semantics)
//   Every toggle row has a comms category; the former local stub rows
//   (check-in / feedback / AI summary / monthly report) were removed
//   (FE-261), so no row is local-only.
//
// TimePickerSheet (.vue:68-74) wraps VBottomSheet, teleported to
// document.body, `v-if="open"` -- absent from the DOM entirely when closed,
// not just hidden. Its wheel (VWheel) only emits `update:modelValue` on a
// real `scroll` event debounced 140ms, which happy-dom does not fire in
// response to `el.scrollTo()` -- so a SPECIFIC non-default time cannot be
// dialled in through this DOM-only harness (same documented limitation as
// CreatePracticeView.test.ts's own TimePickerSheet coverage). Covered
// instead: opening the sheet for a given edge shows/commits THAT edge's
// current value via Save (proving `timePickerEdge` routes to the right
// field, not just that both fields exist), and the sheet closes afterward.
//
// Cyrillic fixtures/expected strings below were typed via the Write tool,
// never a shell heredoc.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { ApiResponseError } from '@/api/client'
import MasterNotificationsView from '@/views/master/MasterNotificationsView.vue'
import { setLocale } from '@/locales'
import { notifySessionEnd } from '@/platform/session'

const back = vi.fn()
const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ back, replace, push: vi.fn() }),
}))

// The comms proxy seam. GET resolves the profile's five categories all-on
// with no schedule (screen keeps its defaults); PUT echoes a facade-shaped
// body. Individual tests override per-case via mockResolvedValueOnce.
const prefsGet = vi.fn()
const prefsPut = vi.fn()
vi.mock('@/api/notifications', () => ({
  getNotificationPrefs: (...a: unknown[]) => prefsGet(...a),
  updateNotificationPrefs: (...a: unknown[]) => prefsPut(...a),
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

const FACADE = {
  categories: {
    bookings: true,
    reminders: true,
    finance: true,
    msg_participants: true,
    msg_support: true,
    schools: true,
  },
  schedule: null,
  timezone: null,
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterNotificationsView).use(createTestI18n())
  app.mount(host)
  return host
}

function unmountOnly(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

function switchByRow(label: string): HTMLButtonElement {
  const row = Array.from(host?.querySelectorAll<HTMLElement>('.mn-card') ?? []).find(
    (r) => r.querySelector('.mn-card__title')?.textContent?.trim() === label,
  )
  const btn = row?.querySelector<HTMLButtonElement>('.v-switch')
  if (!btn) throw new Error(`no switch row labelled «${label}»`)
  return btn
}
function isOn(label: string): boolean {
  return switchByRow(label).getAttribute('aria-checked') === 'true'
}

function dayBtn(label: string): HTMLButtonElement {
  const btn = Array.from(
    host?.querySelectorAll<HTMLButtonElement>('.v-day-picker__day') ?? [],
  ).find((b) => b.textContent?.trim() === label)
  if (!btn) throw new Error(`no day button labelled «${label}»`)
  return btn
}
function dayOn(label: string): boolean {
  return dayBtn(label).getAttribute('aria-pressed') === 'true'
}

function timeFields(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.mn-sched__field') ?? [])
}
function fromField(): HTMLButtonElement {
  const b = timeFields()[0]
  if (!b) throw new Error('«from» time field did not render')
  return b
}
function toField(): HTMLButtonElement {
  const b = timeFields()[1]
  if (!b) throw new Error('«to» time field did not render')
  return b
}

/** The live (not mid-leave-transition) teleported sheet overlay. */
function liveSheet(): Element | null {
  return document.body.querySelector('.v-sheet__overlay:not(.v-sheet-leave-active)')
}
function sheetSaveBtn(): HTMLButtonElement | null {
  return liveSheet()?.querySelector<HTMLButtonElement>('.v-sheet__save') ?? null
}

/** The Retry button of a failed read, when the screen draws one. */
function retryButton(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('[data-testid="screen-error"] button') ?? null
}

/** Every way the screen offers right now to change the delivery schedule: a day and both times. */
async function tryScheduleEdits(): Promise<void> {
  host?.querySelector<HTMLButtonElement>('.v-day-picker__day')?.click()
  await flush()
  for (const field of timeFields()) {
    field.click()
    await flush()
    sheetSaveBtn()?.click()
    await flush()
  }
}

/** A request the test answers, or rejects, by hand. */
function held(): {
  promise: Promise<unknown>
  answer: (value: unknown) => void
  reject: (error: Error) => void
} {
  let answer!: (value: unknown) => void
  let reject!: (error: Error) => void
  const promise = new Promise<unknown>((res, rej) => {
    answer = res
    reject = rej
  })
  return { promise, answer, reject }
}

/** The preferences as read, with the reminders category muted or not. */
function withReminders(on: boolean): typeof FACADE {
  return { ...structuredClone(FACADE), categories: { ...FACADE.categories, reminders: on } }
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  back.mockReset()
  prefsGet.mockReset()
  prefsPut.mockReset()
  prefsGet.mockResolvedValue(structuredClone(FACADE))
  prefsPut.mockResolvedValue(structuredClone(FACADE))
  toastError.mockReset()
})

afterEach(() => {
  unmountOnly()
  // The write turns outlive the screen: a case that left one open must not hold the next.
  notifySessionEnd('dropped')
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())
  vi.clearAllMocks()
})

describe('MasterNotificationsView', () => {
  // ===========================================================================
  describe('THE PERSISTENCE ANSWER -- comms via the proxy for categories/schedule', () => {
    it('mount loads prefs from the proxy and merges categories over the defaults', async () => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        categories: { ...FACADE.categories, bookings: false },
      })
      mount()
      await flush()

      // ONE category behind TWO rows: both render the server value.
      expect(isOn('Новое бронирование')).toBe(false)
      expect(isOn('Отмена бронирования')).toBe(false)
      expect(prefsGet).toHaveBeenCalledTimes(1)
    })

    it('toggling a CATEGORY row writes the category patch through the proxy', async () => {
      mount()
      await flush()

      switchByRow('Напоминание').click()
      await flush()

      expect(isOn('Напоминание')).toBe(false)
      expect(prefsPut).toHaveBeenCalledWith({ categories: { reminders: false } })
    })

    it('the bookings PAIR flips together -- one grid category behind two rows (by design, see banner)', async () => {
      mount()
      await flush()

      switchByRow('Новое бронирование').click()
      await flush()

      expect(isOn('Новое бронирование')).toBe(false)
      expect(isOn('Отмена бронирования')).toBe(false)
      expect(prefsPut).toHaveBeenCalledWith({ categories: { bookings: false } })
    })

    it('the Школы row toggles the schools category through the proxy (FE-67)', async () => {
      mount()
      await flush()

      switchByRow('События школ').click()
      await flush()

      expect(isOn('События школ')).toBe(false)
      expect(prefsPut).toHaveBeenCalledWith({ categories: { schools: false } })
    })

    // FE-127: the category is `schools` on the read side too. Both keys in one
    // answer -> `schools` decides; the former key is never read (owner: a mute
    // stored under it is not carried over).
    it.each([
      [{ schools: false }, false],
      [{ schools: true, curator_groups: false }, true],
      [{ schools: false, curator_groups: true }, false],
    ] as const)('FE-127: the Школы row reads %o -> on=%s', async (cats, on) => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        categories: { ...FACADE.categories, ...cats },
      })
      mount()
      await flush()

      expect(isOn('События школ')).toBe(on)
    })

    it('reverts the toggle and toasts when the save FAILS', async () => {
      prefsPut.mockRejectedValueOnce(new Error('500'))
      mount()
      await flush()
      expect(isOn('Напоминание')).toBe(true) // default on

      switchByRow('Напоминание').click()
      await flush()

      // Optimistic flip is rolled back to the accepted value; the user is
      // told, rather than left looking at a state the server refused.
      expect(isOn('Напоминание')).toBe(true)
      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить настройку')
    })

    it('reverts BOTH bookings rows together when their save fails', async () => {
      prefsPut.mockRejectedValueOnce(new Error('500'))
      mount()
      await flush()

      switchByRow('Новое бронирование').click()
      await flush()

      expect(isOn('Новое бронирование')).toBe(true)
      expect(isOn('Отмена бронирования')).toBe(true)
      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить настройку')
    })

    // H-R2 (3.6): the two formerly-silent catches now surface.
    it('toasts when the initial prefs LOAD fails (was a silent console.warn)', async () => {
      prefsGet.mockRejectedValueOnce(new Error('500'))
      mount()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить настройки уведомлений')
    })

    it('toasts when the schedule SAVE fails (was a silent console.warn)', async () => {
      prefsPut.mockRejectedValueOnce(new Error('500'))
      mount()
      await flush()

      dayBtn('ПН').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить расписание')
    })

    it('happy path shows NO toasts -- load and schedule save both succeed', async () => {
      mount()
      await flush()

      dayBtn('ПН').click()
      await flush()

      expect(prefsPut).toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('toggles (.vue:111-158) -- representative rows, both directions', () => {
    it('toggling one row does not affect a sibling row with its OWN category (msg_* are independent)', async () => {
      mount()
      await flush()

      switchByRow('Ответы в ваших обращениях').click() // msg_participants
      await flush()

      expect(isOn('Ответы в ваших обращениях')).toBe(false)
      expect(isOn('Сообщения учеников')).toBe(true) // msg_support, untouched
      expect(isOn('Новое бронирование')).toBe(true) // unrelated group, untouched
    })

    // P-2 (H-T2-UI): the RECEIVER side of the msg.* axis (comms
    // notifier.py:214-232) -- a master receives students' chat messages as
    // msg.support_message -> category msg_support. The label must SAY so,
    // and flipping that label must WRITE that category: wording and wiring
    // asserted together, so neither can silently flip back to the old
    // inverted pair of labels ("From participants" / "From support")
    // without going red.
    it('P-2: the msg_support row is worded «сообщения учеников» AND writes msg_support', async () => {
      mount()
      await flush()

      const row = switchByRow('Сообщения учеников')
      expect(row.getAttribute('aria-label')?.toLowerCase()).toContain('учеников')

      row.click()
      await flush()

      expect(prefsPut).toHaveBeenCalledWith({ categories: { msg_support: false } })
    })

    it("P-2 twin: the msg_participants row is worded as one's OWN threads AND writes msg_participants", async () => {
      mount()
      await flush()

      switchByRow('Ответы в ваших обращениях').click()
      await flush()

      expect(prefsPut).toHaveBeenCalledWith({ categories: { msg_participants: false } })
    })
  })

  // ===========================================================================
  describe('schedule days (VDayPicker)', () => {
    // FE-76: comms 2.0.0 made an unticked day TOTAL silence (owner decision
    // 2026-09-16: "a ticked day is when messages come, not when they DON'T"),
    // so the default is all seven days -- a master who never opened this
    // screen must not silently lose the weekend a Mon-Fri default would mute.
    it('default: ALL SEVEN days on, weekend included', async () => {
      mount()
      await flush()

      expect(dayOn('ПН')).toBe(true)
      expect(dayOn('ВТ')).toBe(true)
      expect(dayOn('СР')).toBe(true)
      expect(dayOn('ЧТ')).toBe(true)
      expect(dayOn('ПТ')).toBe(true)
      expect(dayOn('СБ')).toBe(true)
      expect(dayOn('ВС')).toBe(true)
    })

    // FE-76 §2: the checkbox meaning changed under the user -- the card now
    // says so. Wording and wiring asserted together so neither silently
    // reverts.
    it('FE-76: the day card carries the hint -- an unticked day is silence all day', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.mn-days-hint')?.textContent?.trim()).toBe(
        'Отмеченные дни — когда уведомления приходят. Если день не отмечен, в этот день не придёт ничего — круглые сутки, независимо от выставленного времени.',
      )
    })

    it('removing and re-adding a day both persist the FULL schedule', async () => {
      mount()
      await flush()

      dayBtn('ВС').click() // remove Sunday
      await flush()

      expect(dayOn('ВС')).toBe(false)
      // T1: every day change persists the FULL schedule through the proxy.
      expect(prefsPut).toHaveBeenLastCalledWith({
        schedule: {
          from: '08:00',
          to: '22:00',
          days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
        },
      })

      dayBtn('ВС').click() // re-add it
      await flush()

      expect(dayOn('ВС')).toBe(true)
      expect(prefsPut).toHaveBeenLastCalledWith({
        schedule: {
          from: '08:00',
          to: '22:00',
          days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        },
      })
    })

    // FE-76 regression (the "saved one day -> reopened the screen -> save"
    // check): the seven-day default is only for a MISSING schedule -- a saved
    // one-day schedule renders as-is and a re-save must not resurrect the
    // other six days over it (the wholesale `if (prefs.schedule)` replace).
    it('a SAVED one-day schedule renders as-is; the default does not resurrect the other six', async () => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        schedule: { from: '09:00', to: '21:00', days: ['mon'] },
      })
      mount()
      await flush()

      expect(dayOn('ПН')).toBe(true)
      expect(dayOn('ВТ')).toBe(false)
      expect(dayOn('СР')).toBe(false)
      expect(dayOn('ЧТ')).toBe(false)
      expect(dayOn('ПТ')).toBe(false)
      expect(dayOn('СБ')).toBe(false)
      expect(dayOn('ВС')).toBe(false)

      dayBtn('ВТ').click()
      await flush()

      expect(prefsPut).toHaveBeenLastCalledWith({
        schedule: { from: '09:00', to: '21:00', days: ['mon', 'tue'] },
      })
    })

    // FE-76 post-ship check №5: unchecking ALL days clears the schedule --
    // days:[] reaches the proxy, which turns it into schedule:null
    // (notifications flow without time limits).
    it('unchecking ALL seven days persists days: [] (the schedule-clearing path)', async () => {
      mount()
      await flush()

      // A flush between clicks: same-tick clicks would read the not-yet-
      // re-rendered prop and toggle from the stale day set (test-harness
      // artifact -- real taps are separate tasks, see the file banner).
      for (const label of ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС']) {
        dayBtn(label).click()
        await flush()
      }

      expect(dayOn('ПН')).toBe(false)
      expect(dayOn('ВС')).toBe(false)
      expect(prefsPut).toHaveBeenLastCalledWith({
        schedule: { from: '08:00', to: '22:00', days: [] },
      })
    })
  })

  // ===========================================================================
  describe('FE-76 §3.1 -- from == to is a 400 delivery_window_empty, shown AT the time row', () => {
    // The wheel cannot dial a specific time in happy-dom (banner above), so
    // an equal from/to pair arrives from the SERVER: a schedule the screen
    // re-loads. Any later change (a day tick) re-sends it and eats the 400.
    const windowConflict = () =>
      new ApiResponseError(
        400,
        'Delivery window start and end must differ',
        'delivery_window_empty',
      )

    function timeErrorRow(): Element | null {
      return host?.querySelector('.v-field-error') ?? null
    }

    it('the rejection shows the catalog phrase at the TIME row, not the generic toast', async () => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        schedule: { from: '09:00', to: '09:00', days: ['mon'] },
      })
      prefsPut.mockRejectedValueOnce(windowConflict())
      mount()
      await flush()

      expect(fromField().textContent?.trim()).toBe('09:00') // the equal pair loaded
      expect(timeErrorRow()?.classList.contains('v-field-error--open')).toBe(false) // quiet before
      expect(fromField().getAttribute('aria-invalid')).toBeNull()

      dayBtn('ВТ').click()
      await flush()

      expect(timeErrorRow()?.querySelector('.v-field-error__text')?.textContent?.trim()).toBe(
        'Время начала и окончания доставки не могут совпадать',
      )
      expect(timeErrorRow()?.classList.contains('v-field-error--open')).toBe(true)
      // Bound to BOTH time fields, not floating over the form.
      expect(fromField().getAttribute('aria-describedby')).toBe('err-sched-time')
      expect(toField().getAttribute('aria-describedby')).toBe('err-sched-time')
      // FE-556: aria-invalid draws the red rim of a field drawn as a button.
      expect(fromField().getAttribute('aria-invalid')).toBe('true')
      expect(toField().getAttribute('aria-invalid')).toBe('true')
      expect(toastError).not.toHaveBeenCalled() // NOT the generic schedule toast
    })

    it('the row clears on the next (successful) save attempt', async () => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        schedule: { from: '09:00', to: '09:00', days: ['mon'] },
      })
      prefsPut.mockRejectedValueOnce(windowConflict())
      mount()
      await flush()

      dayBtn('ВТ').click()
      await flush()
      expect(timeErrorRow()?.classList.contains('v-field-error--open')).toBe(true)

      // The standing prefsPut resolves (set in beforeEach) -> the row closes.
      dayBtn('СР').click()
      await flush()

      expect(timeErrorRow()?.classList.contains('v-field-error--open')).toBe(false)
      expect(fromField().getAttribute('aria-describedby')).toBeNull()
      expect(fromField().getAttribute('aria-invalid')).toBeNull()
    })
  })

  // ===========================================================================
  describe('time picker (.vue:172-180, TimePickerSheet -- see banner for the wheel limitation)', () => {
    // FE-556: .velo-field-trigger draws the ring on focus, and a tap gives a button none by itself.
    it.each(['from', 'to'] as const)(
      'the «%s» time field wears the field ring and takes focus when pressed',
      async (edge) => {
        mount()
        await flush()
        const field = edge === 'from' ? fromField() : toField()

        expect(field.classList.contains('velo-field-trigger')).toBe(true)
        field.click()
        expect(document.activeElement).toBe(field)
      },
    )

    it('the fields show the current schedule.from/to by default', async () => {
      mount()
      await flush()

      expect(fromField().textContent?.trim()).toBe('08:00')
      expect(toField().textContent?.trim()).toBe('22:00')
    })

    it('opening the "from" field opens the REAL teleported sheet; Save commits back to "from" and closes it', async () => {
      mount()
      await flush()

      expect(liveSheet()).toBeNull()
      fromField().click()
      await flush()

      expect(liveSheet()).not.toBeNull()
      sheetSaveBtn()?.click()
      await flush()

      expect(liveSheet()).toBeNull() // closed
    })

    // FE-76 §4: to "00:00" ("keep sending until midnight") is VALID on comms 2.0.0
    // (the proxy maps it to end-of-day before the from/to check) -- the screen
    // must load and re-send it untouched, never "correct" or reject it locally.
    it('to: "00:00" loads as-is and re-sends as-is (valid on comms 2.0.0)', async () => {
      prefsGet.mockResolvedValueOnce({
        ...structuredClone(FACADE),
        schedule: { from: '21:00', to: '00:00', days: ['mon'] },
      })
      mount()
      await flush()

      expect(toField().textContent?.trim()).toBe('00:00')

      dayBtn('ВТ').click()
      await flush()

      expect(prefsPut).toHaveBeenLastCalledWith({
        schedule: { from: '21:00', to: '00:00', days: ['mon', 'tue'] },
      })
    })
  })
})

// The screen's defaults are not the master's schedule, and a schedule write replaces it whole.
describe('MasterNotificationsView -- an unread schedule is never written (FE-528)', () => {
  it('after a failed read nothing writes the schedule, while a category switch stays live (FE-258)', async () => {
    prefsGet.mockRejectedValueOnce(new Error('502'))
    mount()
    await flush()

    await tryScheduleEdits()

    expect(prefsPut).not.toHaveBeenCalled()
    expect(retryButton()).not.toBeNull()

    switchByRow('Напоминание').click()
    await flush()
    expect(prefsPut.mock.calls).toEqual([[{ categories: { reminders: false } }]])
  })

  it('nothing writes the schedule before the read answers', async () => {
    prefsGet.mockReturnValueOnce(new Promise(() => {}))
    mount()
    await flush()

    await tryScheduleEdits()

    expect(prefsPut).not.toHaveBeenCalled()
    expect(host?.querySelector('.v-loader')).not.toBeNull()
  })

  it('Retry shows a loader, then the saved schedule, and an edit saves that one', async () => {
    let answer: (prefs: unknown) => void = () => {}
    prefsGet.mockRejectedValueOnce(new Error('502'))
    prefsGet.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    mount()
    await flush()

    retryButton()?.click()
    await flush()

    // The retry is a read in flight as well: no second Retry, nothing to write.
    expect(host?.querySelector('.v-loader')).not.toBeNull()
    expect(retryButton()).toBeNull()

    answer({
      ...structuredClone(FACADE),
      schedule: { from: '09:00', to: '21:00', days: ['mon'] },
    })
    await flush()

    expect(fromField().textContent?.trim()).toBe('09:00')
    expect(toField().textContent?.trim()).toBe('21:00')
    dayBtn('ВТ').click()
    await flush()
    expect(prefsPut.mock.calls).toEqual([
      [{ schedule: { from: '09:00', to: '21:00', days: ['mon', 'tue'] } }],
    ])
  })
})

// The switches stay live around a read (FE-258), so a read and a write can answer in any order.
describe('MasterNotificationsView -- a switch pressed around a read (FE-528)', () => {
  it.each(['before', 'after'] as const)(
    'a press made while Retry reads stays, when the write answers %s the read',
    async (order) => {
      const read = held()
      const write = held()
      prefsGet.mockRejectedValueOnce(new Error('502'))
      prefsGet.mockReturnValueOnce(read.promise)
      prefsPut.mockReturnValueOnce(write.promise)
      mount()
      await flush()
      retryButton()?.click()
      await flush()

      switchByRow('Напоминание').click()
      await flush()
      if (order === 'before') write.answer(structuredClone(FACADE))
      await flush()
      // Served before the write reached the server: the read still says "on".
      read.answer(withReminders(true))
      await flush()
      expect(isOn('Напоминание')).toBe(false)

      write.answer(structuredClone(FACADE))
      await flush()
      expect(isOn('Напоминание')).toBe(false)
    },
  )

  it('a rejected write returns the switch to what Retry read, not to the default', async () => {
    const write = held()
    prefsGet.mockRejectedValueOnce(new Error('502'))
    prefsGet.mockResolvedValueOnce(withReminders(false))
    prefsPut.mockReturnValueOnce(write.promise)
    mount()
    await flush()
    switchByRow('Напоминание').click()
    await flush()

    retryButton()?.click()
    await flush()
    write.reject(new Error('500'))
    await flush()

    expect(isOn('Напоминание')).toBe(false)
  })

  it('a write accepted before Retry does not hide what Retry reads', async () => {
    prefsGet.mockRejectedValueOnce(new Error('502'))
    prefsGet.mockResolvedValueOnce(withReminders(true))
    mount()
    await flush()
    switchByRow('Напоминание').click()
    await flush()
    expect(isOn('Напоминание')).toBe(false)

    // Switched back on elsewhere in the meantime.
    retryButton()?.click()
    await flush()

    expect(isOn('Напоминание')).toBe(true)
  })
})

// Two writes of one category sent together can be taken or answered in either order.
describe('MasterNotificationsView -- the writes of one category go in turn (FE-528)', () => {
  it.each(['accepted', 'refused'] as const)(
    'the second press is written after the first is %s, and stays on screen',
    async (outcome) => {
      const first = held()
      prefsPut.mockReturnValueOnce(first.promise) // any later write is answered at once
      mount()
      await flush()
      switchByRow('Новое бронирование').click()
      await flush()
      switchByRow('Отмена бронирования').click() // the same category, behind the other row
      await flush()
      switchByRow('Напоминание').click() // another category does not wait
      await flush()

      expect(isOn('Новое бронирование')).toBe(true)
      expect(prefsPut.mock.calls).toEqual([
        [{ categories: { bookings: false } }],
        [{ categories: { reminders: false } }],
      ])

      if (outcome === 'accepted') first.answer(structuredClone(FACADE))
      else first.reject(new Error('500'))
      await flush()

      expect(prefsPut.mock.calls[2]).toEqual([{ categories: { bookings: true } }])
      expect(isOn('Новое бронирование')).toBe(true)
    },
  )

  it('a refused second write returns the switch to what the first one saved', async () => {
    const first = held()
    const second = held()
    prefsPut.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    mount()
    await flush()
    switchByRow('Напоминание').click()
    await flush()
    expect(isOn('Напоминание')).toBe(false)
    expect(isOn('Сообщения учеников')).toBe(true) // the write is the reminders' own
    switchByRow('Напоминание').click()
    await flush()
    expect(isOn('Напоминание')).toBe(true)

    first.answer(structuredClone(FACADE))
    await flush()
    second.reject(new Error('500'))
    await flush()

    expect(isOn('Напоминание')).toBe(false)
  })

  it('keeps the turn when the screen is left and opened again', async () => {
    const first = held()
    prefsPut.mockReturnValueOnce(first.promise)
    mount()
    await flush()
    switchByRow('Напоминание').click() // off
    await flush()
    switchByRow('Напоминание').click() // on, waiting
    await flush()
    unmountOnly()
    mount()
    await flush()

    switchByRow('Напоминание').click() // this screen shows "on": off is the last press
    await flush()
    expect(prefsPut).toHaveBeenCalledTimes(1)

    first.answer(structuredClone(FACADE))
    await flush()
    expect(prefsPut.mock.calls).toEqual(
      [false, true, false].map((reminders) => [{ categories: { reminders } }]),
    )
  })

  it('drops a waiting write when the session ends, and the next account does not wait for it', async () => {
    const first = held()
    prefsPut.mockReturnValueOnce(first.promise)
    mount()
    await flush()
    switchByRow('Напоминание').click() // off, in flight
    await flush()
    switchByRow('Напоминание').click() // on, waiting
    await flush()

    notifySessionEnd('logout')
    unmountOnly()
    mount()
    await flush()
    expect(prefsGet).toHaveBeenCalledTimes(2) // its read does not wait either
    switchByRow('Напоминание').click() // the next account: off
    await flush()
    expect(prefsPut).toHaveBeenCalledTimes(2) // sent while the old write is still in flight
    first.answer(structuredClone(FACADE))
    await flush()

    expect(prefsPut.mock.calls).toEqual(
      [false, false].map((reminders) => [{ categories: { reminders } }]),
    )
  })

  it('sends no read for a screen that was left while it waited for the queue', async () => {
    const first = held()
    prefsPut.mockReturnValueOnce(first.promise)
    mount()
    await flush()
    switchByRow('Напоминание').click()
    await flush()
    unmountOnly()
    mount()
    await flush()
    unmountOnly()

    first.answer(structuredClone(FACADE))
    await flush()

    expect(prefsGet).toHaveBeenCalledTimes(1) // the first screen's own
  })

  // Review of PR #519: a read sent between the two writes of a double press is answered with the
  // older one, and the new screen knows nothing of the newer.
  it('a reopened screen reads after the queued writes, so it shows what the server holds', async () => {
    // A slow server: it takes the requests in the order they were sent, each as it answers it.
    let reminders = true
    const unanswered: (() => void)[] = []
    const later = (handle: () => unknown): Promise<unknown> => {
      const request = held()
      unanswered.push(() => request.answer(handle()))
      return request.promise
    }
    const answerNext = async (): Promise<void> => {
      unanswered.shift()?.()
      await flush()
    }
    prefsGet.mockImplementation(() => later(() => withReminders(reminders)))
    prefsPut.mockImplementation((patch: { categories: { reminders: boolean } }) =>
      later(() => (reminders = patch.categories.reminders)),
    )
    mount()
    await flush()
    await answerNext() // the first screen's read
    switchByRow('Напоминание').click() // off
    await flush()
    switchByRow('Напоминание').click() // on again, waiting for the first write
    await flush()
    unmountOnly()

    mount() // before either write is answered
    await flush()
    await answerNext() // the first write
    await answerNext()
    await answerNext()

    expect(unanswered).toHaveLength(0)
    expect(reminders).toBe(true)
    expect(isOn('Напоминание')).toBe(true)
  })
})

describe('MasterNotificationsView -- the language', () => {
  it('follows a change of the language while the screen is open', async () => {
    mount()
    await flush()
    try {
      await setLocale('en')
      await flush()

      expect(isOn('Student messages')).toBe(true)
      expect(host?.textContent).toContain('New booking')
    } finally {
      await setLocale('ru')
    }
  })
})

describe('MasterNotificationsView -- the outside channels (FE-286)', () => {
  const channelSwitch = (name: 'email' | 'telegram') =>
    host?.querySelector<HTMLButtonElement>(`[data-testid="channel-${name}"]`) ?? null
  const channelsBlock = () => host?.querySelector('[data-testid="notification-channels"]') ?? null

  it('draws the channels the read named between the categories and the schedule', async () => {
    prefsGet.mockResolvedValue({
      ...structuredClone(FACADE),
      channels: { email: true, telegram: false },
    })
    mount()
    await flush()

    expect(channelSwitch('email')?.getAttribute('aria-checked')).toBe('true')
    expect(channelSwitch('telegram')?.getAttribute('aria-checked')).toBe('false')

    const block = channelsBlock()
    const sections = Array.from(host?.querySelectorAll('.mn-section, .notification-channels') ?? [])
    const at = sections.indexOf(block as Element)
    expect(at).toBeGreaterThan(0)
    // The category groups come before it, the delivery hours after.
    expect(sections[at - 1]?.classList.contains('mn-section')).toBe(true)
    expect(sections[at + 1]?.querySelector('.mn-sched')).not.toBeNull()
  })

  it('draws nothing for the channels when the read named none or did not carry them', async () => {
    prefsGet.mockResolvedValueOnce({ ...structuredClone(FACADE), channels: {} })
    mount()
    await flush()
    expect(channelsBlock()).toBeNull()
    unmountOnly()

    prefsGet.mockResolvedValueOnce(structuredClone(FACADE))
    mount()
    await flush()
    expect(isOn('Напоминание')).toBe(true)
    expect(channelsBlock()).toBeNull()
  })

  it('draws no channel switch after a failed read, while the category defaults stay', async () => {
    prefsGet.mockRejectedValueOnce(new Error('comms down'))
    mount()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось загрузить настройки уведомлений')
    expect(channelsBlock()).toBeNull()
    expect(isOn('Напоминание')).toBe(true)
  })

  it('a press writes the channel only; the delivery hours and the categories are not sent', async () => {
    prefsGet.mockResolvedValue({
      ...structuredClone(FACADE),
      channels: { email: true, telegram: true },
      schedule: { from: '09:00', to: '21:00', days: ['mon'] },
    })
    mount()
    await flush()

    channelSwitch('telegram')?.click()
    await flush()

    expect(prefsPut).toHaveBeenCalledTimes(1)
    expect(prefsPut).toHaveBeenCalledWith({ channels: { telegram: false } })
    expect(channelSwitch('telegram')?.getAttribute('aria-checked')).toBe('false')
  })
})

// FE-467: a notification button opens the app on this screen, with nothing behind it.
it.each([
  ['nothing behind it, leads home', null, 'home'],
  ['a screen behind it, goes there', { back: '/x' }, 'back'],
] as const)('back: %s', async (_what, state, goes) => {
  window.history.replaceState(state, '')
  mount()
  await flush()
  back.mockClear()
  replace.mockClear()

  document.querySelector<HTMLButtonElement>('.v-back')?.click()

  expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
  expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
  window.history.replaceState(null, '')
})
