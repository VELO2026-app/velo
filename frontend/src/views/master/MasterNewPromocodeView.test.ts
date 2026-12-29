// =============================================================================
// VELO Frontend -- MasterNewPromocodeView Screen Tests (T8, PROMPT №432)
// =============================================================================
//
// The form that mints a master promo code. Money: the master absorbs the
// discount out of their own revenue (generated.ts:427), so a percent that
// reaches the API as the wrong number, or a validity window off by a day, is a
// real loss on every redemption.
//
// PATTERN B (local-ref/reactive): `form` is a reactive() and `creating` a ref;
// the seams are @/api/promos (createPromo) and @/api/settings (the discounts the
// instance allows, FE-436). No store; Pinia and Colada for that one query.
//
// THE DATE SHEET IS DRIVEN FOR REAL, NOT STUBBED (velo-idiom §2). DatePickerSheet
// renders inside VBottomSheet, which is `Teleport to="body"`
// (VBottomSheet.vue:18) -- so its DOM is queried from document.body, NOT from
// the mount root, or the test would conclude the picker never rendered (SC-07).
//
// TIME IS PINNED (vi.setSystemTime). todayLocalISO() (utils/format.ts:191-195)
// feeds the picker's :min from the wall clock, and DatePickerSheet opens on
// today's month when the field is empty (DatePickerSheet.vue:138-145). Without a
// frozen instant the calendar under test would be a different month every run.
//
// TIMEZONE: deliberately NOT pinned. FE-78.3: valid_until is anchored to
// UTC end-of-the-selected-day EXPLICITLY (`new Date('YYYY-MM-DDT23:59:59+00:00')`,
// MasterNewPromocodeView.vue) because the promo list renders it in UTC -- the
// old local parse drifted a full day for masters west of Greenwich. The sent
// instant is therefore IDENTICAL in every runner zone, and the tests assert
// the literal UTC ISO string.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import i18n from '@/locales'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterNewPromocodeView from '@/views/master/MasterNewPromocodeView.vue'
import * as promosApi from '@/api/promos'
import { getAppSettings } from '@/api/settings'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { ApiResponseError } from '@/api/client'
import type { CreateMasterPromoRequest, PromoResponse } from '@/api/types'

vi.mock('@/api/promos')
vi.mock('@/api/settings')

const push = vi.fn()
const back = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

// Frozen at 2026-07-20 midday UTC: far enough from either midnight that the
// local calendar date is 2026-07-20 in every realistic runner zone, so
// todayLocalISO() -- and therefore the picker's :min and opening month -- are
// the same everywhere.
const NOW = new Date('2026-07-20T12:00:00Z')

