// =============================================================================
// VELO Frontend -- MethodTaxonomyPicker Unit Tests
// =============================================================================
//
// Bug 5 leak 1 (PROMPT №408): a catalog-created direction/style leaked into a
// master's stored `methods: string[]` as its raw slug (e.g. "custom_vwxosjci")
// because methodTaxonomy.ts's module-level label cache stayed cold. The picker
// reads the catalog through composables/queries/taxonomy, whose every answer is
// fed to that cache, so ANY screen that renders the picker warms it. The first
// cases prove exactly that, with only the API mocked.
//
// FE-374: the chips are the server catalog and nothing else, so the picker has
// loading, failed and empty states of its own.
//
// Dependency-free SFC mount (createApp + happy-dom), matching
// VPaginationDots.test.ts; the real Pinia and Pinia Colada, as the app installs
// them.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import MethodTaxonomyPicker from '@/components/shared/MethodTaxonomyPicker.vue'
import { directionLabel, flattenMethods } from '@/utils/methodTaxonomy'
import { getActiveTaxonomy } from '@/api/taxonomy'
import { coladaOptions } from '@/composables/queries/setup'
import { catalogOf } from '@/utils/taxonomy.test.fixture'

vi.mock('@/api/taxonomy', async () => {
  const actual = await vi.importActual<typeof import('@/api/taxonomy')>('@/api/taxonomy')
  return { ...actual, getActiveTaxonomy: vi.fn() }
})

let app: App | null = null
let host: HTMLElement | null = null
const emitted = vi.fn()

function mount(modelValue: string[], props: Record<string, unknown> = {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MethodTaxonomyPicker, {
    modelValue,
    'onUpdate:modelValue': emitted,
    ...props,
  })
    .use(createPinia())
    .use(PiniaColada, coladaOptions)
    .use(createTestI18n())
  app.mount(host)
  return host
}

/** The query's answer and the re-render after it. */
async function settled(el: HTMLElement): Promise<void> {
  await vi.waitFor(() => expect(el.querySelector('.v-loader')).toBeNull())
  await nextTick()
}

function chips(el: HTMLElement): (string | undefined)[] {
  return Array.from(el.querySelectorAll('.v-chip')).map((c) => c.textContent?.trim())
}

beforeEach(() => {
  vi.mocked(getActiveTaxonomy).mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('MethodTaxonomyPicker (bug 5 leak 1 -- shared cache warmed on mount)', () => {
  it('mounting the picker alone (no primeMethodTaxonomyCatalog call) warms directionLabel for a catalog-only direction', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValueOnce({
      directions: [
        {
          id: 'd1',
          value: 'custom_vwxosjci',
          label: 'Гвоздестояние',
          description: '',
          display_order: 0,
          is_active: true,
          source: 'custom',
          styles: [],
        },
      ],
    })

    await settled(mount([]))

    expect(directionLabel('custom_vwxosjci')).toBe('Гвоздестояние')
  })

  it('mounting the picker also warms flattenMethods for a catalog-only style (leak 2)', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValueOnce({
      directions: [
        {
          id: 'd2',
          value: 'custom_abcxyz01',
          label: 'Йога тест',
          description: '',
          display_order: 0,
          is_active: true,
          source: 'custom',
          styles: [
            {
              id: 's1',
              direction_id: 'd2',
              value: 'custom_l40lb6fj',
              label: 'Продвинутый',
              display_order: 0,
              is_active: true,
              source: 'custom',
            },
          ],
        },
      ],
    })

    await settled(mount([]))

    const flattened = flattenMethods({
      directions: ['custom_abcxyz01'],
      styles: { custom_abcxyz01: ['custom_l40lb6fj'] },
      customEnabled: false,
      customText: '',
      custom: [],
    })

    expect(flattened).toEqual(['Йога тест — Продвинутый'])
  })
})

