// =============================================================================
// VELO Frontend -- PracticeRosterCard tests (FE-358)
// =============================================================================
//
// The card over a roster as the practice answer sends it: what a row says
// (client, outcome, billable mark, who corrected it and why, when it was
// cancelled, also before any outcome), which columns and controls exist, the filter by the billable mark,
// and the correction window with its refund warning (only with the payments
// option) and refusals. Where the card sits
// and what follows a correction (the practice is read again) is the screen's
// (ConsolePracticeDetailView.test.ts); a role that only views the practices is
// consolePracticeCardDemo.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount as vtuMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import PracticeRosterCard from '@/components/console/content/PracticeRosterCard.vue'
import OutcomeCorrectionModal from '@/components/console/content/OutcomeCorrectionModal.vue'
import * as adminApi from '@/api/admin'
import { ApiResponseError } from '@/api/client'
import type { AdminRosterEntry, CorrectOutcomeResponse } from '@/api/types'

vi.mock('@/api/admin')

// The window width classes (composables/useConsoleWidth.ts): happy-dom is
// 1024 px wide, so the test sets them. Default: the wide layout.
const width = vi.hoisted(() => ({ narrow: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow), medium: ref(false) }) }
})

// The instance options (utils/console/options.ts): payments on unless a test says.
const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/utils/console/options', () => ({ consoleHasPayments: () => options.payments }))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function entry(overrides: Partial<AdminRosterEntry>): AdminRosterEntry {
  return {
    booking_id: 'b_1',
    user_id: 'u_1',
    name: 'Участник',
    avatar_url: null,
    status: 'attended',
    outcome: 'attended',
    outcome_decided_by: 'system',
    outcome_reason: null,
    billable: true,
    segment: 'b2c',
    company_name: null,
    cancelled_at: null,
    telegram_username: null,
    ...overrides,
  }
}

/** A booking nobody has decided yet has none of the outcome's facts (BE-339). */
const UNDECIDED = {
  outcome: null,
  outcome_decided_by: null,
  billable: null,
  segment: null,
} as const

const ROSTER: AdminRosterEntry[] = [
  entry({ booking_id: 'b_att', user_id: 'u_att', name: 'Ксения Морозова' }),
  entry({
    booking_id: 'b_late',
    user_id: 'u_late',
    name: 'Павел Волков',
    status: 'cancelled',
    outcome: 'late_cancel',
    segment: 'b2b',
    company_name: 'Северный ветер',
    cancelled_at: '2026-03-02T04:00:00Z',
  }),
  entry({
    booking_id: 'b_free',
    user_id: 'u_free',
    name: 'Роман Акулов',
    status: 'cancelled',
    outcome: 'not_billable',
    billable: false,
    cancelled_at: '2026-02-28T07:00:00Z',
  }),
  entry({
    booking_id: 'b_no',
    user_id: 'u_no',
    name: 'Никита Белов',
    status: 'no_show',
    outcome: 'no_show',
  }),
  // Its session is not decided yet: the system decides, not the administrator.
  entry({
    booking_id: 'b_open',
    user_id: 'u_open',
    name: 'Юлия Титова',
    status: 'confirmed',
    outcome: null,
    outcome_decided_by: null,
    billable: null,
    segment: null,
  }),
]

const ANSWER: CorrectOutcomeResponse = {
  booking_id: 'b_late',
  outcome: 'attended',
  decided_by: 'admin',
  reason: 'Пришёл',
}

let wrapper: VueWrapper | null = null
let host: HTMLElement | null = null

// The name of a kind is the screen's (it reads the catalog): here a code is marked, so a
// test sees the card use the function and not the code it was given.
const kindName = (value: string): string => `kind:${value}`

