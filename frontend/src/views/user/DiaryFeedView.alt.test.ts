// =============================================================================
// VELO Frontend -- DiaryFeedView, the alt layout (FE-303)
// =============================================================================
// The skin's brand record `layouts.diary` picks the layout (contract 2.6,
// platform/layout.ts). This file mounts the REAL screen under both modes: the
// header switch between the diary and the dream book exists only in `alt` and only
// while its kill-switch (DIARY_DREAMS_SWITCH, FE-325) is on; it is the feed's `dreams`
// category in a control. The big file next to this
// one (DiaryFeedView.test.ts) keeps covering the classic layout, which is the
// default there: no field, no switch.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import DiaryFeedView from '@/views/user/DiaryFeedView.vue'
import * as diaryApi from '@/api/diary'
import { useDiaryStore } from '@/stores/diary'
import type { DiaryFeedItem, DiaryFeedResponse } from '@/api/types'

vi.mock('@/api/diary')

// The skin's layouts: the one thing this file turns.
const skin = vi.hoisted(() => ({ layouts: {} as Record<string, string> }))
vi.mock('virtual:skin-brand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('virtual:skin-brand')>()
  return {
    ...actual,
    get SKIN_LAYOUTS() {
      return skin.layouts
    },
  }
})

// FE-325: the dream book switch is behind a kill-switch that ships OFF; the switch tests turn it on.
const dreams = vi.hoisted(() => ({ switchOn: false }))
vi.mock('@/utils/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/constants')>()
  return {
    ...actual,
    get DIARY_DREAMS_SWITCH() {
      return dreams.switchOn
    },
  }
})

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
    useRoute: () => ({ query: {} }),
  }
})

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { timezone: 'UTC' } }),
}))

// happy-dom's IntersectionObserver is an inert shell; the screen only needs one to exist.
class InertIO {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

const NOW = new Date('2026-07-16T12:00:00Z')

const NOTE: DiaryFeedItem = {
  id: 'n1',
  kind: 'note',
  occurred_at: '2026-07-16T10:00:00Z',
  source_type: 'diary_entry',
  source_id: 'src_n1',
  snapshot: { content_preview: 'Сегодня было спокойно' },
  created_at: '2026-07-16T10:00:00Z',
}

const page = (items: DiaryFeedItem[]): DiaryFeedResponse => ({ items, next_cursor: null })

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DiaryFeedView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 24; i++) await nextTick()
}

const q = <E extends Element = HTMLElement>(selector: string): E | null =>
  host?.querySelector<E>(selector) ?? null

/** The two tabs of the header switch, in order: the diary, the dream book. */
function tabs(): HTMLButtonElement[] {
  return Array.from(
    host?.querySelectorAll<HTMLButtonElement>('.diary-feed__switch [role="tab"]') ?? [],
  )
}

/** One tab of the switch; a missing one fails the test loudly. */
function tab(index: 0 | 1): HTMLButtonElement {
  const el = tabs()[index]
  if (!el) throw new Error(`the header switch has no tab ${index}`)
  return el
}

/** The categories the last feed request asked for. */
function lastCategories(): string[] | undefined {
  const calls = vi.mocked(diaryApi.listDiaryFeed).mock.calls
  return calls.at(-1)?.[0]?.categories
}

/** Live overlay only: a closed modal parks at .v-modal-leave-active (see DiaryFeedView.test.ts, SC-13c). */
function liveModal(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay:not(.v-modal-leave-active)')
}

