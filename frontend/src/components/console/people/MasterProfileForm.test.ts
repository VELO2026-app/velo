// =============================================================================
// VELO Frontend -- MasterProfileForm tests (FE-262, slice 1)
// =============================================================================
//
// The editors of the master card's profile that the screen test
// (views/console/people/ConsoleMasterDetailView.test.ts) does not walk: the
// account name, the about text, the language chips, the display-name rule, and cancelling an editor. One editor is open at a time and
// every save sends only its own keys. Real Pinia + Pinia Colada; @/api/admin is
// the mocked boundary.
// =============================================================================

import { setLocale } from '@/locales'
import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App, type Component } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterProfileForm from '@/components/console/people/MasterProfileForm.vue'
import * as adminApi from '@/api/admin'
import * as taxonomyApi from '@/api/taxonomy'
import * as settingsApi from '@/api/settings'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import type { AdminMasterDetail } from '@/api/admin'
import { LANGUAGES } from '@/utils/languages'

vi.mock('@/api/admin')
vi.mock('@/api/taxonomy')
vi.mock('@/api/settings')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

/** The master as the API sends one who never gave their experience: no key at all. */
function withoutExperience(m: AdminMasterDetail): AdminMasterDetail {
  delete m.experience_years
  return m
}

function master(overrides: Partial<AdminMasterDetail> = {}): AdminMasterDetail {
  return {
    id: 'm1',
    first_name: 'Anna',
    last_name: 'Lebedeva',
    avatar_url: null,
    role: 'master',
    is_active: true,
    telegram_username: null,
    school_names: [],
    master_status: 'verified',
    methods: ['Медитация'],
    experience_years: 5,
    bio: 'Practising',
    display_name: 'Anna L',
    email: 'anna@example.com',
    phone: '+491512345678',
    languages: [LANGUAGES[0]],
    documents: [],
    topic_ids: [],
    gender: null,
    ...overrides,
  }
}

let app: App | null = null
let root: HTMLElement | null = null

function mount(m: AdminMasterDetail = master()): void {
  const pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ render: () => h(MasterProfileForm as Component, { master: m }) })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(root)
}

function row(label: string): HTMLElement {
  const found = Array.from(
    root?.querySelectorAll<HTMLElement>('[data-testid="console-field-row"]') ?? [],
  ).find((r) => r.querySelector('.field-row__label')?.textContent?.trim() === label)
  if (!found) throw new Error(`no row «${label}»`)
  return found
}

function pen(label: string): void {
  row(label).querySelector<HTMLButtonElement>('.field-row__pen')?.click()
}

function press(label: string, text: string): void {
  Array.from(row(label).querySelectorAll<HTMLButtonElement>('button'))
    .find((b) => b.textContent?.trim() === text)
    ?.click()
}

