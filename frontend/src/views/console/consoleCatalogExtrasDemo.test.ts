// =============================================================================
// VELO Frontend -- the icon, description and counts of a demo build (FE-271, BE-261)
// =============================================================================
//
// The catalog screen with __FINANCE_DEMO__ on, and that a normal build shows
// none of it. The data layers are mocked (@/api/taxonomy,
// @/api/adminCatalogExtras) and so are the role's levels; the invented values
// are checked at the end. The screen without extras is
// ConsoleCatalogView.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import ConsoleCatalogView from '@/views/console/ConsoleCatalogView.vue'
import * as extrasApi from '@/api/adminCatalogExtras'
import * as taxonomyApi from '@/api/taxonomy'
import type { TaxonomyDirectionItem } from '@/api/taxonomy'
import {
  demoCatalogExtras,
  demoSaveDirectionExtras,
} from '@/components/console/content/catalogExtrasDemo'
import { notifySessionEnd } from '@/platform/session'

vi.mock('@/api/taxonomy')
vi.mock('@/api/adminCatalogExtras')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: toastSuccess }),
}))

vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(false), medium: ref(false) }) }
})

const DIRECTION: TaxonomyDirectionItem = {
  id: 'dir_a',
  value: 'meditation',
  label: 'Медитация',
  description: '',
  display_order: 1,
  is_active: true,
  source: 'seed',
  styles: [
    {
      id: 'st_1',
      direction_id: 'dir_a',
      value: 'vipassana',
      label: 'Випассана',
      display_order: 1,
      is_active: true,
      source: 'seed',
    },
    {
      id: 'st_2',
      direction_id: 'dir_a',
      value: 'metta',
      label: 'Метта',
      display_order: 2,
      is_active: true,
      source: 'seed',
    },
  ],
}

const EXTRAS: extrasApi.CatalogExtras = {
  directions: [
    { direction_id: 'dir_a', icon: null, description: 'Про внимание.', practices_count: 214 },
  ],
  styles: [{ style_id: 'st_1', practices_count: 82, masters_count: 4 }],
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 3; n++) await nextTick()
}

async function mount(): Promise<void> {
  // The tab of the catalog rides the URL, so the screen needs a router.
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  await router.push('/')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleCatalogView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const testid = (id: string): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
/** The counts beside the name of the first direction. */
const counts = (): string =>
  text(testid('direction-item')?.querySelector('.catalog-list__meta:last-child'))
const headers = (): string[] =>
  Array.from(host?.querySelectorAll('[role="columnheader"]') ?? [], text)
const rows = (): string[][] =>
  Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? [], (row) =>
    Array.from(row.querySelectorAll('[role="cell"]'), text),
  )

function control<T extends HTMLElement>(label: string): T {
  const named = Array.from(host?.querySelectorAll('label') ?? []).find((l) => text(l) === label)
  const found = named ? document.getElementById(named.htmlFor) : null
  if (!found) throw new Error(`no field ${label}`)
  return found as T
}
const icon = (): HTMLSelectElement => control<HTMLSelectElement>('Иконка')
const description = (): HTMLTextAreaElement =>
  control<HTMLTextAreaElement>('Описание для участников')

async function fill(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  el.value = value
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input'))
  await flush()
}

const save = (): HTMLButtonElement => testid('direction-save') as HTMLButtonElement
async function press(): Promise<void> {
  save().click()
  await flush()
}

async function refetch(): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key: adminKeys.catalogExtras() })
    .catch(() => {})
  await flush()
}