/** Opens the category filter from the kebab and returns the labels of its chips, in order. */
async function filterChips(): Promise<string[]> {
  q<HTMLButtonElement>('.v-menu__trigger')?.click()
  await flush()
  q<HTMLButtonElement>('button[aria-label="Фильтр"]')?.click()
  await flush()
  const chips = liveModal()?.querySelectorAll('.diary-filter__chips button') ?? []
  return Array.from(chips).map((chip) => chip.textContent?.trim() ?? '')
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  vi.stubGlobal('IntersectionObserver', InertIO)
  localStorage.clear()
  skin.layouts = {}
  dreams.switchOn = false
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(diaryApi.listDiaryFeed)
    .mockReset()
    .mockResolvedValue(page([NOTE]))
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
  app = null
  host = null
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('DiaryFeedView -- the classic layout (no layouts field)', () => {
  it('has no switch and keeps the vertical-dots kebab', async () => {
    mount()
    await flush()
    expect(q('.diary-feed--alt')).toBeNull()
    expect(tabs()).toEqual([])
    expect(q('.diary-feed__dots')).not.toBeNull()
    expect(q('.composer--inline-mic')).toBeNull()
  })

  it('the kill-switch alone does not draw it: the switch is part of the alt layout', async () => {
    dreams.switchOn = true
    mount()
    await flush()
    expect(tabs()).toEqual([])
  })

  it('keeps the Dreams chip in the filter: the kill-switch belongs to the alt layout alone', async () => {
    mount()
    await flush()
    expect(await filterChips()).toEqual([
      'Все',
      'Дневник',
      'Сонник',
      'Feedbacks',
      'Check-ins',
      'Практики',
    ])
  })

  it('a layouts record that names no diary family is classic too', async () => {
    skin.layouts = { sessions: 'alt' }
    mount()
    await flush()
    expect(q('.diary-feed__switch')).toBeNull()
  })
})

describe('DiaryFeedView -- the alt layout (layouts.diary = alt), the dream book switch off', () => {
  beforeEach(() => {
    skin.layouts = { diary: 'alt' }
  })

  it('draws no switch (FE-325): the header is the back button and the kebab, the diary is the whole feed', async () => {
    mount()
    await flush()
    const header = q('.diary-feed__header')
    expect(q('.diary-feed--alt')).not.toBeNull()
    expect(q('.diary-feed__switch')).toBeNull()
    expect(tabs()).toEqual([])
    expect(Array.from(header?.children ?? []).map((el) => el.className.split(' ')[0])).toEqual([
      'v-back',
      'v-menu',
    ])
    expect(lastCategories()).toBeUndefined()
    expect(q<HTMLTextAreaElement>('.composer__input')?.placeholder).toBe('Начните писать...')
  })

  it('the filter has no Dreams chip either (PM, FE-325): every other category stays', async () => {
    mount()
    await flush()
    expect(await filterChips()).toEqual(['Все', 'Дневник', 'Feedbacks', 'Check-ins', 'Практики'])
  })

  it('and nothing else leads to the dream book: the composer writes a note', async () => {
    mount()
    await flush()
    expect(await filterChips()).not.toContain('Сонник')
    // Dreams come from the header switch or the chip, both gone; the filter state starts empty.
    expect(useDiaryStore().feedFilters.categories).toEqual([])
    expect(q<HTMLTextAreaElement>('.composer__input')?.placeholder).toBe('Начните писать...')
  })

  it('the composer nests the mic in the pill', async () => {
    mount()
    await flush()
    expect(q('.composer--inline-mic')).not.toBeNull()
  })
})

describe('DiaryFeedView -- the alt layout with the dream book switch on', () => {
  beforeEach(() => {
    skin.layouts = { diary: 'alt' }
    dreams.switchOn = true
  })

  it('draws the switch between the back button and the kebab, the diary selected, and the plain dots', async () => {
    mount()
    await flush()
    const header = q('.diary-feed__header')
    expect(q('.diary-feed--alt')).not.toBeNull()
    expect(Array.from(header?.children ?? []).map((el) => el.className.split(' ')[0])).toEqual([
      'v-back',
      'v-segment',
      'v-menu',
    ])
    expect(tabs().map((t) => t.textContent?.trim())).toEqual(['Дневник', 'Сонник'])
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    // The alt kebab is the kit's own horizontal dots: no rotating vertical glyph.
    expect(q('.diary-feed__dots')).toBeNull()
  })

  it('the filter has the Dreams chip back', async () => {
    mount()
    await flush()
    expect(await filterChips()).toEqual([
      'Все',
      'Дневник',
      'Сонник',
      'Feedbacks',
      'Check-ins',
      'Практики',
    ])
  })

  it('the dream book asks the feed for the dreams category alone, and the composer writes a dream', async () => {
    mount()
    await flush()
    expect(lastCategories()).toBeUndefined()

    tab(1).click()
    await flush()

    expect(lastCategories()).toEqual(['dreams'])
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    expect(q<HTMLTextAreaElement>('.composer__input')?.placeholder).toBe('Запишите сон...')
  })

  it('the diary tab goes back to every category and the composer writes a note again', async () => {
    mount()
    await flush()
    tab(1).click()
    await flush()

    tab(0).click()
    await flush()

    // The unfiltered feed is already in the cache, so no new request is owed: the store
    // and the screen are what changed.
    expect(useDiaryStore().feedFilters.categories).toEqual([])
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    expect(q<HTMLTextAreaElement>('.composer__input')?.placeholder).toBe('Начните писать...')
  })

  it('tapping the tab that is already on leaves the reading position alone; a real switch jumps', async () => {
    // A saved offset (the reader scrolled up and came back): a switch to another feed clears
    // it (the feed jumps to its end), a tap on the tab that is already on must not.
    const store = useDiaryStore()
    store.feedScrollTop = 120
    mount()
    await flush()
    expect(store.feedScrollTop).toBe(120)

    tab(0).click()
    await flush()
    expect(store.feedScrollTop).toBe(120)

    tab(1).click()
    await flush()
    expect(store.feedScrollTop).toBe(0)

    store.feedScrollTop = 80
    tab(1).click()
    await flush()
    expect(store.feedScrollTop).toBe(80)
  })

  it('the dream book is the dreams category ALONE: the diary and dreams together read as the diary', async () => {
    useDiaryStore().setFeedFilters({ categories: ['entries', 'dreams'] })
    mount()
    await flush()
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
  })

  it('another filter reads as the diary tab, and tapping the diary clears it', async () => {
    useDiaryStore().setFeedFilters({ categories: ['practices'] })
    mount()
    await flush()
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])

    tab(0).click()
    await flush()

    expect(useDiaryStore().feedFilters.categories).toEqual([])
  })

  it('the date window stays when the tab changes', async () => {
    useDiaryStore().setFeedFilters({ date_from: '2026-07-01', date_to: '2026-07-16' })
    mount()
    await flush()

    tab(1).click()
    await flush()

    const last = vi.mocked(diaryApi.listDiaryFeed).mock.calls.at(-1)?.[0]
    expect(last?.categories).toEqual(['dreams'])
    expect(last?.date_from).toBe('2026-07-01')
    expect(last?.date_to).toBe('2026-07-16')
  })
})
