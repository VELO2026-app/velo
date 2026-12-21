// =============================================================================
// VELO Frontend -- CalendarFilterModal Unit Tests (T2 stage 2, 2026-07-15)
// =============================================================================
//
// The direction and style chips are the server catalog and nothing else
// (FE-374): loading, failed and empty are states of their own, and a filter
// already on stays on show when the catalog does not list it, so it can be
// cleared.
//
// Dependency-free SFC mount (createApp + happy-dom, no @vue/test-utils), the
// real Pinia and Pinia Colada, only the API mocked.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import CalendarFilterModal from '@/components/shared/CalendarFilterModal.vue'
import { getActiveTaxonomy } from '@/api/taxonomy'
import { getTopics } from '@/api/topics'
import { coladaOptions } from '@/composables/queries/setup'
import { catalogOf } from '@/utils/taxonomy.test.fixture'
import type { CalendarFacetFilters } from '@/stores/calendar'
// FE-436: the instance's settings never answer unless a test makes them, so
// the start values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))

vi.mock('@/api/topics')

vi.mock('@/api/taxonomy', async () => {
  const actual = await vi.importActual<typeof import('@/api/taxonomy')>('@/api/taxonomy')
  return { ...actual, getActiveTaxonomy: vi.fn() }
})

// FE-476: the build with the difficulty hidden (the alt layout, Goodo).
const difficulty = vi.hoisted(() => ({ shown: true }))
vi.mock('@/utils/sessionDifficulty', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/sessionDifficulty')>()),
  isDifficultyShown: () => difficulty.shown,
}))
afterEach(() => {
  difficulty.shown = true
})

const CATALOG = catalogOf(['therapy', 'Терапия', [['grounding', 'Заземление']]])

let app: App | null = null
let host: HTMLElement | null = null
const applied = vi.fn<(filters: CalendarFacetFilters) => void>()

function mount(filters: CalendarFacetFilters = {}): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CalendarFilterModal, {
    open: true,
    filters,
    onApply: applied,
    onClose: () => {},
  })
    .use(createPinia())
    .use(PiniaColada, coladaOptions)
    .use(createTestI18n())
  app.mount(host)
}

// VModal teleports its content to <body> (Teleport to="body"), so chips live
// outside the `host` div entirely -- query document.body, not the mount root.
function findChip(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )
}

function body(): string {
  return document.body.textContent ?? ''
}

beforeEach(() => {
  settingsAnswer.get = () => new Promise(() => {})
  vi.mocked(getActiveTaxonomy).mockReset()
  vi.mocked(getTopics).mockReset().mockResolvedValue({ topics: [] })
  applied.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
})

// FE-436: where a "long" practice starts is the instance's setting.
describe('CalendarFilterModal -- the duration chips', () => {
  it("keeps the mock's wording at the start threshold, answered or not", async () => {
    mount()
    await nextTick()
    expect(findChip('30 - 45 мин')).toBeDefined()
    expect(findChip('1 час и более')).toBeDefined()
  })

  it("keeps the mock's wording when the request fails", async () => {
    const failed = vi.fn(() => Promise.reject(new Error('offline')))
    settingsAnswer.get = failed
    mount()
    await vi.waitFor(() => expect(failed).toHaveBeenCalled())
    await nextTick()

    expect(findChip('1 час и более')).toBeDefined()
  })

  it("names the server's threshold when it is another", async () => {
    settingsAnswer.get = () =>
      Promise.resolve({ ...APP_SETTINGS_START, practice_duration_long_min_minutes: 90 })
    mount()

    await vi.waitFor(() => expect(findChip('90 мин и больше')).toBeDefined())
    expect(findChip('До 90 мин')).toBeDefined()
    expect(findChip('1 час и более')).toBeUndefined()

    findChip('90 мин и больше')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ duration_bucket: 'long' }))
  })
})