function fill(el: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string): void {
  if (!el) throw new Error('no field to fill')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

beforeEach(() => {
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(adminApi.editMasterProfile)
    .mockReset()
    .mockResolvedValue({ user_id: 'm1', status: 'ok' })
  vi.mocked(adminApi.editMasterMethods)
    .mockReset()
    .mockResolvedValue({ user_id: 'm1', status: 'ok' })
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockRejectedValue(new Error('offline'))
  vi.mocked(settingsApi.getAppSettings).mockReset().mockResolvedValue(APP_SETTINGS_START)
})

afterEach(async () => {
  // setLocale switches the real singleton the form reads (locales/testing.ts).
  await setLocale('ru')
  vi.unstubAllEnvs()
  app?.unmount()
  root?.remove()
  app = null
  root = null
})

describe('MasterProfileForm', () => {
  it('sends the account name as two fields', async () => {
    mount()

    pen('Имя аккаунта')
    await vi.waitFor(() => expect(row('Имя аккаунта').querySelectorAll('input')).toHaveLength(2))
    const [first, last] = Array.from(row('Имя аккаунта').querySelectorAll('input'))
    fill(first, 'Anya')
    fill(last, '')
    press('Имя аккаунта', 'Сохранить')

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', {
        first_name: 'Anya',
        last_name: null,
      }),
    )
  })

  it('edits the about text', async () => {
    mount()

    pen('О себе')
    await vi.waitFor(() => expect(row('О себе').querySelector('textarea')).not.toBeNull())
    fill(row('О себе').querySelector('textarea'), 'Eight years of practice')
    press('О себе', 'Сохранить')

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', {
        bio: 'Eight years of practice',
      }),
    )
  })

  it('will not save an empty display name, and saves a filled one', async () => {
    mount()

    pen('Имя-визитка')
    await vi.waitFor(() => expect(row('Имя-визитка').querySelector('input')).not.toBeNull())
    fill(row('Имя-визитка').querySelector('input'), '  ')
    press('Имя-визитка', 'Сохранить')

    await vi.waitFor(() => expect(row('Имя-визитка').textContent).toContain('Введите имя-визитку'))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()

    fill(row('Имя-визитка').querySelector('input'), 'Mira')
    press('Имя-визитка', 'Сохранить')
    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { display_name: 'Mira' }),
    )
  })

  it('toggles the language chips and sends the chosen set', async () => {
    mount()

    pen('Язык практик')
    await vi.waitFor(() =>
      expect(row('Язык практик').querySelectorAll('.v-chip').length).toBeGreaterThan(1),
    )
    const chip = (name: string) =>
      Array.from(row('Язык практик').querySelectorAll<HTMLElement>('.v-chip')).find(
        (c) => c.textContent?.trim() === name,
      )
    // A chip is named in the interface language, the save sends the stored value.
    chip('Английский')?.click() // add
    chip('Русский')?.click() // remove the one the master had
    press('Язык практик', 'Сохранить')

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { languages: [LANGUAGES[1]] }),
    )
  })

  it.each([
    ['ru', 'Язык практик', ['Русский', 'Английский', 'Украинский']],
    ['uk', 'Мова практик', ['Російська', 'Англійська', 'Українська']],
    ['en', 'Practice languages', ['Russian', 'English', 'Ukrainian']],
  ])('names the stored languages in the %s interface (FE-416)', async (locale, label, names) => {
    await setLocale(locale)
    mount(master({ languages: [...LANGUAGES] }))

    expect(
      Array.from(row(label).querySelectorAll('.profile-form__chips > *')).map((badge) =>
        badge.textContent?.trim(),
      ),
    ).toEqual(names)
  })

  it('lists a saved profile with Українська first on a Ukrainian instance (FE-458)', () => {
    vi.stubEnv('VITE_DEFAULT_LOCALE', 'uk')
    mount(master({ languages: ['Русский', 'Українська'] }))

    expect(
      Array.from(row('Язык практик').querySelectorAll('.profile-form__chips > *')).map((badge) =>
        badge.textContent?.trim(),
      ),
    ).toEqual(['Украинский', 'Русский'])
  })

  it('has no row of certificates typed as text (BE-137)', () => {
    mount()
    expect(document.body.textContent).not.toContain('Сертификат')
    // The pair: the form itself is there.
    expect(row('Язык практик')).toBeDefined()
  })

  it('has no gender row where the instance does not ask for it (BE-393)', async () => {
    mount(master({ gender: 'female' }))
    await vi.waitFor(() => expect(settingsApi.getAppSettings).toHaveBeenCalled())

    expect(() => row('Пол')).toThrow()
  })

  it('shows the gender, refuses an empty pick and sends the picked one (BE-393)', async () => {
    vi.mocked(settingsApi.getAppSettings).mockResolvedValue({
      ...APP_SETTINGS_START,
      master_gender_enabled: true,
    })
    mount(master({ gender: null }))
    await vi.waitFor(() => expect(row('Пол').textContent).toContain('—'))

    pen('Пол')
    await vi.waitFor(() => expect(row('Пол').querySelectorAll('[role="radio"]')).toHaveLength(2))
    press('Пол', 'Сохранить')
    await vi.waitFor(() => expect(row('Пол').textContent).toContain('Выберите пол'))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()

    Array.from(row('Пол').querySelectorAll<HTMLButtonElement>('[role="radio"]'))
      .find((r) => r.textContent?.trim() === 'Мужчина')
      ?.click()
    press('Пол', 'Сохранить')

    await vi.waitFor(() =>
      expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', { gender: 'male' }),
    )
  })

  it.each([
    ['female', 'Женщина'],
    ['male', 'Мужчина'],
  ] as const)('names a stored gender «%s» and opens the editor on it', async (gender, name) => {
    vi.mocked(settingsApi.getAppSettings).mockResolvedValue({
      ...APP_SETTINGS_START,
      master_gender_enabled: true,
    })
    mount(master({ gender }))
    await vi.waitFor(() => expect(row('Пол').textContent).toContain(name))

    pen('Пол')
    await vi.waitFor(() =>
      expect(row('Пол').querySelector('[aria-checked="true"]')?.textContent?.trim()).toBe(name),
    )
  })

  it('closes an editor on Cancel without a request', async () => {
    mount()

    pen('Телефон')
    await vi.waitFor(() => expect(row('Телефон').querySelector('input')).not.toBeNull())
    press('Телефон', 'Отмена')

    await vi.waitFor(() => expect(row('Телефон').querySelector('input')).toBeNull())
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
  })

  it('closes the directions editor on Cancel without a request', async () => {
    mount()

    pen('Направления практик')
    await vi.waitFor(() => expect(row('Направления практик').querySelector('.mtp')).not.toBeNull())
    press('Направления практик', 'Отмена')

    await vi.waitFor(() =>
      expect(
        Array.from(row('Направления практик').querySelectorAll('button')).some(
          (b) => b.textContent?.trim() === 'Сохранить',
        ),
      ).toBe(false),
    )
    expect(adminApi.editMasterMethods).not.toHaveBeenCalled()
  })

  it('tells a failed directions save and keeps the editor', async () => {
    vi.mocked(adminApi.editMasterMethods).mockRejectedValue(new Error('500'))
    mount()

    pen('Направления практик')
    await vi.waitFor(() =>
      expect(
        Array.from(row('Направления практик').querySelectorAll('button')).some(
          (b) => b.textContent?.trim() === 'Сохранить',
        ),
      ).toBe(true),
    )
    press('Направления практик', 'Сохранить')

    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(row('Направления практик').querySelector('.mtp')).not.toBeNull()
  })

  it('shows a dash when the master has no directions', async () => {
    mount(master({ methods: [] }))

    expect(row('Направления практик').textContent).toContain('—')
  })

  it.each([
    ['О себе', 'textarea'],
    ['Почта', 'input'],
    ['Телефон', 'input'],
  ])('opens «%s» empty for a master who has not filled it', async (label, tag) => {
    mount(
      withoutExperience(
        master({
          bio: null,
          email: null,
          phone: null,
          first_name: null,
          last_name: null,
        }),
      ),
    )

    pen(label)
    await vi.waitFor(() => expect(row(label).querySelector(tag)).not.toBeNull())

    expect((row(label).querySelector(tag) as HTMLInputElement).value).toBe('')
  })

  it('opens the experience at 0 and the account name empty for a master who has none', async () => {
    mount(withoutExperience(master({ first_name: null, last_name: null })))

    pen('Опыт')
    await vi.waitFor(() => expect(row('Опыт').querySelector('input')).not.toBeNull())
    expect(row('Опыт').querySelector('input')?.value).toBe('0')

    press('Опыт', 'Отмена')
    pen('Имя аккаунта')
    await vi.waitFor(() => expect(row('Имя аккаунта').querySelectorAll('input')).toHaveLength(2))
    expect(Array.from(row('Имя аккаунта').querySelectorAll('input')).map((i) => i.value)).toEqual([
      '',
      '',
    ])
  })
})