async function mount(
  roster: AdminRosterEntry[] = ROSTER,
  { companyEvent = false } = {},
): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(PracticeRosterCard, {
    attachTo: host,
    props: { roster, kindName, timezone: 'Europe/Moscow', companyEvent },
    global: { plugins: [createTestI18n(), pinia, [PiniaColada, coladaOptions]] },
  })
  await flush()
}

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function words(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}
function tableRows(): string[][] {
  return Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map((row) =>
    Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => {
      const copy = cell.cloneNode(true) as HTMLElement
      copy.querySelectorAll('.v-avatar').forEach((avatar) => avatar.remove())
      // The lines of a stacked cell have no space between them in the markup.
      const lines = copy.querySelectorAll('.roster__stack > *, .roster__who > *')
      return lines.length ? Array.from(lines).map(words).join(' | ') : words(copy)
    }),
  )
}
/** The participants on screen, top to bottom. */
function names(): string[] {
  return Array.from(host?.querySelectorAll('.roster__name') ?? []).map(words)
}
async function narrowBy(label: string): Promise<void> {
  const tab = Array.from(host?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []).find(
    (el) => words(el) === label,
  )
  if (!tab) throw new Error(`no filter ${label}`)
  tab.click()
  await flush()
}
function headers(): string[] {
  return Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map(words)
}
// A closed teleported window leaks in happy-dom: the newest one is on screen,
// and the page under an open window is inert.
function dialog(): HTMLElement {
  const found = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).pop()
  if (!found) throw new Error('no dialog')
  return found
}
function isDialogOpen(): boolean {
  return host?.hasAttribute('inert') ?? false
}
function shownErrors(): string[] {
  return Array.from(
    dialog().querySelectorAll('.v-field-error:not([aria-hidden]) .v-field-error__text'),
  ).map(words)
}
function button(label: string, root: ParentNode | null = host): HTMLButtonElement {
  const found = Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => (b.getAttribute('aria-label') ?? words(b)) === label,
  )
  if (!found) throw new Error(`no button ${label}`)
  return found
}
async function press(label: string, root: ParentNode | null = host): Promise<void> {
  button(label, root).click()
  await flush()
}
const editButtons = () =>
  Array.from(host?.querySelectorAll('button[aria-label^="Исправить итог"]') ?? [])
const openRow = (name: string) => press(`Исправить итог: ${name}`)
const save = () => press('Сохранить', dialog())
async function pick(value: string): Promise<void> {
  const select = dialog().querySelector('select')
  if (!select) throw new Error('no outcome field')
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await flush()
}
function reasonField(): HTMLTextAreaElement {
  const field = dialog().querySelector('textarea')
  if (!field) throw new Error('no reason field')
  return field
}
async function type(text: string): Promise<void> {
  reasonField().value = text
  reasonField().dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}
function asking(): boolean {
  return document.body.textContent?.includes('Сбросить изменения?') ?? false
}

