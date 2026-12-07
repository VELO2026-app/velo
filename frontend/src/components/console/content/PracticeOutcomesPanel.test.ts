// =============================================================================
// VELO Frontend -- PracticeOutcomesPanel tests (FE-358)
// =============================================================================
//
// The panel over ready outcomes: what a row says, the billing filter, the
// medium layout and the correction window. When it is mounted at all and what
// follows a correction is the screen's (ConsolePracticeDetailView.test.ts).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount as vtuMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import PracticeOutcomesPanel from '@/components/console/content/PracticeOutcomesPanel.vue'
import OutcomeCorrectionModal from '@/components/console/content/OutcomeCorrectionModal.vue'
import * as outcomesApi from '@/api/practiceOutcomes'
import type { PracticeOutcomeEntry, PracticeOutcomes } from '@/api/practiceOutcomes'

vi.mock('@/api/practiceOutcomes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/practiceOutcomes')>()),
  setPracticeOutcome: vi.fn(),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function entry(overrides: Partial<PracticeOutcomeEntry>): PracticeOutcomeEntry {
  return {
    booking_id: 'b_1',
    user_id: 'u_1',
    name: 'Участник',
    username: null,
    avatar_url: null,
    segment: 'b2c',
    company_name: null,
    outcome: 'attended',
    billable: true,
    cancel_notice_minutes: null,
    override: null,
    ...overrides,
  }
}

const ROSTER: PracticeOutcomeEntry[] = [
  entry({ booking_id: 'b_att', name: 'Ксения Морозова', username: 'ksenia_m' }),
  entry({
    booking_id: 'b_late',
    name: 'Павел Волков',
    segment: 'b2b',
    company_name: 'Северный ветер',
    outcome: 'late_cancel',
    cancel_notice_minutes: 190,
  }),
  // A company booking whose company name did not come.
  entry({
    booking_id: 'b_free',
    name: 'Роман Акулов',
    segment: 'b2b',
    outcome: 'cancelled_in_time',
    billable: false,
    cancel_notice_minutes: 2880,
  }),
  entry({
    booking_id: 'b_soon',
    name: 'Юлия Титова',
    outcome: 'late_cancel',
    cancel_notice_minutes: 45,
  }),
  entry({
    booking_id: 'b_hours',
    name: 'Никита Белов',
    outcome: 'no_show',
    cancel_notice_minutes: 2879,
  }),
]

function outcomes(roster: PracticeOutcomeEntry[] = ROSTER): PracticeOutcomes {
  return {
    roster,
    // Not what the rows add up to: the panel shows the counts as they come.
    outcome_counts: {
      attended: 11,
      late_cancel: 2,
      no_show: 1,
      cancelled_in_time: 3,
      billable: 14,
    },
    late_cancel_threshold_hours: 24,
  }
}

let wrapper: VueWrapper | null = null
let host: HTMLElement | null = null