// FE-550: what each typed field takes, and when it says it is wrong.
describe('MasterProfileForm fields (FE-550)', () => {
  const inputs = (label: string): HTMLInputElement[] =>
    Array.from(row(label).querySelectorAll('input'))
  const said = (label: string): string =>
    row(label).querySelector('.v-field-error--open')?.textContent?.trim() ?? ''
  const BAD_ADDRESS = 'Это не похоже на адрес почты.'

  async function open(label: string): Promise<HTMLInputElement> {
    pen(label)
    await vi.waitFor(() => expect(inputs(label)).not.toHaveLength(0))
    return inputs(label)[0] as HTMLInputElement
  }

  function leave(input: HTMLInputElement): Promise<void> {
    input.dispatchEvent(new FocusEvent('focus'))
    input.dispatchEvent(new FocusEvent('blur'))
    return nextTick()
  }

  const sent = (body: Record<string, unknown>): Promise<void> =>
    vi.waitFor(() => expect(adminApi.editMasterProfile).toHaveBeenCalledWith('m1', body))

  it.each([
    ['Имя-визитка', 1],
    ['Имя аккаунта', 2],
  ])('takes «%s» as long as the API does, with no autofill', async (label, count) => {
    mount()
    await open(label)

    expect(inputs(label)).toHaveLength(count)
    for (const input of inputs(label)) {
      expect(input.getAttribute('maxlength')).toBe('100')
      expect(input.getAttribute('autocomplete')).toBe('off')
      expect(input.getAttribute('autocapitalize')).toBe('words')
    }
  })

  it('takes an about text as long as the API does', async () => {
    mount()
    pen('О себе')
    await vi.waitFor(() => expect(row('О себе').querySelector('textarea')).not.toBeNull())

    expect(row('О себе').querySelector('textarea')?.getAttribute('maxlength')).toBe('2000')
  })

  it('says an address is wrong once the field is left, not while it is typed', async () => {
    mount()
    const email = await open('Почта')
    expect(email.getAttribute('maxlength')).toBe('254')
    expect(email.getAttribute('enterkeyhint')).toBe('next')

    email.dispatchEvent(new FocusEvent('focus'))
    fill(email, 'anna@')
    await nextTick()
    expect(said('Почта')).toBe('')

    email.dispatchEvent(new FocusEvent('blur'))
    await nextTick()
    expect(said('Почта')).toBe(BAD_ADDRESS)
  })

  it('does not save an address that does not read as one', async () => {
    mount()
    const email = await open('Почта')
    fill(email, 'anna@localhost')
    press('Почта', 'Сохранить')

    await vi.waitFor(() => expect(said('Почта')).toBe(BAD_ADDRESS))
    expect(document.activeElement).toBe(email)
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
  })

  it.each([
    ['Почта', 'email'],
    ['Телефон', 'phone'],
  ])('clears «%s» with an emptied field', async (label, key) => {
    mount()
    fill(await open(label), '')
    press(label, 'Сохранить')

    await sent({ [key]: null })
  })

  it.each([
    ['Почта', 'email', 'anna@localhost'],
    ['Телефон', 'phone', '8 (912) 345-67-89, доб. 2'],
  ])('leaves an untouched «%s» of an old shape as stored', async (label, key, stored) => {
    mount(master({ [key]: stored }))
    const input = await open(label)
    expect(input.value).toBe(stored)

    await leave(input)
    expect(said(label)).toBe('')

    press(label, 'Сохранить')
    await vi.waitFor(() => expect(inputs(label)).toHaveLength(0))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalled()
  })

  it('opens the address again with nothing said', async () => {
    mount(master({ email: 'anna@localhost' }))
    fill(await open('Почта'), 'nope')
    press('Почта', 'Сохранить')
    await vi.waitFor(() => expect(said('Почта')).toBe(BAD_ADDRESS))

    press('Почта', 'Отмена')
    await vi.waitFor(() => expect(inputs('Почта')).toHaveLength(0))
    await open('Почта')

    expect(said('Почта')).toBe('')
  })

  it('takes a pasted number with spaces and brackets as the number', async () => {
    mount()
    const phone = await open('Телефон')
    expect(phone.type).toBe('tel')
    expect(phone.getAttribute('inputmode')).toBe('tel')
    expect(phone.getAttribute('maxlength')).toBeNull()

    fill(phone, '+7 (999) 123-45-67')
    await nextTick()
    expect(phone.value).toBe('+79991234567')

    press('Телефон', 'Сохранить')
    await sent({ phone: '+79991234567' })
  })

  it('stops the number at what the API stores', async () => {
    mount()
    const phone = await open('Телефон')
    fill(phone, `+${'1'.repeat(40)}`)
    await nextTick()

    expect(phone.value).toBe(`+${'1'.repeat(29)}`)
  })

  it('takes digits alone for the experience', async () => {
    mount()
    const years = await open('Опыт')
    expect(years.type).toBe('text')
    expect(years.getAttribute('inputmode')).toBe('numeric')

    for (const refused of ['5.5', '-5', '1e1']) {
      fill(years, refused)
      await nextTick()
      expect(years.value).toBe('5')
    }

    fill(years, '12')
    press('Опыт', 'Сохранить')
    await sent({ experience_years: 12 })
  })

  it('does not take an emptied experience for zero years', async () => {
    mount()
    fill(await open('Опыт'), '')
    press('Опыт', 'Сохранить')

    await vi.waitFor(() => expect(row('Опыт').textContent).toContain('Опыт: целое число 0–50'))
    expect(adminApi.editMasterProfile).not.toHaveBeenCalled()
  })
})
