// =============================================================================
// VELO Frontend -- ExternalActivityCreateView Screen Tests (FE-70 / BE-27)
// =============================================================================
//
// The hand-entry form for an activity that happened outside velo. Real Pinia
// + real diary store (PATTERN A: the store owns the submit contract), only
// the network seam (@/api/diary) and the toast are mocked. vue-router is
// partially mocked (useRouter/useRoute spies), the DiaryFeedView.test
// convention -- the router singleton import chain stays real underneath.
//
// TIME IS PINNED to 2026-07-20T14:00:00Z and the PROFILE timezone is
// 'America/New_York' (EDT, UTC-4 in July -- 10:00 local at NOW). Every clock
// in the screen must run in the PROFILE zone: the sheet-default "today
// 12:00" is 16:00Z -- the FUTURE -- while a browser/UTC reading of the same
// wall time is 12:00Z, comfortably past. The future-block test below can
// therefore ONLY pass through the profile-zone path; a UTC-naive
// implementation would let the submit through.
//
// The date/time fields are driven through their REAL sheets (DatePickerSheet
// / TimePickerSheet, teleported to body) -- not by poking component refs --
// so the tests also pin the open -> pick -> save wiring end to end. The TIME
// always takes the sheet's own 12:00 default: VWheel only emits on a real
// `scroll` event debounced 140ms (VWheel.vue:78-89), which happy-dom never
// produces -- the documented harness limit CreatePracticeView.test.ts
// already works around the same way. The tap, the save and the
// update:modelValue -> form wiring are still genuinely exercised.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { setInfiniteQueryData, useQueryCache } from '@pinia/colada'
import { keys } from '@/composables/queries/keys'
import ExternalActivityCreateView from '@/views/user/ExternalActivityCreateView.vue'
import { provideKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import UserShell from '@/views/shells/UserShell.vue'
import * as diaryApi from '@/api/diary'
import { ApiResponseError } from '@/api/client'

vi.mock('@/api/diary')

// The voice flag of the "Thoughts" field (TEXTAREA_VOICE_INPUT: the service is connected AND the
// instance turns `llm` on, FE-326/FE-342), mocked through this state. It defaults to on, as the
// build ships; one test turns it off to prove the field honours it.
const voiceGate = vi.hoisted(() => ({ on: true }))
vi.mock('@/utils/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/constants')>()
  return {
    ...actual,
    get TEXTAREA_VOICE_INPUT() {
      return voiceGate.on
    },
  }
})

// UserShell's Schools tab probe (i18n:tabs.schools, FE-88) reads /schools/mine for every
// account that mounts the shell; this fixture's visitor belongs to no school
// and must settle without touching the network.
const schoolsMock = vi.hoisted(() => ({
  getMySchools: vi.fn(),
  getSchools: vi.fn(),
}))
vi.mock('@/api/schools', () => schoolsMock)

const push = vi.fn()
const replace = vi.fn()
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push, replace, back: vi.fn() }),
    useRoute: () => ({
      name: 'user-diary-activity-new',
      path: '/user/diary/activity/new',
      fullPath: '/user/diary/activity/new',
      query: {},
      meta: {},
    }),
  }
})

const toastSuccess = vi.fn()
const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

// Getter over a mutable module-scope object (velo-idiom §5): the REAL auth
// store imports @/platform eagerly; this screen only reads user?.timezone.
const authState: { user: { timezone: string } | null } = {
  user: { timezone: 'America/New_York' },
}
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
    // the schools hub (the shell's Schools tab probe, i18n:tabs.schools) reads the store's
    // role_switch-derived surface; an empty list = never master-capable here.
    allowedRoles: [],
  }),
}))

const NOW = new Date('2026-07-20T14:00:00Z') // 10:00 America/New_York

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

/**
 * `withKeyboardSeam` mounts the view under the real keyboard field-scroll
 * provider -- the wiring App.vue does once at the root. Without it the seam
 * is the kit's no-op, which is what every other case wants.
 */
