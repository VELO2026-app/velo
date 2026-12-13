// =============================================================================
// VELO Frontend -- PracticeRosterCard tests (FE-358)
// =============================================================================
//
// The card over a roster as the practice answer sends it: what a row says
// (booking status, outcome, who corrected it and why), when the outcome column
// and the correction button exist, and the correction window. Where the card
// sits and what follows a correction (the practice is read again) is the
// screen's (ConsolePracticeDetailView.test.ts); a role that only views the
// practices is consolePracticeCardDemo.test.ts.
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

const ROSTER: AdminRosterEntry[] = [
  entry({ booking_id: 'b_att', user_id: 'u_att', name: 'Ксения Морозова' }),
  entry({
    booking_id: 'b_late',
    user_id: 'u_late',
    name: 'Павел Волков',
    status: 'cancelled',
    outcome: 'late_cancel',
  }),
  entry({
    booking_id: 'b_free',
    user_id: 'u_free',
    name: 'Роман Акулов',
    status: 'cancelled',
    outcome: 'not_billable',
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

async function mount(roster: AdminRosterEntry[] = ROSTER): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(PracticeRosterCard, {
    attachTo: host,
    props: { roster, kindName },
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
      const lines = copy.querySelectorAll('.roster__stack > *')
      return lines.length ? Array.from(lines).map(words).join(' | ') : words(copy)
    }),
  )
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
  vi.mocked(adminApi.correctBookingOutcome).mockReset().mockResolvedValue(ANSWER)
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  host?.remove()
  wrapper = null
  host = null
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('PracticeRosterCard', () => {
  it('shows each booking with its status and the outcome of its session, cancelled bookings too', async () => {
    await mount()

    expect(headers()).toEqual(['Участник', 'Статус', 'Итог сессии', ''])
    expect(tableRows().map((cells) => cells.slice(0, 3))).toEqual([
      ['Ксения Морозова', 'Был', 'Проведена'],
      ['Павел Волков', 'Отменена', 'Поздняя отмена'],
      ['Роман Акулов', 'Отменена', 'Не оплачивается'],
      ['Никита Белов', 'Не пришёл', 'Неявка'],
      ['Юлия Титова', 'Записан', '—'],
    ])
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
      'Проведена | Исправлено администратором: Был, но без камеры',
      'Проведена | Исправлено администратором',
      'Проведена',
    ])
    expect(host?.querySelectorAll('[data-testid="outcome-override"]')).toHaveLength(2)
  })

  it('shows an outcome it has no word for as it came, and still lets it be corrected', async () => {
    await mount([entry({ outcome: 'refund_pending' })])

    expect(tableRows()[0]?.[2]).toBe('refund_pending')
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
      }),
      entry({ booking_id: 'b_new', user_id: 'u_same' }),
    ])

    expect(tableRows().map((cells) => cells.slice(1, 3))).toEqual([
      ['Отменена', 'Не оплачивается'],
      ['Был', 'Проведена'],
    ])
  })

  it('has no outcome column and no button while no outcome is decided', async () => {
    await mount(
      ROSTER.map((e) => ({ ...e, outcome: null, outcome_decided_by: null, status: 'confirmed' })),
    )

    expect(headers()).toEqual(['Участник', 'Статус'])
    expect(editButtons()).toEqual([])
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

    expect(tableRows()).toEqual([
      ['Ксения Морозова', 'Был', 'Проведена | Вид услуги на момент итога: kind:webinar', ''],
      ['Павел Волков', 'Был', 'Проведена', ''],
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

  describe('correcting an outcome', () => {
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

      expect(toastError).toHaveBeenCalledWith('Не удалось исправить итог')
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