// =============================================================================
// PROMPT №503 commit 2: a value cold-parsed as "custom" against a not-yet-warm
// catalog must reparse to its real chip once the catalog resolves, even
// though the incoming modelValue TEXT never changes between the cold and
// warm parse (that's the whole trap -- sameSet() alone can't tell the two
// apart). This is the exact mechanism behind the owner's decisive repro: the
// acupuncture value (the direction mocked and mounted in the test below)
// already exists as a real catalog chip, yet rendered in the free-text box
// because the picker's immediate watch always fires before the catalog answers.
// =============================================================================
describe('MethodTaxonomyPicker (PROMPT №503 commit 2 -- reparse on catalog warm-up)', () => {
  it('a value that cold-parses as custom becomes the matched, active chip once the catalog resolves', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValueOnce({
      directions: [
        {
          id: 'd3',
          value: 'custom_iglo01',
          label: 'Иглоукалывание',
          description: '',
          display_order: 0,
          is_active: true,
          source: 'custom',
          styles: [],
        },
      ],
    })

    const el = mount(['Иглоукалывание'])

    // The immediate watch has parsed against a catalog that has no such row.
    expect(el.querySelector('.v-loader')).not.toBeNull()

    await settled(el)

    // Reparsed: free-text box gone, the real catalog chip is active instead.
    expect(el.querySelector('.mtp__other')).toBeNull()
    const chips = Array.from(el.querySelectorAll('.v-chip'))
    const matched = chips.find((c) => c.textContent?.trim() === 'Иглоукалывание')
    expect(matched).toBeTruthy()
    expect(matched?.className).toContain('v-chip--active')
  })
})

describe('MethodTaxonomyPicker -- the catalog states (FE-374)', () => {
  const STORED = ['Йога', 'Йога — Хатха-йога', 'Гвозди']
  const CATALOG = catalogOf(['yoga', 'Йога', [['hatha', 'Хатха-йога']]])

  it('shows a loader and nothing to choose while the catalog is on its way, and emits nothing', async () => {
    vi.mocked(getActiveTaxonomy).mockReturnValue(new Promise(() => {}))
    const el = mount(STORED)
    await nextTick()

    expect(el.querySelector('.v-loader')).not.toBeNull()
    expect(chips(el)).toEqual([])
    expect(el.querySelector('.mtp__other')).toBeNull()
    expect(emitted).not.toHaveBeenCalled()
  })

  it('a failed catalog is an error with «Повторить», which brings the chips', async () => {
    vi.mocked(getActiveTaxonomy).mockRejectedValueOnce(new Error('boom'))
    const el = mount([])
    await vi.waitFor(() => expect(el.textContent).toContain('Ошибка загрузки'))
    expect(chips(el)).toEqual([])

    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Повторить'))
      ?.click()

    await vi.waitFor(() => expect(chips(el)).toContain('Йога'))
    expect(el.textContent).not.toContain('Ошибка загрузки')
    expect(emitted).not.toHaveBeenCalled()
  })

  it('readonly without the catalog still reads the stored strings', async () => {
    vi.mocked(getActiveTaxonomy).mockRejectedValue(new Error('boom'))
    const el = mount(STORED, { readonly: true })
    await vi.waitFor(() => expect(getActiveTaxonomy).toHaveBeenCalled())
    await nextTick()

    expect(chips(el)).toEqual(STORED)
    expect(el.textContent).not.toContain('Ошибка загрузки')
  })

  it('an empty catalog says so and still takes own variants through the search', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(catalogOf())
    const el = mount([])
    await settled(el)

    expect(el.textContent).toContain('В справочнике пока нет направлений.')
    expect(chips(el)).toEqual([])
    expect(el.querySelector('.mtp__search')).not.toBeNull()
  })

  it('FE-192: readonly reads a stored catalog value as its row; the editable picker keeps it as own text', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    const shown = mount(['yoga — hatha'], { readonly: true })
    await vi.waitFor(() => expect(chips(shown)).toEqual(['Йога', 'Хатха-йога']))

    const editable = mount(['yoga — hatha'])
    await settled(editable)
    expect(chips(editable)).toContain('yoga — hatha')
    expect(chips(editable)).not.toContain('Хатха-йога')
  })

  it('readonly gives a string no row took a chip of its own', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    const el = mount([...STORED, 'Свечи'], { readonly: true })

    // Readonly has no loader to wait out: the stored strings give way to the chips.
    await vi.waitFor(() => expect(chips(el)).toEqual(['Йога', 'Гвозди', 'Свечи', 'Хатха-йога']))
  })
})