function mount(options: { withKeyboardSeam?: boolean } = {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  const root = options.withKeyboardSeam
    ? defineComponent({
        setup() {
          provideKeyboardFieldScroll()
          return () => h(ExternalActivityCreateView)
        },
      })
    : ExternalActivityCreateView
  app = createApp(root).use(createTestI18n())
  app.use(pinia)
  app.mount(host)
  return host
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

async function flush(): Promise<void> {
  // 12 ticks: the submit chain is POST -> diaryFeedChanged() (the feed's first
  // page reload) -> result -> toast/push; 6 left the toast
  // unflushed (measured), 12 keeps the same margin DiaryComposer.test uses.
  for (let i = 0; i < 12; i++) await nextTick()
}

function screenText(): string {
  return host?.textContent ?? ''
}

function picker(index: 0 | 1): HTMLButtonElement {
  const el = host?.querySelectorAll<HTMLButtonElement>('.ea__picker')[index]
  if (!el) throw new Error(`picker #${index} did not render`)
  return el
}

function chipButtons(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.ea__chips button') ?? [])
}

function chip(label: string): HTMLButtonElement {
  const el = chipButtons().find((b) => b.textContent?.trim() === label)
  if (!el) throw new Error(`chip «${label}» did not render`)
  return el
}

function customInput(): HTMLInputElement {
  const el = host?.querySelector<HTMLInputElement>('.ea__custom-input')
  if (!el) throw new Error('custom input did not render')
  return el
}

function commitBtn(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('.ea__custom-commit')
  if (!el) throw new Error('custom commit arrow did not render')
  return el
}

function saveBtn(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('.ea__save')
  if (!el) throw new Error('glass save pill did not render')
  return el
}

function backBtn(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('.v-back')
  if (!el) throw new Error('back button did not render')
  return el
}

function thoughtTextarea(): HTMLTextAreaElement {
  const el = host?.querySelector<HTMLTextAreaElement>('.ea__thoughts textarea')
  if (!el) throw new Error('thoughts textarea did not render')
  return el
}

// -- The unified mood scale (MoodSlider) inside the mood section (i18n:user.screens.externalActivityCreate.section.moodAfter) -----------------

function stateRange(): HTMLInputElement {
  const el = host?.querySelector<HTMLInputElement>('[data-field="state"] input[type="range"]')
  if (!el) throw new Error('the mood range did not render')
  return el
}

function faceCard(label: string): HTMLButtonElement {
  const el = Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
  if (!el) throw new Error(`mood face «${label}» did not render`)
  return el
}

// -- Sheet drivers (the real teleported pickers) -------------------------------
// All sheet queries are scoped to the LIVE overlay (`.v-sheet__overlay:not(
// .v-sheet-leave-active)`): a CLOSED sheet's <Transition> leave never fires
// in happy-dom (SC-13), so its corpse -- save button included -- stays in
// the DOM and a bare querySelector would click the dead one first.

function liveSheet(): HTMLElement {
  const el = Array.from(document.body.querySelectorAll<HTMLElement>('.v-sheet__overlay')).find(
    (o) => !o.classList.contains('v-sheet-leave-active'),
  )
  if (!el) throw new Error('no live bottom sheet is open')
  return el
}

function liveSheetSave(): HTMLButtonElement {
  const el = liveSheet().querySelector<HTMLButtonElement>('.v-sheet__save')
  if (!el) throw new Error('live sheet save did not render')
  return el
}

async function pickDate(day: number): Promise<void> {
  picker(0).click()
  await nextTick()
  const dayBtn = Array.from(liveSheet().querySelectorAll('.dps__day')).find(
    (b) => b.textContent?.trim() === String(day),
  )
  if (!(dayBtn instanceof HTMLButtonElement)) throw new Error(`day ${day} did not render`)
  dayBtn.click()
  liveSheetSave().click()
  await nextTick()
}

/**
 * Drive the REAL teleported TimePickerSheet -- and take its DEFAULT, 12:00.
 * Same documented harness limit CreatePracticeView.test.ts hits: VWheel
 * emits only on a real debounced scroll event happy-dom never fires, so the
 * sheet's own initFromModel default is the only reachable value. The tap,
 * the save and the wiring are still genuinely exercised.
 */
async function pickDefaultTime(): Promise<void> {
  picker(1).click()
  await nextTick()
  // Sanity: the two wheels did render (the sheet really opened).
  if (liveSheet().querySelectorAll('.v-wheel').length !== 2) {
    throw new Error('the time sheet did not open')
  }
  liveSheetSave().click()
  await nextTick()
}

function typeCustom(value: string): void {
  const el = customInput()
  el.value = value
  el.dispatchEvent(new Event('input'))
}

// -- Mine hints (FE-77): the person's own past custom names -------------------

function mineRow(): HTMLElement {
  const el = host?.querySelector<HTMLElement>('[data-field="mine"]')
  if (!el) throw new Error('the «Мои варианты» row did not render')
  return el
}

function mineChip(label: string): HTMLButtonElement {
  const el = Array.from(
    host?.querySelectorAll<HTMLButtonElement>('[data-field="mine"] button') ?? [],
  ).find((b) => b.textContent?.trim() === label)
  if (!el) throw new Error(`«Мои варианты» chip «${label}» did not render`)
  return el
}

function typeThoughts(value: string): void {
  const el = thoughtTextarea()
  el.value = value
  el.dispatchEvent(new Event('input'))
}

/** A fully valid form: yesterday 12:00, the meditation chip, no thoughts. The mood
 *  scale needs NO interaction: it opens on the visible default (5) and the
 *  untouched value travels with the payload, like Check-in/Feedback. */
async function fillValidForm(): Promise<void> {
  await pickDate(19)
  await pickDefaultTime()
  chip('Медитация').click()
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)

  pinia = createPinia()
  setActivePinia(pinia)

  voiceGate.on = true
  authState.user = { timezone: 'America/New_York' }
  vi.mocked(diaryApi.createExternalActivity).mockReset().mockResolvedValue({
    id: 'ea_1',
    occurred_at: '2026-07-19T16:00:00Z',
    activity_type: 'meditation',
    custom_activity_name: null,
    mood: 5,
    thoughts: null,
    created_at: '2026-07-20T08:00:05Z',
  })
  vi.mocked(diaryApi.listDiaryFeed).mockReset().mockResolvedValue({ items: [], next_cursor: null })
  // FE-77: empty by default -- «never used custom» is the NORMAL state every
  // other test below starts from; the hint block fills it case by case.
  vi.mocked(diaryApi.getExternalActivityCustomNames).mockReset().mockResolvedValue({ items: [] })

  push.mockReset()
  replace.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
})

