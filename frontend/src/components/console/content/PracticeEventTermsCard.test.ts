// =============================================================================
// VELO Frontend -- PracticeEventTermsCard tests (FE-388)
// =============================================================================
//
// The terms of an event for a company: when the card exists, what a save sends,
// what a refusal of the server looks like, and what a background refetch does to
// a field. Which practices the screen mounts the card for is
// ConsolePracticeDetailView.test.ts. The seam mocked is @/api/financeEvents.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount as vtuMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import PracticeEventTermsCard from '@/components/console/content/PracticeEventTermsCard.vue'
import * as eventsApi from '@/api/financeEvents'
import { ApiResponseError } from '@/api/client'
import type { EventTermsResponse } from '@/api/types'

vi.mock('@/api/financeEvents')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

// The modules the role may change.
let managed: string[]
vi.mock('@/composables/console/useConsoleAccess', () => ({
  useConsoleAccess: () => ({ manages: (key: string) => managed.includes(key) }),
}))

// What the server holds: a write changes it, a read answers it.
let stored: EventTermsResponse

function terms(over: Partial<EventTermsResponse> = {}): EventTermsResponse {
  return {
    practice_id: 'p_1',
    company_id: 'c_1',
    price_cents: 20_000_00,
    rate_cents: 6_000_00,
    currency: 'PLN',
    ...over,
  }
}