describe('MethodTaxonomyPicker -- search with suggestions (FE-490)', () => {
  const CATALOG = catalogOf(
    ['yoga', 'Йога', [['hatha', 'Хатха-йога']]],
    ['gestalt', 'Гештальт-терапія', []],
  )

  async function type(el: HTMLElement, text: string): Promise<void> {
    const input = el.querySelector('input') as HTMLInputElement
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }

  function rowTexts(el: HTMLElement): (string | undefined)[] {
    return Array.from(el.querySelectorAll('.mtp__row')).map((r) => r.textContent?.trim())
  }

  async function mountReady(modelValue: string[] = []): Promise<HTMLElement> {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(CATALOG)
    const el = mount(modelValue)
    await settled(el)
    return el
  }

  it('suggests nothing for one letter', async () => {
    const el = await mountReady()
    await type(el, 'г')
    expect(rowTexts(el)).toEqual([])
  })

  it('suggests from two letters, ignoring case and hyphens, and a pick marks the method', async () => {
    const el = await mountReady()
    await type(el, 'ГЕШТ')
    expect(rowTexts(el)[0]).toBe('Гештальт-терапія')
    await type(el, 'хатхайога')
    expect(rowTexts(el)[0]).toBe('Йога — Хатха-йога')
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    expect(emitted).toHaveBeenLastCalledWith(['Йога — Хатха-йога'])
    await nextTick()
    expect((el.querySelector('input') as HTMLInputElement).value).toBe('')
  })

  it('offers a text the catalog lacks as an own variant, and several can be added', async () => {
    const el = await mountReady()
    await type(el, 'Свечи')
    expect(rowTexts(el)).toEqual(['Добавить «Свечи» своим вариантом'])
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    await type(el, 'Гвозди')
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    expect(emitted).toHaveBeenLastCalledWith(['Свечи', 'Гвозди'])
  })

  it('removes an own variant with a tap on its chip', async () => {
    const el = await mountReady(['Свечи', 'Гвозди'])
    const chip = Array.from(el.querySelectorAll('.v-chip')).find((c) =>
      c.textContent?.includes('Свечи'),
    ) as HTMLElement
    chip.click()
    expect(emitted).toHaveBeenLastCalledWith(['Гвозди'])
  })

  it('stops at 20 methods', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `Свой ${i}`)
    const el = await mountReady(twenty)
    await type(el, 'Ещё один')
    expect(rowTexts(el)).toEqual([])
    expect(el.textContent).toContain('не больше 20')
  })

  function chipByText(el: HTMLElement, text: string): HTMLElement {
    return Array.from(el.querySelectorAll('.v-chip')).find(
      (c) => c.textContent?.trim() === text,
    ) as HTMLElement
  }

  const OWN_19 = Array.from({ length: 19 }, (_, i) => `Свой ${i}`)
  const OWN_18 = OWN_19.slice(0, 18)

  async function mountYoga(modelValue: string[]): Promise<HTMLElement> {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(
      catalogOf([
        'yoga',
        'Йога',
        [
          ['hatha', 'Хатха-йога'],
          ['vinyasa', 'Виньяса'],
        ],
      ]),
    )
    const el = mount(modelValue)
    await settled(el)
    return el
  }

  it('a direction chip adds nothing at 20', async () => {
    const el = await mountYoga(OWN_19.concat('Свой 19'))
    chipByText(el, 'Йога').click()
    expect(emitted).not.toHaveBeenCalled()
  })

  it('a new style adds nothing at 20, but replaces its bare direction entry', async () => {
    const full = await mountYoga(['Йога — Хатха-йога', ...OWN_19])
    chipByText(full, 'Виньяса').click()
    expect(emitted).not.toHaveBeenCalled()
    app?.unmount()
    host?.remove()

    const bare = await mountYoga(['Йога', ...OWN_19])
    chipByText(bare, 'Хатха-йога').click()
    expect(emitted).toHaveBeenLastCalledWith(['Йога — Хатха-йога', ...OWN_19])
  })

  it('at 19 an own variant still goes in', async () => {
    const el = await mountYoga(OWN_19)
    await type(el, 'Двадцатый')
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    expect(emitted).toHaveBeenLastCalledWith([...OWN_19, 'Двадцатый'])
  })

  it('at 20 the catalog stays silent and the limit note shows under the field', async () => {
    const el = await mountYoga(OWN_19.concat('Свой 19'))
    await type(el, 'йог')
    expect(rowTexts(el)).toEqual([])
    expect(el.querySelector('.mtp__search .mtp__note')?.textContent).toContain('не больше 20')
  })

  it('does not offer an own variant the master already has', async () => {
    const el = await mountYoga(['Свечи'])
    await type(el, 'свечи')
    expect(rowTexts(el)).toEqual([])
  })

  it('cuts an own variant to 200 characters', async () => {
    const el = await mountYoga([])
    await type(el, 'я'.repeat(250))
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    expect(emitted).toHaveBeenLastCalledWith(['я'.repeat(200)])
  })

  it('Enter adds the only suggestion and a second Enter does not take it off', async () => {
    const el = await mountYoga([])
    await type(el, 'виньяс')
    const input = el.querySelector('input') as HTMLInputElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(emitted).toHaveBeenLastCalledWith(['Йога — Виньяса'])
    await nextTick()
    emitted.mockClear()
    await type(el, 'виньяс')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(emitted).not.toHaveBeenCalled()
    expect(chipByText(el, 'Виньяса').className).toContain('v-chip--active')
  })

  it('a tap on a chosen suggestion takes it off', async () => {
    const el = await mountYoga(['Йога — Виньяса'])
    await type(el, 'виньяс')
    ;(el.querySelector('.mtp__row') as HTMLElement).click()
    expect(emitted).toHaveBeenLastCalledWith(['Йога'])
  })

  it('a partial match still lets the master add the typed text as their own', async () => {
    const el = await mountYoga([])
    await type(el, 'Виньяс')
    expect(rowTexts(el)).toEqual(['Йога — Виньяса', 'Добавить «Виньяс» своим вариантом'])
    await type(el, 'виньяса')
    expect(rowTexts(el)).toEqual(['Йога — Виньяса'])
  })

  it('an exact match offers no own variant', async () => {
    const el = await mountYoga([])
    await type(el, 'Йога')
    expect(rowTexts(el)).toEqual(['Йога', 'Йога — Хатха-йога'])
  })

  it('without allowCustom the search offers no own variant', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(catalogOf(['yoga', 'Йога']))
    const el = mount([], { allowCustom: false })
    await settled(el)
    await type(el, 'Свечи')
    expect(rowTexts(el)).toEqual([])
  })

  it('text left in the field with no match becomes an own variant on leaving it', async () => {
    const el = await mountYoga([])
    await type(el, 'Свечи')
    ;(el.querySelector('input') as HTMLInputElement).dispatchEvent(new FocusEvent('blur'))
    expect(emitted).toHaveBeenLastCalledWith(['Свечи'])
  })

  it('text that has suggestions is not taken on leaving the field', async () => {
    const el = await mountYoga([])
    await type(el, 'Виньяс')
    ;(el.querySelector('input') as HTMLInputElement).dispatchEvent(new FocusEvent('blur'))
    expect(emitted).not.toHaveBeenCalled()
  })

  it('finds a direction by the catalog label too', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(catalogOf(['yoga', 'Studio Yoga']))
    const el = mount([])
    await settled(el)
    await type(el, 'studio')
    expect(rowTexts(el)[0]).toBe('Йога')
  })

  it('the search field takes 200 characters at most', async () => {
    const el = await mountYoga(OWN_18)
    expect(el.querySelector('input')?.getAttribute('maxlength')).toBe('200')
  })

  it('Enter on the only suggestion, a direction already chosen, keeps it chosen', async () => {
    vi.mocked(getActiveTaxonomy).mockResolvedValue(catalogOf(['gestalt', 'Гештальт']))
    const el = mount(['Гештальт'])
    await settled(el)
    await type(el, 'гешт')
    ;(el.querySelector('input') as HTMLInputElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    )
    expect(emitted).not.toHaveBeenCalled()
  })
})