afterEach(() => {
  unmount()
  // Teleported sheets survive unmount (Transition leave never fires in
  // happy-dom, SC-13) -- purge so the next test clicks no corpse.
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())

  vi.useRealTimers()
  vi.clearAllMocks()
})

/** The unfiltered diary feed held in the cache, as a visit to the diary leaves it. */
function seedDiaryFeed(): void {
  setInfiniteQueryData(useQueryCache(), keys.diary.feed({}), {
    pages: [{ items: [], next_cursor: null }],
    pageParams: [null],
  })
}

describe('ExternalActivityCreateView', () => {
  describe('rendering + initial state', () => {
    it('renders the header, the visible sections in order and the exact copy', () => {
      mount()

      expect(host?.querySelector('.ea__title')?.textContent?.trim()).toBe('Новое событие')
      const titles = Array.from(host?.querySelectorAll('.velo-section-title') ?? []).map((t) =>
        t.textContent?.trim(),
      )
      // The mood-after section (i18n:user.screens.externalActivityCreate.section.moodAfter)
      // is the unified scale's section (no star: the mood
      // never blocks -- the visible default always carries).
      expect(titles).toEqual([
        'Когда произошло событие *',
        'Выбор активности *',
        'Мое состояние после',
        'Мысли',
      ])
      expect(thoughtTextarea().getAttribute('placeholder')).toBe(
        'Напишите, что это было и что с вами произошло. Вы можете вернуться к рефлексии позже',
      )
      expect(saveBtn().textContent?.trim()).toBe('Сохранить')
    })

    // FE-556: .velo-field-trigger draws the ring on focus, and a tap gives a button none by itself.
    it.each([
      ['date', 0],
      ['time', 1],
    ] as const)('the %s picker wears the field ring and takes focus when pressed', (_name, at) => {
      mount()
      const trigger = picker(at)

      expect(trigger.classList.contains('velo-field-trigger')).toBe(true)
      trigger.click()
      expect(document.activeElement).toBe(trigger)
    })

    it('the Thoughts field has no mic while the voice flag is off (FE-326)', () => {
      voiceGate.on = false
      mount()

      expect(thoughtTextarea()).not.toBeNull()
      expect(host?.querySelector('[data-testid="voice-mic"]')).toBeNull()
    })

    it('the Thoughts field draws the mic when the voice flag is on (FE-342)', () => {
      mount()

      expect(host?.querySelector('[data-testid="voice-mic"]')).not.toBeNull()
    })

    it('the save pill is the floating glass surface, not an in-flow footer', () => {
      mount()

      expect(host?.querySelector('.ea__save-wrap')).not.toBeNull()
      expect(host?.querySelector('.ea__footer')).toBeNull()
    })

    it('renders the six preset chips in the contract order', () => {
      mount()

      expect(chipButtons().map((b) => b.textContent?.trim())).toEqual([
        'Вокал',
        'Гвоздестояние',
        'Медитация',
        'Массаж',
        'Йога',
        'Танцы',
      ])
    })

    it('starts BLANK: no activity, no date, no time, no custom chip; the mood stands on the visible default', () => {
      mount()

      expect(chipButtons().every((b) => b.getAttribute('aria-pressed') !== 'true')).toBe(true)
      expect(host?.querySelector('[aria-pressed="true"]')).toBeNull()
      expect(picker(0).textContent?.trim()).toBe('Дата')
      expect(picker(1).textContent?.trim()).toBe('Время')
      expect(screenText()).not.toContain('Свой вариант')
      // The unified scale renders untouched: the active face is the neutral
      // label (i18n:mood.neutral),
      // the range sits on the default 5.
      expect(host?.querySelector('[data-field="state"]')).not.toBeNull()
      expect(faceCard('Нормально').getAttribute('aria-checked')).toBe('true')
      expect(stateRange().value).toBe('5')
    })
  })

  describe('activity choice', () => {
    it('preset chips are single-select (aria-pressed moves, never stacks)', async () => {
      mount()
      chip('Медитация').click()
      await nextTick()
      expect(chip('Медитация').getAttribute('aria-pressed')).toBe('true')
      expect(chip('Вокал').getAttribute('aria-pressed')).toBe('false')

      chip('Йога').click()
      await nextTick()
      expect(chip('Йога').getAttribute('aria-pressed')).toBe('true')
      expect(chip('Медитация').getAttribute('aria-pressed')).toBe('false')
    })

    it('typing alone does NOT select custom; the arrow commits it onto the board as its OWN chip with an ×', async () => {
      mount()
      typeCustom('Скандинавская ходьба')
      await nextTick()

      expect(screenText()).not.toContain('Скандинавская ходьба')

      commitBtn().click()
      await nextTick()

      // The chip carries the variant's OWN text...
      expect(screenText()).toContain('Скандинавская ходьба')
      // ...and the input stays on screen but DISABLED: one custom chip at a
      // time, the draft is cleared, a new one only after the chip is removed.
      expect(host?.querySelector('.ea__custom')).not.toBeNull()
      expect(customInput().disabled).toBe(true)
      expect(customInput().value).toBe('')
      expect(host?.querySelector('.ea__chip-remove')).not.toBeNull()
    })

    it('Enter commits custom too', async () => {
      mount()
      typeCustom('Контрастный душ')
      customInput().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
      await nextTick()

      expect(screenText()).toContain('Контрастный душ')
    })

    it('the × removes the chip, deselects custom and brings the input back', async () => {
      mount()
      typeCustom('Банные практики')
      commitBtn().click()
      await nextTick()
      expect(host?.querySelector('.ea__chip--custom')).not.toBeNull()

      host?.querySelector<HTMLButtonElement>('.ea__chip-remove')?.click()
      await nextTick()

      expect(host?.querySelector('.ea__chip--custom')).toBeNull()
      expect(host?.querySelector('.ea__custom')).not.toBeNull()
      // The × re-enables the input for the next custom variant.
      expect(customInput().disabled).toBe(false)
      expect(host?.querySelector('[aria-label="Убрать свой вариант"]')).toBeNull()
    })

    it('a preset click removes the custom chip; a new custom can be added afterwards', async () => {
      mount()
      typeCustom('Банные практики')
      commitBtn().click()
      await nextTick()
      expect(screenText()).toContain('Банные практики')

      chip('Массаж').click()
      await nextTick()
      // Single-select board: the preset replaces the custom chip entirely...
      expect(screenText()).not.toContain('Банные практики')
      expect(chip('Массаж').getAttribute('aria-pressed')).toBe('true')
      // ...and the input is available again -- a new custom can be added.
      typeCustom('Растяжка')
      commitBtn().click()
      await nextTick()
      expect(screenText()).toContain('Растяжка')
    })

    it('an EMPTY commit is refused with a field error and selects nothing', async () => {
      mount()
      commitBtn().click()
      await nextTick()

      expect(screenText()).toContain('Укажите ваш вариант')
      expect(host?.querySelector('.ea__chip--custom')).toBeNull()
    })
  })

  // FE-261: a field the keyboard would cover must be scrolled into view. Real
  // layout is out of reach for happy-dom, so the proof is WHICH element the
  // settle scroll is asked to reveal; where the scroll region ends relative
  // to the save pill is a browser/device check, not provable here.
  describe('keyboard: the focused field is revealed (FE-261)', () => {
    const revealed: Element[] = []

    beforeEach(() => {
      revealed.length = 0
      ;(Element.prototype as unknown as Record<string, unknown>).scrollIntoViewIfNeeded = function (
        this: Element,
      ) {
        revealed.push(this)
      }
    })

    afterEach(() => {
      delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoViewIfNeeded
    })

    it.each([
      ['the custom-variant input', customInput],
      ['the thoughts textarea', thoughtTextarea],
    ])('focusing %s reveals that field once the keyboard settles', async (_name, field) => {
      mount({ withKeyboardSeam: true })
      const el = field()

      el.focus()
      await vi.advanceTimersByTimeAsync(500)

      expect(revealed).toHaveLength(1)
      expect(revealed[0]).toBe(el)
    })
  })

  describe('«Мои варианты» -- own past custom names (FE-77 / BE-37)', () => {
    it('renders the served names directly ABOVE the custom field, in the server order, with NO × on them', async () => {
      vi.mocked(diaryApi.getExternalActivityCustomNames).mockResolvedValue({
        items: ['Бальные танцы', 'Йога-нидра', 'Контрастный душ'],
      })
      mount()
      await flush()

      const row = mineRow()
      // Position: the hints sit between the preset board and the custom
      // variant field -- the next sibling IS the field row.
      expect(row.nextElementSibling?.classList.contains('ea__custom')).toBe(true)
      expect(row.querySelector('.ea__mine-caption')?.textContent?.trim()).toBe('Мои варианты')
      // The order is the backend's product (most recent first) -- the screen
      // renders it verbatim, it does not re-sort.
      expect(Array.from(row.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
        'Бальные танцы',
        'Йога-нидра',
        'Контрастный душ',
      ])
      // Owner's ruling: no removal cross -- the backend has no DELETE.
      expect(row.querySelector('.ea__chip-remove')).toBeNull()
      // Hints are not choices: no pressed state ever rides them.
      expect(row.querySelector('[aria-pressed]')).toBeNull()
    })

    it('a tap FILLS the input as an editable draft -- it never selects custom by itself', async () => {
      vi.mocked(diaryApi.getExternalActivityCustomNames).mockResolvedValue({
        items: ['Бальные танцы'],
      })
      mount()
      await flush()
      typeCustom('Растяжка')

      mineChip('Бальные танцы').click()
      await nextTick()

      // The tap REPLACES whatever draft was in the field...
      expect(customInput().value).toBe('Бальные танцы')
      // ...and commits nothing: the board shows no custom chip, no preset is
      // selected -- the commit (arrow/Enter) stays the person's own act.
      expect(host?.querySelector('.ea__chip--custom')).toBeNull()
      expect(host?.querySelector('[aria-pressed="true"]')).toBeNull()

      // The normal commit path then carries the hinted name.
      commitBtn().click()
      await nextTick()
      expect(host?.querySelector('.ea__chip--custom')?.textContent).toContain('Бальные танцы')
    })

    it('a tap while a custom chip is on the board takes the chip off and lands the name in the freed input', async () => {
      vi.mocked(diaryApi.getExternalActivityCustomNames).mockResolvedValue({
        items: ['Бальные танцы'],
      })
      mount()
      await flush()
      typeCustom('Растяжка')
      commitBtn().click()
      await nextTick()
      expect(customInput().disabled).toBe(true)

      mineChip('Бальные танцы').click()
      await nextTick()

      // The old chip came off (the same as its ×); the field is free again
      // and holds the hinted name as a DRAFT, not a committed chip.
      expect(host?.querySelector('.ea__chip--custom')).toBeNull()
      expect(customInput().disabled).toBe(false)
      expect(customInput().value).toBe('Бальные танцы')
    })

    it('an EMPTY list is a normal state: no row, the field alone, one request', async () => {
      mount()
      await flush()

      expect(diaryApi.getExternalActivityCustomNames).toHaveBeenCalledTimes(1)
      expect(host?.querySelector('[data-field="mine"]')).toBeNull()
      // The field itself is right there -- the screen is complete without hints.
      expect(host?.querySelector('.ea__custom')).not.toBeNull()
    })

    it('a failed request never breaks the screen: no row, and the form still submits', async () => {
      vi.mocked(diaryApi.getExternalActivityCustomNames).mockRejectedValue(
        new ApiResponseError(401, 'Session expired', 'unauthorized'),
      )
      mount()
      await flush()

      expect(host?.querySelector('[data-field="mine"]')).toBeNull()
      expect(screenText()).toContain('Новое событие')

      await fillValidForm()
      saveBtn().click()
      await flush()
      expect(diaryApi.createExternalActivity).toHaveBeenCalledTimes(1)
    })
  })

  describe('Мое состояние после (the FE-85 unified scale)', () => {
    it('renders the five-face deck, the active face «Нормально», the range on the default 5', () => {
      mount()

      expect(host?.querySelector('[data-field="state"] [role="radiogroup"]')).not.toBeNull()
      const faces = Array.from(host?.querySelectorAll('[role="radio"]') ?? []).map((f) =>
        f.textContent?.trim(),
      )
      expect(faces).toEqual(['Плохо', 'Не очень', 'Нормально', 'Хорошо', 'Огонь'])
      expect(faceCard('Нормально').getAttribute('aria-checked')).toBe('true')
      expect(stateRange().value).toBe('5')
    })

    it('tapping a face moves the selection and the payload carries the exact top score', async () => {
      mount()
      await fillValidForm()
      faceCard('Огонь').click()
      await nextTick()
      expect(faceCard('Огонь').getAttribute('aria-checked')).toBe('true')
      expect(faceCard('Нормально').getAttribute('aria-checked')).toBe('false')

      saveBtn().click()
      await flush()

      expect(diaryApi.createExternalActivity).toHaveBeenCalledWith(
        expect.objectContaining({ mood: 10 }),
        expect.any(String),
      )
    })

    it('the native range carries EXACT values (a drag stops where it stops), not only top scores', async () => {
      mount()
      await fillValidForm()
      stateRange().value = '7'
      stateRange().dispatchEvent(new Event('input'))
      await nextTick()

      saveBtn().click()
      await flush()

      expect(diaryApi.createExternalActivity).toHaveBeenCalledWith(
        expect.objectContaining({ mood: 7 }),
        expect.any(String),
      )
    })
  })

  describe('validation (invalid submit never reaches the API)', () => {
    it('empty submit sets ALL visible required errors at once and calls nothing', async () => {
      mount()

      saveBtn().click()
      await flush()

      expect(screenText()).toContain('Выберите дату')
      expect(screenText()).toContain('Выберите время')
      expect(screenText()).toContain('Выберите активность')
      // The mood scale never blocks: it stands on the visible default, so
      // no state error exists on an untouched form.
      expect(screenText()).not.toContain('Выберите состояние')
      expect(diaryApi.createExternalActivity).not.toHaveBeenCalled()
    })

    it('after the chip is removed, submit re-fails the section («Выберите активность»)', async () => {
      mount()
      typeCustom('Растяжка')
      commitBtn().click()
      await nextTick()
      expect(host?.querySelector('.ea__chip--custom')).not.toBeNull()

      host?.querySelector<HTMLButtonElement>('.ea__chip-remove')?.click()
      await nextTick()

      saveBtn().click()
      await flush()

      expect(screenText()).toContain('Выберите активность')
      expect(diaryApi.createExternalActivity).not.toHaveBeenCalled()
    })

    it('blocks a future timestamp in the PROFILE timezone (a UTC-naive check would let it through)', async () => {
      mount()
      // Today (2026-07-20) with the sheet-default 12:00 America/New_York is
      // 16:00Z -- the future at the pinned NOW (14:00Z). Read as UTC wall
      // time, 12:00Z is comfortably past: only the profile-zone path blocks.
      await pickDate(20)
      await pickDefaultTime()
      chip('Медитация').click()
      await flush()

      saveBtn().click()
      await flush()

      expect(screenText()).toContain('Событие не может быть в будущем')
      expect(diaryApi.createExternalActivity).not.toHaveBeenCalled()
    })
  })

  describe('submit -- success', () => {
    it('posts the exact contract payload (offset ISO in the profile zone, the visible default mood when untouched)', async () => {
      mount()
      await fillValidForm()
      typeThoughts('   ')
      await nextTick()

      saveBtn().click()
      await flush()

      expect(diaryApi.createExternalActivity).toHaveBeenCalledTimes(1)
      expect(diaryApi.createExternalActivity).toHaveBeenCalledWith(
        {
          // 2026-07-19 12:00 America/New_York (EDT -04:00), built via Luxon.
          occurred_at: '2026-07-19T12:00:00.000-04:00',
          activity_type: 'meditation',
          custom_activity_name: null,
          // The untouched mood scale travels as its visible default (5) -- the
          // same untouched-form canon as Check-in/Feedback.
          mood: 5,
          thoughts: null, // whitespace-only -> null, per the contract
        },
        expect.any(String),
      )
    })

    it('custom activity carries its trimmed name; thoughts travel verbatim-trimmed', async () => {
      mount()
      await pickDate(19)
      await pickDefaultTime()
      typeCustom('  Бальные танцы  ')
      commitBtn().click()
      typeThoughts('Прекрасный вечер')
      await flush()

      saveBtn().click()
      await flush()

      expect(diaryApi.createExternalActivity).toHaveBeenCalledWith(
        {
          occurred_at: '2026-07-19T12:00:00.000-04:00',
          activity_type: 'custom',
          custom_activity_name: 'Бальные танцы',
          mood: 5,
          thoughts: 'Прекрасный вечер',
        },
        expect.any(String),
      )
    })

    it('refreshes the feed, toasts «Событие добавлено» and goes to the diary', async () => {
      mount()
      await fillValidForm()

      // The diary as a visit left it: the submit reloads its first page
      // (composables/queries/diary.ts, diaryFeedChanged).
      seedDiaryFeed()
      saveBtn().click()
      await flush()

      expect(diaryApi.listDiaryFeed).toHaveBeenCalled() // feed re-read, no optimistic insert
      expect(toastSuccess).toHaveBeenCalledWith('Событие добавлено')
      expect(push).toHaveBeenCalledWith({ name: 'user-diary' })
    })
  })

  describe('submit -- pending + failure', () => {
    it('a second tap while the POST is in flight changes nothing (one call)', async () => {
      let resolve!: (v: unknown) => void
      vi.mocked(diaryApi.createExternalActivity).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }) as never,
      )
      mount()
      await fillValidForm()

      saveBtn().click()
      saveBtn().click()
      await flush()

      expect(diaryApi.createExternalActivity).toHaveBeenCalledTimes(1)

      resolve({})
      await flush()
    })

    it('an unknown failure: no navigation, one honest toast, the draft intact, loading released', async () => {
      vi.mocked(diaryApi.createExternalActivity).mockRejectedValue(
        new ApiResponseError(500, 'boom', 'internal_error'),
      )
      mount()
      await fillValidForm()
      typeThoughts('очень спокойно')
      await nextTick()

      saveBtn().click()
      await flush()

      expect(push).not.toHaveBeenCalled()
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить событие')
      // The draft survived: values still on screen, the pill released.
      expect(chip('Медитация').getAttribute('aria-pressed')).toBe('true')
      expect(picker(1).textContent?.trim()).toBe('12:00')
      expect(thoughtTextarea().value).toBe('очень спокойно')
      expect(saveBtn().disabled).toBe(false)
      expect(host?.querySelector('.ea__save-spinner')).toBeNull()
    })

    it('a retry after a lost answer sends the SAME Idempotency-Key -- one activity (FE-255)', async () => {
      vi.mocked(diaryApi.createExternalActivity).mockRejectedValueOnce(new TypeError('lost'))
      mount()
      await fillValidForm()

      saveBtn().click()
      await flush()
      saveBtn().click()
      await flush()

      const [first, second] = vi.mocked(diaryApi.createExternalActivity).mock.calls
      expect(first?.[1]).toEqual(expect.any(String))
      expect(second).toEqual(first)
      expect(push).toHaveBeenCalledWith({ name: 'user-diary' })
    })

    it('a changed form after a lost answer is another activity: a NEW key (FE-255)', async () => {
      vi.mocked(diaryApi.createExternalActivity).mockRejectedValueOnce(new TypeError('lost'))
      mount()
      await fillValidForm()

      saveBtn().click()
      await flush()
      typeThoughts('очень спокойно')
      await nextTick()
      saveBtn().click()
      await flush()

      const [first, second] = vi.mocked(diaryApi.createExternalActivity).mock.calls
      expect(second?.[0]).toEqual({ ...first?.[0], thoughts: 'очень спокойно' })
      expect(second?.[1]).not.toBe(first?.[1])
    })

    it('field-level 422s land on their controls (several at once), with no toast', async () => {
      vi.mocked(diaryApi.createExternalActivity).mockRejectedValue(
        new ApiResponseError(422, 'Проверьте введённые данные', 'validation_error', [
          {
            loc: ['body', 'occurred_at'],
            msg: 'Value error, occurred_at cannot be in the future',
            type: 'value_error',
          },
          {
            loc: ['body', 'custom_activity_name'],
            msg: "Value error, custom_activity_name is required when activity_type is 'custom'",
            type: 'value_error',
          },
          {
            loc: ['body', 'mood'],
            msg: 'Value error, mood must be between 1 and 10',
            type: 'value_error',
          },
        ]),
      )
      mount()
      await pickDate(19)
      await pickDefaultTime()
      typeCustom('Йога-нидра')
      commitBtn().click()
      await flush()

      saveBtn().click()
      await flush()

      expect(screenText()).toContain('occurred_at cannot be in the future')
      expect(screenText()).toContain('custom_activity_name is required')
      // The mood field's 422 has its own sink under the scale -- the only
      // path that can light it, since no client validation exists there.
      expect(screenText()).toContain('mood must be between 1 and 10')
      // The rejected name comes back INTO the input for editing (the chip is
      // off the board), so nothing the person typed is lost.
      expect(customInput().value).toBe('Йога-нидра')
      expect(toastError).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })
  })

  describe('navigation + route/shell contract', () => {
    it('back always goes to the dashboard (deep-link safe), not router.back()', async () => {
      mount()

      backBtn().click()
      await nextTick()

      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })

    it('the route is registered under /user/diary/activity/new', async () => {
      const { default: appRouter } = await import('@/router')
      expect(appRouter.resolve({ name: 'user-diary-activity-new' }).path).toBe(
        '/user/diary/activity/new',
      )
    })

    it('UserShell hides the tab bar and renders fill mode for the route', async () => {
      // The shells' tests' pattern: a real memory router per mount; the
      // route names are the shell's own hardcoded lists' contract.
      const StubChild = { template: '<div class="stub-child" />' }
      const router: Router = createRouter({
        history: createMemoryHistory(),
        routes: [
          {
            path: '/user/diary/activity/new',
            name: 'user-diary-activity-new',
            component: StubChild,
          },
        ],
      })
      await router.push({ name: 'user-diary-activity-new' })

      const shellHost = document.createElement('div')
      document.body.appendChild(shellHost)
      const shellApp = createApp(UserShell).use(createTestI18n())
      // Settle the dock's Schools tab probe (i18n:tabs.schools) as "no schools" (FE-88) so the shell
      // mount stays network-free.
      schoolsMock.getMySchools.mockResolvedValue({ items: [] })
      schoolsMock.getSchools.mockResolvedValue({
        items: [],
        can_create_schools: false,
      })
      shellApp.use(pinia)
      shellApp.use(router)
      shellApp.mount(shellHost)

      try {
        expect(shellHost.querySelector('.mobile-layout--fill')).not.toBeNull()
        expect(shellHost.querySelector('.v-tabbar')).toBeNull()
      } finally {
        shellApp.unmount()
        shellHost.remove()
      }
    })
  })
})