describe('CalendarFilterModal -- direction and style chips', () => {
  it('offers the catalog directions, and picking one reveals its styles', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    mount()
    expect(findChip('Терапия')).toBeUndefined()
    await vi.waitFor(() => expect(findChip('Терапия')).toBeDefined())

    findChip('Терапия')?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith({
      direction: ['therapy'],
      difficulty: undefined,
      style: undefined,
      duration_bucket: undefined,
      time_of_day: undefined,
    })
    expect(findChip('Заземление')).toBeDefined()
  })

  it('a failed catalog is an error with «Повторить», not an empty row of chips', async () => {
    vi.mocked(getActiveTaxonomy).mockRejectedValueOnce(new Error('network error'))
    mount()
    await vi.waitFor(() => expect(body()).toContain('Ошибка загрузки'))

    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    findChip('Повторить')?.click()

    await vi.waitFor(() => expect(findChip('Терапия')).toBeDefined())
    expect(body()).not.toContain('Ошибка загрузки')
  })

  it('an empty catalog says so', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(catalogOf())
    mount()

    await vi.waitFor(() => expect(body()).toContain('В справочнике пока нет направлений.'))
  })

  it('a filter the catalog no longer lists stays on show, named, and can be cleared', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    mount({ direction: ['custom_gone0001'], style: ['custom_gone0002'] })
    await vi.waitFor(() => expect(findChip('Терапия')).toBeDefined())

    expect(findChip('Другое направление')?.className).toContain('v-chip--active')
    expect(findChip('Другой вид')?.className).toContain('v-chip--active')
    expect(body()).not.toContain('custom_gone')

    findChip('Другое направление')?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ direction: undefined, style: undefined }),
    )
    expect(findChip('Другое направление')).toBeUndefined()
  })
})

describe('CalendarFilterModal -- difficulty hidden (FE-476)', () => {
  it('draws no difficulty group', () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    mount()
    expect(body()).toContain('Сложность')

    app?.unmount()
    host?.remove()
    document.body.innerHTML = ''
    difficulty.shown = false
    mount()
    expect(body()).not.toContain('Сложность')
    expect(findChip('Начальная')).toBeUndefined()
  })

  it('a difficulty held from before is not applied again with another facet', async () => {
    difficulty.shown = false
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    mount({ difficulty: ['high'] })
    await vi.waitFor(() => expect(findChip('Терапия')).toBeDefined())

    findChip('Терапия')?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ direction: ['therapy'], difficulty: undefined }),
    )
  })
})

// FE-482: the language group, between the "All" chip and the instance's
// practice languages. The value is the stored endonym (what the backend
// matches on the masters' profiles); the chip prints the interface-language name.
describe('CalendarFilterModal -- the language chips', () => {
  it('names the languages in the interface language, the default one first', () => {
    mount()

    expect(body()).toContain('Язык')
    const names = ['Русский', 'Английский', 'Украинский']
    for (const name of names) expect(findChip(name)).toBeDefined()
  })

  it('applies the stored endonym, several at once (OR), and a second tap clears one', async () => {
    mount()

    findChip('Английский')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ language: ['English'] }))

    findChip('Украинский')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ language: ['English', 'Українська'] }),
    )

    findChip('Английский')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ language: ['Українська'] }))
  })

  it('opens with the filter on, and «Все» of the group clears only the language', async () => {
    mount({ language: ['English'], time_of_day: 'morning' })
    await nextTick()
    expect(findChip('Английский')?.className).toContain('v-chip--active')
    expect(findChip('Русский')?.className).not.toContain('v-chip--active')

    const groupAll = document.body
      .querySelector<HTMLElement>('.cal-filter__group:last-of-type')
      ?.querySelector('button')
    groupAll?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ language: undefined, time_of_day: 'morning' }),
    )
  })

  it('«Сбросить» clears the language with every other axis', async () => {
    mount({ language: ['English'] })
    await nextTick()

    findChip('Сбросить')?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ language: undefined }))
  })
})