beforeEach(() => {
  // The roster below is dated 2026, and a date carries its year only when it
  // is not the current one.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
  width.narrow = false
  options.payments = true
  vi.mocked(adminApi.correctBookingOutcome).mockReset().mockResolvedValue(ANSWER)
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  wrapper?.unmount()
  host?.remove()
  wrapper = null
  host = null
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('PracticeRosterCard', () => {
  it('shows each booking with its client, outcome and cancellation, cancelled bookings too', async () => {
    await mount()

    expect(headers()).toEqual(['Участник', 'Клиент', 'Итог сессии', 'Отмена', ''])
    expect(tableRows().map((cells) => cells.slice(0, 4))).toEqual([
      ['Ксения Морозова', 'Частный | B2C', 'Проведена | Оплачивается', '—'],
      ['Павел Волков', 'Северный ветер | B2B', 'Поздняя отмена | Оплачивается', '2 марта, 07:00'],
      // Not charged for: the outcome says so itself.
      ['Роман Акулов', 'Частный | B2C', 'Не оплачивается', '28 февраля, 10:00'],
      ['Никита Белов', 'Частный | B2C', 'Неявка | Оплачивается', '—'],
      // Not decided yet: its status stands where the outcome will.
      ['Юлия Титова', '—', 'Записан | Итога ещё нет', '—'],
    ])
  })

  it('marks no booking the answer has no billable mark for (an event for a company)', async () => {
    await mount([entry({ billable: null, segment: 'b2b' })], { companyEvent: true })

    expect(tableRows()[0]?.[2]).toBe('Проведена')
    expect(host?.querySelector('[data-testid="outcome-billable"]')).toBeNull()
  })

  it('names a company the answer no longer names as a company', async () => {
    await mount([entry({ segment: 'b2b', company_name: null })])

    expect(tableRows()[0]?.[1]).toBe('Компания | B2B')
  })

  it('shows the Telegram name under the person, on a practice with outcomes and without', async () => {
    await mount([entry({ telegram_username: 'ksenia_m' })])
    expect(tableRows()[0]?.[0]).toBe('Участник | @ksenia_m')
    wrapper?.unmount()
    host?.remove()

    await mount([entry({ ...UNDECIDED, telegram_username: 'ksenia_m' })])
    expect(tableRows()[0]?.[0]).toBe('Участник | @ksenia_m')
  })

  it('folds the cancellation under the outcome where the menu is folded', async () => {
    width.narrow = true
    await mount()

    expect(headers()).toEqual(['Участник', 'Клиент', 'Итог сессии', ''])
    expect(tableRows()[1]?.[2]).toBe('Поздняя отмена | Оплачивается | Отмена: 2 марта, 07:00')
    // Nothing was cancelled there: no line.
    expect(tableRows()[0]?.[2]).toBe('Проведена | Оплачивается')
  })

  it('tells an outcome an administrator corrected, with the reason; the system’s own says nothing', async () => {
    await mount([
      entry({
        booking_id: 'b_1',
        outcome_decided_by: 'admin',
        outcome_reason: 'Был, но без камеры',
      }),
      // The backend requires a reason; a row without one must still read.
      entry({ booking_id: 'b_2', name: 'Роман Акулов', outcome_decided_by: 'admin' }),
      entry({ booking_id: 'b_3', name: 'Юлия Титова' }),
    ])

    expect(tableRows().map((cells) => cells[2])).toEqual([
      'Проведена | Оплачивается | Исправлено администратором: Был, но без камеры',
      'Проведена | Оплачивается | Исправлено администратором',
      'Проведена | Оплачивается',
    ])
    expect(host?.querySelectorAll('[data-testid="outcome-override"]')).toHaveLength(2)
  })

  it('shows an outcome it has no word for as it came, and still lets it be corrected', async () => {
    await mount([entry({ outcome: 'refund_pending' })])

    expect(tableRows()[0]?.[2]).toBe('refund_pending | Оплачивается')
    await openRow('Участник')
    // The window starts from the first outcome it offers; the reason is still asked.
    expect(dialog().querySelector('select')?.value).toBe('attended')
  })

  it('lists two bookings of one person as two rows', async () => {
    await mount([
      entry({
        booking_id: 'b_old',
        user_id: 'u_same',
        status: 'cancelled',
        outcome: 'not_billable',
        billable: false,
      }),
      entry({ booking_id: 'b_new', user_id: 'u_same' }),
    ])

    expect(tableRows().map((cells) => cells[2])).toEqual([
      'Не оплачивается',
      'Проведена | Оплачивается',
    ])
  })

  it('has no outcome column and no button while no outcome is decided', async () => {
    await mount(
      ROSTER.map((e) => ({ ...e, ...UNDECIDED, company_name: null, status: 'confirmed' })),
    )

    expect(headers()).toEqual(['Участник', 'Статус'])
    expect(editButtons()).toEqual([])
  })

  // FE-271: before any outcome the status says when a booking was cancelled.
  it('tells when a booking was cancelled under its status while no outcome is decided', async () => {
    await mount([
      entry({ ...UNDECIDED, booking_id: 'b_live', status: 'confirmed' }),
      entry({
        ...UNDECIDED,
        booking_id: 'b_gone',
        name: 'Павел Волков',
        status: 'cancelled',
        cancelled_at: '2026-03-02T04:00:00Z',
      }),
    ])

    expect(headers()).toEqual(['Участник', 'Статус'])
    expect(tableRows().map((cells) => cells[1])).toEqual([
      'Записан',
      'Отменена | Отмена: 2 марта, 07:00',
    ])
  })

  it('reads an answer that has no outcome fields at all as having none', async () => {
    const old = ROSTER.slice(0, 2).map((e) => {
      const { outcome, outcome_decided_by, outcome_reason, ...rest } = e
      void [outcome, outcome_decided_by, outcome_reason]
      return rest as unknown as AdminRosterEntry
    })

    await mount(old)

    expect(headers()).toEqual(['Участник', 'Статус'])
  })

  it('offers the correction only for a booking that has an outcome', async () => {
    await mount()

    expect(editButtons().map((el) => el.getAttribute('aria-label'))).toEqual([
      'Исправить итог: Ксения Морозова',
      'Исправить итог: Павел Волков',
      'Исправить итог: Роман Акулов',
      'Исправить итог: Никита Белов',
    ])
  })

  it('names the service kind an outcome snapshotted under that outcome, with a note that it is one (FE-396)', async () => {
    await mount([
      entry({ booking_id: 'b_kind', name: 'Ксения Морозова', outcome_service_kind: 'webinar' }),
      entry({ booking_id: 'b_bare', name: 'Павел Волков' }),
    ])

    expect(tableRows().map((cells) => cells[2])).toEqual([
      'Проведена | Оплачивается | Вид услуги на момент итога: kind:webinar',
      'Проведена | Оплачивается',
    ])
    expect(words(host?.querySelector('[data-testid="roster-snapshot-note"]'))).toContain(
      'записан на момент итога сессии',
    )
  })

  it('has no kind line and no note where no outcome carries a kind', async () => {
    await mount()

    expect(host?.querySelector('[data-testid="roster-service-kind"]')).toBeNull()
    expect(host?.querySelector('[data-testid="roster-snapshot-note"]')).toBeNull()
  })

  it('shows an empty practice as empty', async () => {
    await mount([])

    expect(host?.textContent).toContain('Пока никто не записался')
    expect(headers()).toEqual(['Участник', 'Статус'])
  })

  describe('the filter by the billable mark', () => {
    const everyone = [
      'Ксения Морозова',
      'Павел Волков',
      'Роман Акулов',
      'Никита Белов',
      'Юлия Титова',
    ]

    it('narrows to the charged or the uncharged sessions; an undecided one is in neither', async () => {
      await mount()
      expect(names()).toEqual(everyone)

      await narrowBy('Оплачиваемые')
      expect(names()).toEqual(['Ксения Морозова', 'Павел Волков', 'Никита Белов'])

      await narrowBy('Не оплачиваются')
      expect(names()).toEqual(['Роман Акулов'])

      await narrowBy('Все')
      expect(names()).toEqual(everyone)
    })

    it('says that nobody has the mark, not that nobody booked', async () => {
      await mount([entry({})])
      await narrowBy('Не оплачиваются')

      expect(host?.textContent).toContain('С таким признаком никого нет')
      expect(host?.textContent).not.toContain('Пока никто не записался')
    })

    it('is not offered before any outcome', async () => {
      await mount([entry(UNDECIDED)])

      expect(host?.querySelector('[role="tablist"]')).toBeNull()
    })

    it('is not offered on an event for a company, and narrows nothing there', async () => {
      await mount()
      await narrowBy('Не оплачиваются')

      // The server says the practice is an event now: its bookings carry no mark.
      await wrapper?.setProps({
        companyEvent: true,
        roster: ROSTER.map((e) => ({ ...e, billable: null })),
      })
      await flush()

      expect(host?.querySelector('[role="tablist"]')).toBeNull()
      expect(names()).toEqual(everyone)
    })
  })

  describe('correcting an outcome', () => {
    const warning = () => dialog().querySelector('[data-testid="outcome-refund-warning"]')

    it('warns that "not billable" returns a private person’s money, before it is saved', async () => {
      await mount()
      await openRow('Павел Волков')
      // A company paid: nothing of the person's moves.
      await pick('not_billable')
      expect(warning()).toBeNull()
      await press('Отмена', dialog())
      await press('Сбросить', dialog())

      await openRow('Ксения Морозова')
      expect(warning()).toBeNull()
      await pick('no_show')
      expect(warning()).toBeNull()
      await pick('not_billable')
      expect(words(warning())).toContain('деньги вернутся на его баланс')
    })

    it('says nothing of a balance on an instance without payments', async () => {
      options.payments = false
      await mount()
      await openRow('Ксения Морозова')
      await pick('not_billable')

      expect(warning()).toBeNull()
      // The correction itself is offered as ever.
      expect(button('Сохранить', dialog()).disabled).toBe(false)
    })

    it('does not warn over a session that is not billable already', async () => {
      await mount()
      await openRow('Роман Акулов')

      expect(dialog().querySelector('select')?.value).toBe('not_billable')
      expect(warning()).toBeNull()
    })

    it.each([
      ['outcome_money_refunded', 'Деньги по этой записи уже вернулись участнику'],
      ['refund_exceeds_available', 'не хватает доступного баланса. Итог не изменён'],
      ['something_new', 'Не удалось исправить итог'],
    ])('tells the refusal %s in words and keeps the window', async (code, said) => {
      vi.mocked(adminApi.correctBookingOutcome).mockRejectedValue(
        new ApiResponseError(409, 'English detail of the backend', code),
      )
      await mount()
      await openRow('Павел Волков')
      await pick('attended')
      await type('Пришёл')
      await save()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError.mock.calls[0]?.[0]).toContain(said)
      expect(isDialogOpen()).toBe(true)
    })

    it('asks for another outcome and for a reason before anything is sent', async () => {
      await mount()
      await openRow('Павел Волков')
      expect(words(dialog())).toContain('Павел Волков')
      expect(dialog().querySelector('select')?.value).toBe('late_cancel')
      expect(Array.from(dialog().querySelectorAll('option'), (o) => o.value)).toEqual([
        'attended',
        'late_cancel',
        'no_show',
        'not_billable',
      ])

      await type('   ')
      await save()
      expect(shownErrors()).toEqual(['Выберите другой итог', 'Укажите причину'])

      // Each complaint goes as soon as its field changes.
      await pick('attended')
      expect(shownErrors()).toEqual(['Укажите причину'])
      await type('Пришёл')
      expect(shownErrors()).toEqual([])
      expect(adminApi.correctBookingOutcome).not.toHaveBeenCalled()
    })

    it('sends the new outcome with the trimmed reason for the booking, then closes and says so', async () => {
      await mount()
      await openRow('Павел Волков')
      await pick('attended')
      await type('  Пришёл под другим именем  ')
      await save()

      expect(adminApi.correctBookingOutcome).toHaveBeenCalledWith('b_late', {
        outcome: 'attended',
        reason: 'Пришёл под другим именем',
      })
      expect(toastSuccess).toHaveBeenCalledWith('Итог исправлен')
      expect(isDialogOpen()).toBe(false)
    })

    it('a refused correction is told and keeps the window with what was typed', async () => {
      // 409: the system has not decided the outcome (a stale roster); the
      // backend's own text is English and is never shown.
      vi.mocked(adminApi.correctBookingOutcome).mockRejectedValue(
        new ApiResponseError(409, 'This booking has no outcome yet', 'outcome_not_decided'),
      )
      await mount()
      await openRow('Павел Волков')
      await pick('attended')
      await type('Пришёл')
      await save()

      expect(toastError).toHaveBeenCalledWith('Система ещё не поставила итог этой записи')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(isDialogOpen()).toBe(true)
      expect(reasonField().value).toBe('Пришёл')

      // And it can be sent again.
      vi.mocked(adminApi.correctBookingOutcome).mockResolvedValue(ANSWER)
      await save()
      expect(adminApi.correctBookingOutcome).toHaveBeenCalledTimes(2)
      expect(isDialogOpen()).toBe(false)
    })

    it('waits for the answer: sends once, and the window cannot be left meanwhile', async () => {
      let answer!: (value: CorrectOutcomeResponse) => void
      vi.mocked(adminApi.correctBookingOutcome).mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
      await mount()
      await openRow('Павел Волков')
      await pick('attended')
      await type('Пришёл')
      await save()

      // A second submit can still arrive before the repaint.
      wrapper
        ?.findComponent(OutcomeCorrectionModal)
        .vm.$emit('submit', { outcome: 'attended', reason: 'Пришёл' })
      await flush()
      expect(adminApi.correctBookingOutcome).toHaveBeenCalledTimes(1)

      // Neither the cancel button nor Escape closes it, and neither asks.
      expect(button('Отмена', dialog()).disabled).toBe(true)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flush()
      expect(asking()).toBe(false)
      expect(isDialogOpen()).toBe(true)

      answer(ANSWER)
      await flush()
      expect(isDialogOpen()).toBe(false)
      expect(toastSuccess).toHaveBeenCalledTimes(1)
    })

    it('leaving with an edit asks first; the next opening starts from the booking as it stands', async () => {
      await mount()
      await openRow('Павел Волков')
      await pick('no_show')

      await press('Отмена', dialog())
      expect(asking()).toBe(true)
      await press('Сбросить', dialog())
      expect(isDialogOpen()).toBe(false)

      await openRow('Павел Волков')
      expect(dialog().querySelector('select')?.value).toBe('late_cancel')
      expect(reasonField().value).toBe('')

      // Nothing changed: leaving does not ask.
      await press('Отмена', dialog())
      expect(isDialogOpen()).toBe(false)
      expect(adminApi.correctBookingOutcome).not.toHaveBeenCalled()
    })
  })
})
