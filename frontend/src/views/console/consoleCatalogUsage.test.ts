// =============================================================================
// VELO Frontend -- the description and the usage counts of the catalog (FE-271, BE-261)
// =============================================================================
//
// What GET /admin/taxonomy tells beside the names: how many practices and
// masters use a direction or a style, and a direction's description, which the
// panel edits as the admins' internal note (FE-541). The data layer is mocked
// (@/api/taxonomy). The rest of the screen is ConsoleCatalogView.test.ts.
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
import * as taxonomyApi from '@/api/taxonomy'
import type { AdminTaxonomyDirectionItem } from '@/api/taxonomy'

vi.mock('@/api/taxonomy')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: toastSuccess }),
}))

vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(false), medium: ref(false) }) }
})

const DIRECTION: AdminTaxonomyDirectionItem = {
  id: 'dir_a',
  value: 'meditation',
  label: 'Медитация',
  description: 'Про внимание.',
  display_order: 1,
  is_active: true,
  source: 'seed',
  practices_count: 214,
  masters_count: 9,
  styles: [
    {
      id: 'st_1',
      direction_id: 'dir_a',
      value: 'vipassana',
      label: 'Випассана',
      display_order: 1,
      is_active: true,
      source: 'seed',
      practices_count: 82,
      masters_count: 4,
    },
    {
      id: 'st_2',
      direction_id: 'dir_a',
      value: 'metta',
      label: 'Метта',
      display_order: 2,
      is_active: true,
      source: 'seed',
      practices_count: 0,
      masters_count: 0,
    },
  ],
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
const description = (): HTMLTextAreaElement =>
  control<HTMLTextAreaElement>('Внутренняя заметка для админов')

async function fill(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flush()
}

const save = (): HTMLButtonElement => testid('direction-save') as HTMLButtonElement
async function press(): Promise<void> {
  save().click()
  await flush()
}

/** The server's catalog holds this description from now on. */
function serve(text: string): void {
  vi.mocked(taxonomyApi.getFullTaxonomy).mockResolvedValue({
    directions: [{ ...DIRECTION, description: text }],
  })
}

/** Read the catalog again, as a return to the app does. */
async function refetch(): Promise<void> {
  await useQueryCache(pinia).invalidateQueries({ key: adminKeys.taxonomy() })
  await flush()
}

beforeEach(() => {
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(taxonomyApi.getFullTaxonomy)
    .mockReset()
    .mockResolvedValue({ directions: [DIRECTION] })
  vi.mocked(taxonomyApi.updateTaxonomyDirection)
    .mockReset()
    .mockImplementation(async (_id, body) => {
      if (body.description != null) serve(body.description)
      return DIRECTION
    })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the usage counts', () => {
  it('stand beside a direction and in the columns of its styles', async () => {
    await mount()

    expect(counts()).toBe('2 стиля · 214 практик · 9 мастеров')
    expect(headers()).toEqual(['Стиль', 'Порядок', 'Практик', 'Мастеров', 'Виден', 'Действия'])
    expect(rows().map((cells) => cells.slice(2, 4))).toEqual([
      ['82', '4'],
      ['0', '0'],
    ])
  })
})

describe('the description of a direction', () => {
  it('is saved trimmed, alone when nothing else changed', async () => {
    await mount()
    expect(description().value).toBe('Про внимание.')
    expect(save().disabled).toBe(true)

    await fill(description(), '  Новое описание.  ')
    await press()

    expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledTimes(1)
    expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledWith('dir_a', {
      description: 'Новое описание.',
    })
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(description().value).toBe('Новое описание.')
    expect(save().disabled).toBe(true)
  })

  it('goes in one request with a new name', async () => {
    await mount()

    await fill(control<HTMLInputElement>('Название'), 'Созерцание')
    await fill(description(), 'Другое')
    await press()

    expect(vi.mocked(taxonomyApi.updateTaxonomyDirection).mock.calls).toEqual([
      ['dir_a', { label: 'Созерцание', description: 'Другое' }],
    ])
  })

  it('is cleared by an empty field', async () => {
    await mount()

    await fill(description(), '')
    await press()

    expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledWith('dir_a', { description: '' })
    expect(description().value).toBe('')
  })

  it('stays in the field when the save fails', async () => {
    vi.mocked(taxonomyApi.updateTaxonomyDirection).mockRejectedValue(new Error('down'))
    await mount()

    await fill(description(), 'Другое')
    await press()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(description().value).toBe('Другое')
    expect(save().disabled).toBe(false)
  })

  it("follows another admin's change while it is not edited, and keeps an edit", async () => {
    await mount()
    serve('Чужая правка')
    await refetch()
    expect(description().value).toBe('Чужая правка')
    expect(save().disabled).toBe(true)

    await fill(description(), 'Моя правка')
    serve('Ещё одна чужая')
    await refetch()
    expect(description().value).toBe('Моя правка')
  })

  it("follows another admin's change once the edit is typed back", async () => {
    await mount()
    await fill(description(), 'Моя правка')
    await fill(description(), 'Про внимание.')

    serve('Чужая правка')
    await refetch()

    expect(description().value).toBe('Чужая правка')
    expect(save().disabled).toBe(true)
  })

  it("follows another admin's change again once the edit is saved", async () => {
    await mount()
    await fill(description(), 'Моя правка')
    await press()

    serve('Чужая правка')
    await refetch()

    expect(description().value).toBe('Чужая правка')
    expect(save().disabled).toBe(true)
  })

  it('is read, not edited, by a role that only views the catalog', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ catalog: 'view' })
    await mount()
    await roleLevelsReceived()
    await flush()

    expect(description().value).toBe('Про внимание.')
    expect(description().disabled).toBe(true)
    expect(testid('direction-save')).toBeNull()
  })
})