async function mount(data: PracticeOutcomes = outcomes()): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(PracticeOutcomesPanel, {
    attachTo: host,
    props: { practiceId: 'p_1', timezone: 'Europe/Moscow', outcomes: data },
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
      const lines = copy.querySelectorAll('.person-cell__text > *, .outcomes__stack > *')
      return lines.length ? Array.from(lines).map(words).join(' | ') : words(copy)
    }),
  )
}
function names(): string[] {
  return tableRows().map((cells) => cells[0]?.split(' | ')[0] ?? '')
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
  vi.mocked(outcomesApi.setPracticeOutcome).mockReset().mockResolvedValue(entry({}))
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

describe('PracticeOutcomesPanel', () => {
  it('shows the counts as sent and each booking: client, outcome with the notice, billing', async () => {
    await mount()

    expect(Array.from(host?.querySelectorAll('.console-stat') ?? []).map(words)).toEqual([
      'Был11',
      'Поздняя отмена2',
      'Не пришёл1',
      'Отменил вовремя3',
      'Оплачиваемых14',
    ])
    expect(headers()).toEqual(['Участник', 'Клиент', 'Итог', 'К оплате', ''])
    expect(tableRows().map((cells) => cells.slice(0, 4))).toEqual([
      ['Ксения Морозова | @ksenia_m', 'Частный | B2C', 'Был', 'Да'],
      ['Павел Волков', 'Северный ветер | B2B', 'Поздняя отмена | за 3 ч до начала', 'Да'],
      ['Роман Акулов', 'Компания | B2B', 'Отменил | за 2 дн. до начала', 'Нет'],
      ['Юлия Титова', 'Частный | B2C', 'Поздняя отмена | за 45 мин до начала', 'Да'],
      ['Никита Белов', 'Частный | B2C', 'Не пришёл | за 47 ч до начала', 'Да'],
    ])
  })

  it('shows who corrected an outcome, when and why', async () => {
    await mount(
      outcomes([
        entry({
          override: {
            by_name: 'Анна Админ',
            at: '2026-03-02T09:00:00Z',
            reason: 'Был, но без камеры',
          },
        }),
      ]),
    )

    expect(words(host?.querySelector('[data-testid="outcome-override"]'))).toBe(
      'Исправлено (Анна Админ, 2 марта, 12:00): Был, но без камеры',
    )
  })

  it('the filter keeps the billable or the free bookings, and says when none are left', async () => {
    await mount()

    await press('Не оплачиваются')
    expect(names()).toEqual(['Роман Акулов'])

    await press('Оплачиваемые')
    expect(names()).toEqual(['Ксения Морозова', 'Павел Волков', 'Юлия Титова', 'Никита Белов'])

    await press('Все')
    expect(names()).toHaveLength(5)

    await wrapper?.setProps({ outcomes: outcomes(ROSTER.slice(0, 1)) })
    await press('Не оплачиваются')
    expect(host?.textContent).toContain('С таким признаком никого нет')
  })

  describe('correcting an outcome', () => {
    it('asks for another outcome and for a reason before anything is sent', async () => {
      await mount()
      await openRow('Павел Волков')
      expect(words(dialog())).toContain('Павел Волков')
      expect(dialog().querySelector('select')?.value).toBe('late_cancel')

      await type('   ')
      await save()
      expect(shownErrors()).toEqual(['Выберите другой итог', 'Укажите причину'])

      // Each complaint goes as soon as its field changes.
      await pick('attended')
      expect(shownErrors()).toEqual(['Укажите причину'])
      await type('Пришёл')
      expect(shownErrors()).toEqual([])
      expect(outcomesApi.setPracticeOutcome).not.toHaveBeenCalled()
    })

    it('sends the new outcome with the trimmed reason, then closes and says so', async () => {
      await mount()
      await openRow('Павел Волков')
      await pick('attended')
      await type('  Пришёл под другим именем  ')
      await save()

      expect(outcomesApi.setPracticeOutcome).toHaveBeenCalledWith('p_1', 'b_late', {
        outcome: 'attended',
        reason: 'Пришёл под другим именем',
      })
      expect(toastSuccess).toHaveBeenCalledWith('Итог исправлен')
      expect(isDialogOpen()).toBe(false)
    })

    it('a refused correction is told and keeps the window with what was typed', async () => {
      vi.mocked(outcomesApi.setPracticeOutcome).mockRejectedValue(new Error('down'))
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
      vi.mocked(outcomesApi.setPracticeOutcome).mockResolvedValue(entry({}))
      await save()
      expect(outcomesApi.setPracticeOutcome).toHaveBeenCalledTimes(2)
      expect(isDialogOpen()).toBe(false)
    })

    it('sends once while the first send runs, and closing then does not close a row opened later', async () => {
      let answer!: (value: PracticeOutcomeEntry) => void
      vi.mocked(outcomesApi.setPracticeOutcome).mockImplementation(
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

      // The button is off, but a submit can still arrive before the repaint.
      const modal = wrapper?.findComponent(OutcomeCorrectionModal)
      modal?.vm.$emit('submit', { outcome: 'attended', reason: 'Пришёл' })
      await flush()
      expect(outcomesApi.setPracticeOutcome).toHaveBeenCalledTimes(1)

      // The window closes without a question while the request runs.
      await press('Отмена', dialog())
      expect(asking()).toBe(false)
      expect(isDialogOpen()).toBe(false)
      await openRow('Роман Акулов')

      answer(entry({}))
      await flush()
      expect(isDialogOpen()).toBe(true)
      expect(words(dialog())).toContain('Роман Акулов')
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
      expect(outcomesApi.setPracticeOutcome).not.toHaveBeenCalled()
    })
  })
})