describe('CalendarFilterModal -- topics (BE-314)', () => {
  const TOPICS = [
    { id: 'anxiety', label: 'Тревога' },
    { id: 'burnout', label: 'Выгорание' },
  ]

  function ask(): void {
    settingsAnswer.get = () =>
      Promise.resolve({ ...APP_SETTINGS_START, master_topics_enabled: true })
  }

  it('an instance that does not ask for topics reads no list and draws no group', async () => {
    settingsAnswer.get = () => Promise.resolve(APP_SETTINGS_START)
    vi.mocked(getTopics).mockResolvedValue({ topics: TOPICS })
    mount()
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(body()).not.toContain('Тема')
    expect(getTopics).not.toHaveBeenCalled()
  })

  it('draws no group where the list is empty', async () => {
    ask()
    mount()
    await vi.waitFor(() => expect(getTopics).toHaveBeenCalled())
    await nextTick()

    expect(body()).not.toContain('Тема')
  })

  it('takes several topics, and the all chip and the reset clear them', async () => {
    ask()
    vi.mocked(getTopics).mockResolvedValue({ topics: TOPICS })
    mount()
    await vi.waitFor(() => expect(findChip('Тревога')).toBeDefined())

    findChip('Тревога')?.click()
    findChip('Выгорание')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ topic: ['anxiety', 'burnout'] }),
    )

    findChip('Тревога')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ topic: ['burnout'] }))

    Array.from(document.body.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Сбросить')
      ?.click()
    await nextTick()
    expect(applied.mock.lastCall?.[0].topic).toBeUndefined()

    findChip('Тревога')?.click()
    await nextTick()
    // The topic group is the first one, so its all chip is the first one.
    findChip('Все')?.click()
    await nextTick()
    expect(applied.mock.lastCall?.[0].topic).toBeUndefined()
  })

  it('takes at most 20 at once and says so', async () => {
    ask()
    const many = Array.from({ length: 22 }, (_, i) => ({ id: `t${i}`, label: `Тема №${i}` }))
    vi.mocked(getTopics).mockResolvedValue({ topics: many })
    mount()
    await vi.waitFor(() => expect(findChip('Тема №0')).toBeDefined())
    expect(body()).not.toContain('не больше 20')

    for (const topic of many) findChip(topic.label)?.click()
    await nextTick()

    expect(applied.mock.lastCall?.[0].topic).toHaveLength(20)
    expect(applied).toHaveBeenCalledTimes(20)
    expect(body()).toContain('Можно выбрать не больше 20 тем')
  })

  it('a failed list offers a retry', async () => {
    ask()
    vi.mocked(getTopics).mockRejectedValueOnce(new Error('offline'))
    mount()
    await vi.waitFor(() => expect(body()).toContain('Повторить'))

    vi.mocked(getTopics).mockResolvedValue({ topics: TOPICS })
    Array.from(document.body.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Повторить')
      ?.click()

    await vi.waitFor(() => expect(findChip('Тревога')).toBeDefined())
  })
})

// FE-488: the psychologist's gender, only where the instance shows genders.
describe('CalendarFilterModal -- the gender chips', () => {
  afterEach(() => {
    applyAppSettings(APP_SETTINGS_START)
  })

  function genderGroup(): HTMLElement | undefined {
    return Array.from(document.body.querySelectorAll<HTMLElement>('.cal-filter__group')).find(
      (group) => group.querySelector('h3')?.textContent?.trim() === 'Пол специалиста',
    )
  }

  function genderChip(label: string): HTMLButtonElement | undefined {
    return Array.from(genderGroup()?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  it('draws no group where the instance hides genders', () => {
    mount()

    expect(genderGroup()).toBeUndefined()
    expect(findChip('Женщина')).toBeUndefined()
  })

  it('applies one gender at a time; a second tap or «Все» of the group clears it', async () => {
    applyAppSettings({ ...APP_SETTINGS_START, master_gender_enabled: true })
    mount({ time_of_day: 'morning' })

    genderChip('Женщина')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ gender: 'female' }))

    genderChip('Мужчина')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ gender: 'male' }))

    genderChip('Мужчина')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ gender: undefined }))

    genderChip('Женщина')?.click()
    await nextTick()
    genderChip('Все')?.click()
    await nextTick()
    expect(applied).toHaveBeenLastCalledWith(
      expect.objectContaining({ gender: undefined, time_of_day: 'morning' }),
    )
  })

  it('opens with the filter on, and «Сбросить» clears it', async () => {
    applyAppSettings({ ...APP_SETTINGS_START, master_gender_enabled: true })
    mount({ gender: 'male' })
    await nextTick()
    expect(genderChip('Мужчина')?.className).toContain('v-chip--active')

    findChip('Сбросить')?.click()
    await nextTick()

    expect(applied).toHaveBeenLastCalledWith(expect.objectContaining({ gender: undefined }))
  })
})