let wrapper: VueWrapper | null = null
let host: HTMLElement | null = null

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(PracticeEventTermsCard, {
    attachTo: host,
    props: { practiceId: 'p_1' },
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
function find<T extends Element = HTMLElement>(selector: string): T | null {
  return host?.querySelector<T>(selector) ?? null
}
function get<T extends Element = HTMLElement>(selector: string): T {
  const found = find<T>(selector)
  if (!found) throw new Error(`no ${selector}`)
  return found
}
const card = () => find('[data-testid="event-terms"]')
const input = (field: 'price' | 'rate') =>
  get<HTMLInputElement>(`input[data-testid="event-${field}"], [data-testid="event-${field}"] input`)
const values = () => [input('price').value, input('rate').value]
const saveButton = () => get<HTMLButtonElement>('[data-testid="event-save"]')
const errors = () =>
  Array.from(
    host?.querySelectorAll('.v-field-error:not([aria-hidden]) .v-field-error__text') ?? [],
  ).map(words)

async function type(field: 'price' | 'rate', value: string): Promise<void> {
  const el = input(field)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}
async function save(): Promise<void> {
  saveButton().click()
  await flush()
}
// The enter key submits the form whatever the button says.
async function submitForm(): Promise<void> {
  get('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}
async function refocus(): Promise<void> {
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
}

beforeEach(() => {
  managed = ['finance', 'practices']
  stored = terms()
  vi.mocked(eventsApi.getEventTerms)
    .mockReset()
    .mockImplementation(async () => stored)
  vi.mocked(eventsApi.setEventTerms)
    .mockReset()
    .mockImplementation(async (_id, body) => {
      stored = { ...stored, ...body } as EventTermsResponse
      return stored
    })
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  host?.remove()
  wrapper = null
  host = null
})

describe('PracticeEventTermsCard', () => {
  it('shows the agreed price and rate of the practice, with nothing to save yet', async () => {
    await mount()

    expect(eventsApi.getEventTerms).toHaveBeenCalledExactlyOnceWith('p_1')
    expect(values()).toEqual(['20000', '6000'])
    expect(saveButton().disabled).toBe(true)
  })

  it('leaves the fields empty for terms not agreed yet', async () => {
    stored = terms({ price_cents: null, rate_cents: null })
    await mount()

    expect(values()).toEqual(['', ''])
  })

  it('is not there for a practice that is not an event for a company', async () => {
    stored = terms({ company_id: null, price_cents: null, rate_cents: null })
    await mount()

    expect(card()).toBeNull()
  })

  it('is not there while the first answer is on its way', async () => {
    vi.mocked(eventsApi.getEventTerms).mockReturnValue(new Promise(() => {}))
    await mount()

    expect(host?.querySelector('[data-testid]')).toBeNull()
  })

  it('offers a retry when the terms cannot be read', async () => {
    vi.mocked(eventsApi.getEventTerms).mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(find('[data-testid="event-terms-error"]')).not.toBeNull()

    get<HTMLButtonElement>('[data-testid="event-terms-error"] button').click()
    await flush()

    expect(values()).toEqual(['20000', '6000'])
  })

  describe('saving', () => {
    it.each([
      ['price', '25000', { price_cents: 25_000_00 }],
      ['price', '', { price_cents: null }],
      ['price', '0', { price_cents: 0 }],
      ['rate', '7000,50', { rate_cents: 7_000_50 }],
      ['rate', '', { rate_cents: null }],
    ] as const)('sends only the changed %s typed as "%s"', async (field, text, body) => {
      await mount()
      await type(field, text)

      await save()

      expect(eventsApi.setEventTerms).toHaveBeenCalledExactlyOnceWith('p_1', body)
      expect(toastSuccess).toHaveBeenCalledWith('Условия мероприятия сохранены')
      expect(saveButton().disabled).toBe(true)
    })

    it('sends both when both changed, and shows the answer', async () => {
      await mount()
      await type('price', '25000.00')
      await type('rate', '7000')

      await save()

      expect(eventsApi.setEventTerms).toHaveBeenCalledExactlyOnceWith('p_1', {
        price_cents: 25_000_00,
        rate_cents: 7_000_00,
      })
      expect(values()).toEqual(['25000', '7000'])
    })

    it('keeps the saved amounts when the read after the save fails', async () => {
      await mount()
      vi.mocked(eventsApi.getEventTerms).mockRejectedValue(new Error('offline'))
      await type('price', '25000')

      await save()

      expect(values()).toEqual(['25000', '6000'])
    })

    it('sends nothing for the same amount written another way', async () => {
      await mount()
      await type('price', '20000.00')

      await save()

      expect(eventsApi.setEventTerms).not.toHaveBeenCalled()
      expect(input('price').value).toBe('20000')
    })

    it.each([
      // Typed with a thousands mark: kept as typed, never cut to "1,00".
      ['1,000.50', 'Сумма не меньше нуля, не более двух знаков после запятой'],
      ['10000001', 'Не больше'],
    ])('keeps "%s" in the field with the reason and sends nothing', async (text, reason) => {
      await mount()
      await type('rate', text)

      await save()

      expect(eventsApi.setEventTerms).not.toHaveBeenCalled()
      expect(errors().join(' ')).toContain(reason)
      expect(input('rate').value).toBe(text)
    })

    it.each(['price', 'rate'] as const)(
      'keeps a minus, an "e" and letters out of the %s (FE-550)',
      async (field) => {
        await mount()
        const stored = input(field).value

        for (const refused of ['-5', '1e3', 'abc']) {
          await type(field, refused)
          expect(input(field).value).toBe(stored)
        }
        expect(saveButton().disabled).toBe(true)
      },
    )

    it('goes on following the server after a refused key (FE-550)', async () => {
      await mount()
      await type('price', '20000-')

      stored = terms({ price_cents: 31_000_00 })
      await refocus()

      expect(input('price').value).toBe('31000')
    })

    it('sends once while the first save is in flight', async () => {
      vi.mocked(eventsApi.setEventTerms).mockReturnValue(new Promise(() => {}))
      await mount()
      await type('price', '25000')

      await submitForm()
      await submitForm()

      expect(eventsApi.setEventTerms).toHaveBeenCalledTimes(1)
      expect(saveButton().disabled).toBe(true)
    })

    it('says at the price why a price inside an issued period cannot change', async () => {
      vi.mocked(eventsApi.setEventTerms).mockRejectedValue(
        new ApiResponseError(409, 'closed', 'price_period_closed'),
      )
      await mount()
      await type('price', '25000')

      await save()

      expect(errors()).toEqual([
        'Не сохранено: счёт за этот период выставлен. Снимите отметку, чтобы изменить цену.',
      ])
      expect(input('price').value).toBe('25000')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('says a practice stopped being a company event and drops the card', async () => {
      vi.mocked(eventsApi.setEventTerms).mockImplementation(async () => {
        stored = terms({ company_id: null })
        throw new ApiResponseError(409, 'not an event', 'not_a_company_event')
      })
      await mount()
      await type('price', '25000')

      await save()

      expect(toastError).toHaveBeenCalledWith('Это больше не мероприятие для компании')
      expect(card()).toBeNull()
    })

    it('says another failure and keeps what was typed', async () => {
      vi.mocked(eventsApi.setEventTerms).mockRejectedValue(new Error('offline'))
      await mount()
      await type('price', '25000')

      await save()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(input('price').value).toBe('25000')
      expect(saveButton().disabled).toBe(false)
    })
  })

  describe('a background refetch', () => {
    it('brings new amounts to the untouched field and leaves the typed one', async () => {
      await mount()
      await type('price', '25000')
      stored = terms({ price_cents: 21_000_00, rate_cents: 6_500_00 })

      await refocus()

      expect(values()).toEqual(['25000', '6500'])
    })

    it('that fails keeps the amounts and says so once', async () => {
      await mount()
      vi.mocked(eventsApi.getEventTerms).mockRejectedValue(new Error('offline'))

      await refocus()

      expect(values()).toEqual(['20000', '6000'])
      expect(toastError).toHaveBeenCalledTimes(1)
    })
  })

  it.each([[['finance']], [['practices']]])(
    'only reads the terms for a role that manages %j alone',
    async (modules) => {
      managed = modules
      stored = terms({ rate_cents: null })
      await mount()

      expect(find('form')).toBeNull()
      expect(words(get('[data-testid="event-price"]'))).toBe('20 000 zł')
      expect(words(get('[data-testid="event-rate"]'))).toBe('не задана')
    },
  )
})