beforeEach(() => {
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(taxonomyApi.getFullTaxonomy)
    .mockReset()
    .mockResolvedValue({ directions: [DIRECTION] })
  vi.mocked(taxonomyApi.updateTaxonomyDirection).mockReset().mockResolvedValue(DIRECTION)
  vi.mocked(extrasApi.getCatalogExtras).mockReset().mockResolvedValue(EXTRAS)
  vi.mocked(extrasApi.saveDirectionExtras).mockReset().mockResolvedValue()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no icon, description or counts and asks for none', async () => {
    await mount()

    expect(counts()).toBe('2 стиля')
    expect(headers()).toEqual(['Стиль', 'Порядок', 'Виден', 'Действия'])
    expect(testid('direction-icon')).toBeNull()
    expect(host?.querySelector('textarea')).toBeNull()
    expect(testid('catalog-demo-badge')).toBeNull()
    expect(extrasApi.getCatalogExtras).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
  })

  it('shows the counts, the icon and the description, marked as demo data', async () => {
    await mount()

    expect(text(testid('catalog-demo-badge'))).toBe('Демо-данные')
    expect(counts()).toBe('2 стиля · 214 практик')
    expect(headers()).toEqual(['Стиль', 'Порядок', 'Практик', 'Мастеров', 'Виден', 'Действия'])
    // A style the answer leaves out has no figures.
    expect(rows().map((cells) => cells.slice(2, 4))).toEqual([
      ['82', '4'],
      ['—', '—'],
    ])
    expect(icon().value).toBe('own')
    expect(Array.from(icon().options, (o) => o.text)).toContain('Как у направления')
    expect(description().value).toBe('Про внимание.')
    expect(save().disabled).toBe(true)
  })

  it('saves a new icon and description without touching the catalog', async () => {
    await mount()

    await fill(icon(), 'yoga')
    await fill(description(), '  Новое описание.  ')
    await press()

    expect(extrasApi.saveDirectionExtras).toHaveBeenCalledWith('dir_a', {
      icon: 'yoga',
      description: 'Новое описание.',
    })
    expect(taxonomyApi.updateTaxonomyDirection).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledTimes(1)
  })

  it('goes back to the own icon with a null', async () => {
    vi.mocked(extrasApi.getCatalogExtras).mockResolvedValue({
      ...EXTRAS,
      directions: EXTRAS.directions.map((direction) => ({ ...direction, icon: 'yoga' })),
    })
    await mount()
    expect(icon().value).toBe('yoga')

    await fill(icon(), 'own')
    await press()

    expect(extrasApi.saveDirectionExtras).toHaveBeenCalledWith('dir_a', { icon: null })
  })

  it('sends the name to the catalog and leaves unchanged extras alone', async () => {
    await mount()

    await fill(control<HTMLInputElement>('Название'), 'Созерцание')
    await press()

    expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledWith('dir_a', {
      label: 'Созерцание',
    })
    expect(extrasApi.saveDirectionExtras).not.toHaveBeenCalled()
  })

  it('says when the extras could not be saved', async () => {
    vi.mocked(extrasApi.saveDirectionExtras).mockRejectedValue(new Error('down'))
    await mount()

    await fill(description(), 'Другое')
    await press()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(description().value).toBe('Другое')
  })

  it('takes extras that arrive after the direction is open', async () => {
    let answer: (extras: extrasApi.CatalogExtras) => void = () => {}
    vi.mocked(extrasApi.getCatalogExtras).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    await mount()
    expect(testid('direction-icon')).toBeNull()
    expect(counts()).toBe('2 стиля')

    answer(EXTRAS)
    await flush()

    expect(description().value).toBe('Про внимание.')
    expect(save().disabled).toBe(true)
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(extrasApi.getCatalogExtras).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(text(testid('extras-failed'))).toContain('Не удалось загрузить')
    expect(headers()).toEqual(['Стиль', 'Порядок', 'Виден', 'Действия'])

    testid('extras-failed')?.querySelector('button')?.click()
    await flush()

    expect(testid('extras-failed')).toBeNull()
    expect(description().value).toBe('Про внимание.')
  })

  it('keeps the figures when a refetch fails, and says so once', async () => {
    await mount()
    vi.mocked(extrasApi.getCatalogExtras).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(counts()).toContain('214 практик')
    expect(description().value).toBe('Про внимание.')
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('lets a role that only views the catalog read them', async () => {
    mockRoleLevels({ catalog: 'view' })
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(icon().disabled).toBe(true)
    expect(description().disabled).toBe(true)
    expect(testid('direction-save')).toBeNull()
  })
})

describe('the invented extras', () => {
  it('count a direction from its styles and keep a change', async () => {
    const before = await demoCatalogExtras()
    const [direction] = before.directions
    const ofStyles = before.styles.reduce((sum, usage) => sum + usage.practices_count, 0)
    expect(before.styles.map((usage) => usage.style_id)).toEqual(['st_1', 'st_2'])
    expect(direction?.practices_count).toBeGreaterThanOrEqual(ofStyles)
    expect(direction?.icon).toBeNull()
    expect(direction?.description).toContain('Медитация')

    demoSaveDirectionExtras('dir_a', { icon: 'yoga' })
    demoSaveDirectionExtras('dir_a', { description: '' })

    const [after] = (await demoCatalogExtras()).directions
    expect(after).toMatchObject({ icon: 'yoga', description: '' })
  })

  it("forget a change when the session ends: it is not the next admin's", async () => {
    demoSaveDirectionExtras('dir_a', { icon: 'yoga', description: 'By the one who left' })

    notifySessionEnd('logout')

    const [direction] = (await demoCatalogExtras()).directions
    expect(direction?.icon).toBeNull()
    expect(direction?.description).toContain('Медитация')
  })
})