function created(overrides: Partial<PromoResponse> = {}): PromoResponse {
  return {
    id: 'p1',
    code: 'SUMMER',
    type: 'master',
    master_id: 'master_1',
    practice_id: null,
    discount_percent: 100,
    max_uses: null,
    used_count: 0,
    valid_from: '2026-07-20T00:00:00Z',
    valid_until: null,
    first_purchase_only: false,
    is_active: true,
    created_at: '2026-07-20T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(MasterNewPromocodeView)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
  await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

function typeCode(value: string): void {
  const input = host?.querySelector<HTMLInputElement>('input')
  if (!input) throw new Error('code input not rendered')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

function limitField(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('[data-testid="promo-limit"]') ?? null
}

function typeLimit(value: string): void {
  const input = limitField()
  if (!input) throw new Error('limit input not rendered')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

/** Drive the real teleported DatePickerSheet: open it, tap `day`, save. */
async function pickDay(day: number): Promise<void> {
  host?.querySelector<HTMLElement>('.new-promo__picker')?.click()
  await flush()

  // Teleported to body (VBottomSheet.vue:18) -- not under `host` (SC-07).
  const cell = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.dps__day')).find(
    (b) => !b.disabled && b.textContent?.trim() === String(day),
  )
  if (!cell) throw new Error(`day ${day} is not selectable in the open month`)
  cell.click()
  await flush()

  const save = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.v-sheet__save'))[0]
  if (!save) throw new Error('sheet save button not rendered')
  save.click()
  await flush()
}

/** The body the screen actually POSTed. */
function sentBody(): CreateMasterPromoRequest {
  const call = vi.mocked(promosApi.createPromo).mock.calls[0]
  if (!call) throw new Error('createPromo was never called')
  return call[0]
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  vi.mocked(promosApi.createPromo).mockReset().mockResolvedValue(created())
  vi.mocked(getAppSettings).mockReset().mockResolvedValue(APP_SETTINGS_START)
  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // MANDATORY, and the reason is nasty: a teleported bottom sheet that has been
  // CLOSED leaks past app.unmount(). VBottomSheet wraps its overlay in a
  // <Transition> (VBottomSheet.vue:19-20); when `open` flips to false, Vue holds
  // the leaving element pending a transitionend that happy-dom never fires, and
  // unmount does not reap it -- it stays parked directly on document.body.
  // The next test then finds the DEAD sheet FIRST in document order, clicks it,
  // and nothing happens: the picker silently no-ops and every downstream
  // assertion fails while the screen is perfectly fine. Verified: the first
  // sheet-using test in a file passes and every later one fails. (SC-07 covers
  // QUERYING teleported content; it does not cover reaping it. See the report.)
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())

  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('MasterNewPromocodeView', () => {
  describe('validation gates (nothing reaches the API)', () => {
    it('refuses an empty code', async () => {
      mount()
      await flush()

      button('Создать промокод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Введите код промокода')
      expect(promosApi.createPromo).not.toHaveBeenCalled()
    })

    it('refuses a whitespace-only code', async () => {
      // onCreate gates on form.code.trim() (MasterNewPromocodeView.vue:136) --
      // '   ' is not a usable promo code.
      mount()
      await flush()
      typeCode('   ')
      await flush()

      button('Создать промокод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Введите код промокода')
      expect(promosApi.createPromo).not.toHaveBeenCalled()
    })

    it('refuses a code with no end date', async () => {
      // A master promo with no expiry discounts the master's revenue forever.
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()

      button('Создать промокод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Укажите дату окончания действия')
      expect(promosApi.createPromo).not.toHaveBeenCalled()
    })
  })

  describe('the date picker', () => {
    it('opens on the current month and shows the picked day on the trigger', async () => {
      mount()
      await flush()

      await pickDay(25)

      // The picked day renders with the genitive July month name --
      // VELO_SHORT_MONTHS abbreviates only the months whose names are long
      // (utils/format.ts:103-116); June, July and May are spelled out.
      expect(text()).toContain('25 июля 2026')
      expect(text()).not.toContain('Выберите дату')
    })

    it('disables days before today -- a promo cannot expire in the past', async () => {
      // :min="todayISO" (MasterNewPromocodeView.vue:70) -> DatePickerSheet marks
      // earlier cells disabled (DatePickerSheet.vue:203).
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.new-promo__picker')?.click()
      await flush()

      const cells = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.dps__day'))
      const dayCell = (n: number) =>
        cells.find((b) => b.classList.contains('dps__day') && b.textContent?.trim() === String(n))

      // Frozen at 2026-07-20: the 19th is yesterday, the 21st is tomorrow.
      expect(dayCell(19)?.disabled).toBe(true)
      expect(dayCell(21)?.disabled).toBe(false)
      // Today itself stays selectable -- `ymd < min` is strict (DatePickerSheet.vue:203).
      expect(dayCell(20)?.disabled).toBe(false)
    })
  })

  describe('the POST body', () => {
    it('sends the trimmed code, the chosen percent and the limit', async () => {
      mount()
      await flush()
      typeCode('  SUMMER20  ')
      await flush()
      typeLimit('10')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      const body = sentBody()
      expect(body.code).toBe('SUMMER20')
      expect(body.max_uses).toBe(10)
    })

    it("sends discount_percent as a NUMBER, not the select's string", async () => {
      // The select's value is a string ('100'); onCreate coerces with
      // Number(). Shipping "100" to a backend
      // expecting an int is a 422 -- or worse, a silently mis-parsed discount.
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      const body = sentBody()
      expect(body.discount_percent).toBe(100)
    })

    it('an empty limit is sent as null, NOT as 0', async () => {
      // `form.limit ? Number(form.limit) : null` (MasterNewPromocodeView.vue:152).
      // Number('') is 0, and a max_uses of 0 would be a promo nobody can redeem.
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(sentBody().max_uses).toBeNull()
    })

    it('valid_until is the END of the selected day, anchored to UTC (FE-78.3)', async () => {
      // The list renders valid_until in UTC, so the chosen day must arrive as
      // UTC end-of-day -- a local parse drifted a full day west of Greenwich.
      // The literal is zone-stable now: the anchor is explicit.
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(sentBody().valid_until).toBe('2026-07-25T23:59:59.000Z')
    })
  })

  describe('the usage-limit clamp (B1, MasterNewPromocodeView.vue:125-130)', () => {
    it('clamps 0 up to 1', async () => {
      // The number spinner lets a master reach 0; a 0-use promo is dead on
      // arrival and the master would not know why.
      mount()
      await flush()
      typeLimit('0')
      await flush()

      expect(limitField()?.value).toBe('1')
    })

    it('keeps a minus, a fraction and an exponent out of the field (FE-550)', async () => {
      mount()
      await flush()
      typeLimit('5')
      await flush()

      for (const bad of ['-5', '1.5', '1e3']) {
        typeLimit(bad)
        await flush()
        expect(limitField()?.value).toBe('5')
      }
    })

    it('clamps AGAIN when the field is already at 1 -- the second clamp is the one that used to break', async () => {
      // REGRESSION GUARD (T8, second site of the PROMPT №432 defect, found and
      // fixed in №434). This one was live and NOTHING caught it: the tests above
      // only ever exercise the FIRST clamp, where form.limit genuinely changes
      // ('' -> '0' -> '1'), so the child re-renders and the DOM syncs.
      //
      // Type 0 when the field ALREADY holds '1' and form.limit goes '1' -> '0' ->
      // '1' -- unchanged across the render. VInput's modelValue never changed, so
      // Vue skipped the child entirely and the field kept showing «0» while the
      // state said 1. The master then submits max_uses: 1 while looking at a 0.
      // Fixed in VInput (onInput re-asserts); contract pinned in VInput.test.ts.
      mount()
      await flush()

      typeLimit('0')
      await flush()
      expect(limitField()?.value).toBe('1')

      typeLimit('0')
      await flush()
      expect(limitField()?.value).toBe('1')
    })

    it('the clamped value is what actually reaches the API', async () => {
      // The field and the POST body must agree. While the desync was live the
      // master could be looking at «0» and shipping max_uses: 1.
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      typeLimit('0')
      await flush()
      typeLimit('0')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(limitField()?.value).toBe('1')
      expect(sentBody().max_uses).toBe(1)
    })

    it('leaves an empty limit empty -- empty means unlimited, not 1', async () => {
      // The watch bails on '' (MasterNewPromocodeView.vue:128). Clamping empty to
      // 1 would silently cap every promo the master left blank at a single use.
      mount()
      await flush()
      typeLimit('5')
      await flush()
      typeLimit('')
      await flush()

      expect(limitField()?.value).toBe('')
    })

    it('leaves a valid limit alone', async () => {
      mount()
      await flush()
      typeLimit('25')
      await flush()

      expect(limitField()?.value).toBe('25')
    })
  })

  describe('submit outcome', () => {
    it('on success: toasts and returns to the list', async () => {
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Промокод создан')
      expect(push).toHaveBeenCalledWith({ name: 'master-promocodes' })
    })

    it('falls back to the generic message on an ApiResponseError (unmapped code) and STAYS on the form', async () => {
      // Navigating away on failure would strand the master with no promo and
      // no reason -- that part of the intent stands regardless of the text.
      // B8 (PROMPT №747): 'promo_code_taken' is not a real backend code --
      // unmapped, lands on the call site's own fallback (.vue:157).
      vi.mocked(promosApi.createPromo).mockRejectedValue(
        new ApiResponseError(409, 'Такой код уже существует', 'promo_code_taken'),
      )
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать промокод')
      expect(push).not.toHaveBeenCalled()
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(promosApi.createPromo).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать промокод')
      expect(push).not.toHaveBeenCalled()
    })

    it('does NOT create two promos when the button is clicked twice while in flight', async () => {
      // The `creating` re-entry guard (MasterNewPromocodeView.vue:135). A double
      // POST here is a duplicate-code 409 at best.
      let resolve!: (v: PromoResponse) => void
      vi.mocked(promosApi.createPromo).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mount()
      await flush()
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      button('Создать промокод')?.click()
      await nextTick()
      button('Создать промокод')?.click()
      await nextTick()

      expect(promosApi.createPromo).toHaveBeenCalledTimes(1)

      resolve(created())
      await flush()
    })
  })

  // FE-436: the discounts on offer are the instance's setting, not a list of the
  // app's own (it had 10, which the server refuses at its start values).
  describe('the discounts the instance allows', () => {
    const offered = (): string[] =>
      Array.from(host?.querySelectorAll<HTMLOptionElement>('select option') ?? [])
        .map((o) => o.value)
        .filter(Boolean)
    const picked = (): string => host?.querySelector('select')?.value ?? ''
    const allow = (discounts: number[]): void => {
      vi.mocked(getAppSettings).mockResolvedValue({
        ...APP_SETTINGS_START,
        promo_allowed_discounts: discounts,
      })
    }

    it('offers the start list until the answer, 100 picked', async () => {
      vi.mocked(getAppSettings).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(offered()).toEqual(['5', '25', '50', '75', '100'])
      expect(picked()).toBe('100')
    })

    it('keeps the start list when the request fails', async () => {
      vi.mocked(getAppSettings).mockRejectedValue(new Error('offline'))
      mount()
      await vi.waitFor(() => expect(getAppSettings).toHaveBeenCalled())
      await flush()

      expect(offered()).toEqual(['5', '25', '50', '75', '100'])
    })

    const choose = (percent: string): void => {
      const select = host?.querySelector('select')
      if (!select) throw new Error('no discount select')
      select.value = percent
      select.dispatchEvent(new Event('change'))
    }
    const discountError = (): string =>
      host?.querySelector('.v-select .v-field-error--open')?.textContent?.trim() ?? ''

    it('empties a picked discount the server takes away and waits for a new pick', async () => {
      let answer: (settings: typeof APP_SETTINGS_START) => void = () => {}
      vi.mocked(getAppSettings).mockReturnValue(new Promise((resolve) => (answer = resolve)))
      mount()
      await flush()
      choose('5')
      typeCode('SUMMER')
      await flush()
      await pickDay(25)

      answer({ ...APP_SETTINGS_START, promo_allowed_discounts: [10, 20, 30] })
      await vi.waitFor(() => expect(offered()).toEqual(['10', '20', '30']))
      await flush()

      expect(picked()).toBe('')
      expect(discountError()).toBe('Скидку 5% больше нельзя выбрать. Выберите другую.')
      button('Создать промокод')?.click()
      await flush()
      expect(promosApi.createPromo).not.toHaveBeenCalled()

      choose('20')
      await flush()
      expect(discountError()).toBe('')
      button('Создать промокод')?.click()
      await flush()
      expect(sentBody().discount_percent).toBe(20)
    })

    it("offers the server's list and sends a picked one of it", async () => {
      allow([15, 30])
      mount()
      await vi.waitFor(() => expect(offered()).toEqual(['15', '30']))
      // 100 is not allowed: the largest one opens the form.
      expect(picked()).toBe('30')

      choose('15')
      typeCode('SUMMER')
      await flush()
      await pickDay(25)
      button('Создать промокод')?.click()
      await flush()

      expect(sentBody().discount_percent).toBe(15)
    })
  })
})

describe('MasterNewPromocodeView: the date trigger (FE-556)', () => {
  // .velo-field-trigger draws the ring on focus, and a tap gives a button none by itself.
  it('wears the field ring and takes focus when pressed', () => {
    const trigger = mount().querySelector<HTMLButtonElement>('.new-promo__picker')

    expect(trigger?.classList.contains('velo-field-trigger')).toBe(true)
    trigger?.click()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('MasterNewPromocodeView: what the code field takes (FE-550)', () => {
  const code = (): HTMLInputElement => {
    const el = host?.querySelector<HTMLInputElement>('input')
    if (!el) throw new Error('code input not rendered')
    return el
  }

  it('stops at 50 characters and spares the code the keyboard help', async () => {
    mount()
    await flush()

    expect(code().maxLength).toBe(50)
    expect(code().getAttribute('autocomplete')).toBe('off')
    expect(code().getAttribute('autocapitalize')).toBe('characters')
    expect(code().getAttribute('autocorrect')).toBe('off')
    expect(code().getAttribute('spellcheck')).toBe('false')
  })

  // "a🙂" is two characters to the server and three UTF-16 units.
  it.each(['  ab  ', 'a🙂'])('does not send %j: under 3 characters, spaces off', async (short) => {
    // The word is the brand packages'.
    i18n.global.mergeLocaleMessage('ru', {
      masterScreens: { masterNewPromocode: { validation: { codeTooShort: 'min {min}' } } },
    })
    mount()
    await flush()

    typeCode(short)
    await flush()
    button('Создать')?.click()
    await flush()
    await flush()

    expect(promosApi.createPromo).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('min 3')
    const row = (): Element | null | undefined => host?.querySelector('.v-field-error--open')
    expect(row()?.textContent?.trim()).toBe('min 3')

    // The words stay while the code is still short, and go at three characters.
    typeCode('a')
    await flush()
    expect(row()?.textContent?.trim()).toBe('min 3')
    typeCode('abc')
    await flush()
    expect(row()).toBeNull()
  })
})
