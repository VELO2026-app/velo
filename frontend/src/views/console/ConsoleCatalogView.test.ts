// =============================================================================
// VELO Frontend -- ConsoleCatalogView screen tests (FE-262, slice 3)
// =============================================================================
//
// The catalog is one Colada query (getFullTaxonomy) and four writes, all in
// @/api/taxonomy -- the seam mocked here. `catalog` below is the "server":
// getFullTaxonomy answers with it, and a test that expects a write to show up
// changes it before the write resolves, so what the screen shows after the
// write is what the refetch returned, not local state. The screen mounts with
// a real Pinia and Colada, as in production.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import ConsoleCatalogView from '@/views/console/ConsoleCatalogView.vue'
import { setLocale, t } from '@/locales'
import * as accessApi from '@/api/adminAccess'
import * as taxonomyApi from '@/api/taxonomy'
import * as kindsApi from '@/api/serviceKinds'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import * as topicsApi from '@/api/topics'
import type { AdminTopic } from '@/api/topics'
import { ApiNetworkError, ApiResponseError, ApiTimeoutError } from '@/api/client'
import type { AdminTaxonomyDirectionItem, AdminTaxonomyStyleItem } from '@/api/taxonomy'

vi.mock('@/api/taxonomy')
// The other tabs (FE-396, FE-382).
vi.mock('@/api/serviceKinds')
vi.mock('@/api/topics')

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: toastSuccess }),
}))

function style(overrides: Partial<AdminTaxonomyStyleItem>): AdminTaxonomyStyleItem {
  return {
    id: 'st_0',
    direction_id: 'dir_a',
    value: 'style',
    label: 'Стиль',
    display_order: 0,
    is_active: true,
    source: 'seed',
    practices_count: 0,
    masters_count: 0,
    ...overrides,
  }
}

function direction(overrides: Partial<AdminTaxonomyDirectionItem>): AdminTaxonomyDirectionItem {
  return {
    id: 'dir_0',
    value: 'direction',
    label: 'Направление',
    description: '',
    display_order: 0,
    is_active: true,
    source: 'seed',
    practices_count: 0,
    masters_count: 0,
    styles: [],
    ...overrides,
  }
}

const DIR_A = direction({
  id: 'dir_a',
  label: 'Медитация',
  display_order: 3,
  styles: [
    style({ id: 'st_a1', direction_id: 'dir_a', label: 'Випассана', display_order: 1 }),
    style({ id: 'st_a2', direction_id: 'dir_a', label: 'Метта', display_order: 2 }),
  ],
})
const DIR_B = direction({
  id: 'dir_b',
  label: 'Йога',
  is_active: false,
  styles: [style({ id: 'st_b1', direction_id: 'dir_b', label: 'Нидра', is_active: false })],
})
const DIR_C = direction({ id: 'dir_c', label: 'Дыхание', styles: [] })

// The window width classes (composables/useConsoleWidth.ts):
// happy-dom is 1024 px wide, so the test sets them. Default: the wide layout.
const width = vi.hoisted(() => ({ narrow: false, medium: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow), medium: ref(width.medium) }) }
})

/** The slug the API accepts (backend admin/taxonomy/schemas.py SlugStr). */
const SLUG = /^[a-z][a-z0-9_]{1,49}$/

/** The server's catalog; a test changes it to say what a write did. */
let catalog: AdminTaxonomyDirectionItem[]

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

let router: Router

async function mount(url = '/'): Promise<void> {
  // The tab of the catalog rides the URL, so the screen needs a router.
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  await router.push(url)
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
}

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mountAndLoad(url = '/'): Promise<void> {
  await mount(url)
  await flush()
}

/** The input a label names (the labels of the hidden-label inputs count). */
function field(label: string): HTMLInputElement {
  const el = Array.from(host?.querySelectorAll('label') ?? []).find(
    (l) => l.textContent?.trim() === label,
  )
  const input = el ? document.getElementById(el.htmlFor) : null
  if (!(input instanceof HTMLInputElement)) throw new Error(`no field ${label}`)
  return input
}
function type(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
function button(text: string): HTMLButtonElement {
  const el = Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === text,
  )
  if (!el) throw new Error(`no button ${text}`)
  return el
}
function byLabel(label: string): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!el) throw new Error(`no control ${label}`)
  return el
}
function directionItems(): string[] {
  return Array.from(host?.querySelectorAll('[data-testid="direction-item"]') ?? []).map((el) =>
    Array.from(el.querySelectorAll('span'))
      .map((s) => s.textContent?.trim())
      .join(' | '),
  )
}
function selectedDirection(): string | undefined {
  return host
    ?.querySelector('[data-testid="direction-item"][aria-current="true"] span')
    ?.textContent?.trim()
}
function styleRows(): string[] {
  return Array.from(
    host?.querySelectorAll('[role="table"] [data-testid="console-table-row"]') ?? [],
  ).map((row) => {
    const cells = Array.from(row.querySelectorAll('[role="cell"]'))
    // The switch is looked for in the row: the columns of the counts sit before it.
    return `${cells[0]?.textContent?.trim()} #${cells[1]?.textContent?.trim()} ${
      row.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true' ? 'on' : 'off'
    }`
  })
}
async function click(el: HTMLElement): Promise<void> {
  el.click()
  await flush()
}

beforeEach(() => {
  width.narrow = false
  width.medium = false
  catalog = [DIR_A, DIR_B, DIR_C]
  vi.mocked(taxonomyApi.getFullTaxonomy)
    .mockReset()
    .mockImplementation(async () => ({ directions: catalog }))
  vi.mocked(taxonomyApi.createTaxonomyDirection).mockReset()
  vi.mocked(taxonomyApi.createTaxonomyStyle).mockReset()
  vi.mocked(taxonomyApi.updateTaxonomyDirection).mockReset()
  vi.mocked(taxonomyApi.updateTaxonomyStyle).mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(async () => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  await setLocale('ru')
})

describe('ConsoleCatalogView', () => {
  describe('reading', () => {
    it('lists the directions with their style count and opens the first one with its styles', async () => {
      await mountAndLoad()

      expect(directionItems()).toEqual([
        'Медитация | 2 стиля · 0 практик · 0 мастеров',
        'Йога | Скрыто | 1 стиль · 0 практик · 0 мастеров',
        'Дыхание | 0 стилей · 0 практик · 0 мастеров',
      ])
      expect(selectedDirection()).toBe('Медитация')
      expect(field('Название').value).toBe('Медитация')
      expect(field('Порядок в каталоге').value).toBe('3')
      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on'])
    })

    it('picking a direction opens it; a hidden one shows its hidden styles as off', async () => {
      await mountAndLoad()

      await click(
        host?.querySelectorAll<HTMLElement>('[data-testid="direction-item"]')[1] as HTMLElement,
      )

      expect(selectedDirection()).toBe('Йога')
      expect(field('Название').value).toBe('Йога')
      expect(
        host
          ?.querySelector('[role="switch"][aria-label="Виден мастерам"]')
          ?.getAttribute('aria-checked'),
      ).toBe('false')
      expect(styleRows()).toEqual(['Нидра #0 off'])
    })

    it('on a narrow screen the directions are a row above the open one, and still pick', async () => {
      width.narrow = true
      await mountAndLoad()

      expect(host?.querySelector('[data-testid="catalog-stacked"]')).not.toBeNull()
      expect(host?.querySelector('.console-split')).toBeNull()
      expect(selectedDirection()).toBe('Медитация')

      await click(
        host?.querySelectorAll<HTMLElement>('[data-testid="direction-item"]')[1] as HTMLElement,
      )

      expect(selectedDirection()).toBe('Йога')
      expect(field('Название').value).toBe('Йога')
    })

    it('names the directions and styles in the live locale, and the name field keeps the stored label', async () => {
      // The catalog serves the ru storage canon. A seeded value reads as the
      // app shows it; a promoted direction (random slug) through its ru label.
      catalog = [
        direction({
          id: 'dir_med',
          value: 'meditation',
          label: 'Медитация',
          styles: [
            style({
              id: 'st_silence',
              direction_id: 'dir_med',
              value: 'silence',
              label: 'Медитация молчания',
            }),
          ],
        }),
        direction({ id: 'dir_th', value: 'custom_n8xq7g2q', label: 'Терапия', source: 'custom' }),
      ]
      await setLocale('uk')
      await mountAndLoad()

      const names = Array.from(host?.querySelectorAll('.catalog-list__name') ?? []).map((el) =>
        el.textContent?.trim(),
      )
      expect(names).toEqual(['Медитація', 'Терапія'])
      expect(host?.querySelector('.catalog-direction .console-card__title')?.textContent).toBe(
        'Медитація',
      )
      expect(styleRows()).toEqual(['Медитація мовчання #0 on'])
      // What the NAME fields edit is the stored label, not the shown one: the
      // shown wording must never travel to the DB.
      expect(field(t('console.catalog.detail.name')).value).toBe('Медитация')
      await click(byLabel(t('console.catalog.styles.edit', { name: 'Медитація мовчання' })))
      expect(field(t('console.catalog.styles.name')).value).toBe('Медитация молчания')
    })

    it('an empty catalog says so', async () => {
      catalog = []
      await mountAndLoad()

      expect(host?.textContent).toContain('В каталоге пока нет направлений')
      expect(host?.querySelector('[data-testid="direction-save"]')).toBeNull()
    })

    it('a failed load shows the error and Retry recovers', async () => {
      vi.mocked(taxonomyApi.getFullTaxonomy).mockRejectedValueOnce(new Error('ECONNRESET'))
      await mountAndLoad()

      expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
        'Не удалось загрузить каталог',
      )

      await click(button('Повторить'))

      expect(host?.querySelector('.v-empty__title')).toBeNull()
      expect(directionItems()).toHaveLength(3)
    })
  })

  describe('background refetch (a return to the app)', () => {
    /** A background refetch of the catalog, as a return to the app does. */
    async function refetchInBackground(): Promise<void> {
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.taxonomy() })
        .catch(() => {})
      await flush()
    }

    it('keeps the tree on screen while it runs, then shows the fresh answer', async () => {
      await mountAndLoad()

      let resolveFresh!: (value: { directions: AdminTaxonomyDirectionItem[] }) => void
      vi.mocked(taxonomyApi.getFullTaxonomy).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve
          }),
      )
      await refetchInBackground()

      expect(host?.querySelector('[data-testid="catalog-loading"]')).toBeNull()
      expect(directionItems()).toHaveLength(3)

      resolveFresh({ directions: [DIR_C] })
      await flush()
      expect(directionItems()).toEqual(['Дыхание | 0 стилей · 0 практик · 0 мастеров'])
      expect(toastError).not.toHaveBeenCalled()
    })

    it('failing again and again is told once, until an answer arrives; the tree stays', async () => {
      await mountAndLoad()
      vi.mocked(taxonomyApi.getFullTaxonomy).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground()
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить каталог')
      expect(directionItems()).toHaveLength(3)
      expect(host?.querySelector('.v-empty__title')).toBeNull()

      vi.mocked(taxonomyApi.getFullTaxonomy).mockImplementation(async () => ({
        directions: catalog,
      }))
      await refetchInBackground()
      vi.mocked(taxonomyApi.getFullTaxonomy).mockImplementation(() =>
        Promise.reject(new Error('down again')),
      )
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(2)
    })
  })

  describe('a direction', () => {
    it('is added last with a valid machine slug, and selected', async () => {
      const created = direction({ id: 'dir_new', label: 'Звук', source: 'custom' })
      vi.mocked(taxonomyApi.createTaxonomyDirection).mockImplementation(async () => {
        catalog = [...catalog, created]
        return created
      })
      await mountAndLoad()

      await click(byTestId('direction-add'))
      type(field('Название направления'), '  Звук ')
      await flush()
      await click(byTestId('direction-add-confirm'))

      const [body] = vi.mocked(taxonomyApi.createTaxonomyDirection).mock.calls[0] ?? []
      // Orders in use are 3, 0, 0: the new direction goes after the largest.
      expect(body).toEqual({ value: expect.stringMatching(SLUG), label: 'Звук', display_order: 4 })
      // The list is the refetched catalog; the new direction is the open one.
      expect(directionItems()).toHaveLength(4)
      expect(selectedDirection()).toBe('Звук')
      expect(toastSuccess).toHaveBeenCalledWith('Направление добавлено')
      expect(host?.querySelector('[data-testid="direction-add-row"]')).toBeNull()
    })

    it('a rejected add tells it, keeps the name typed and adds nothing', async () => {
      vi.mocked(taxonomyApi.createTaxonomyDirection).mockRejectedValue(new Error('boom'))
      await mountAndLoad()

      await click(byTestId('direction-add'))
      type(field('Название направления'), 'Йога')
      await flush()
      await click(byTestId('direction-add-confirm'))

      expect(toastError).toHaveBeenCalledWith('Не удалось добавить направление')
      expect(field('Название направления').value).toBe('Йога')
      expect(directionItems()).toHaveLength(3)
    })

    describe('a retry of one add (FE-255)', () => {
      /**
       * The server as the backend is: `value` is unique, a taken one is a 400.
       * The calls named in `lose` land, but their answer is lost (a timeout);
       * the calls named in `offline` never reach it.
       */
      function directionServer(lose: number[] = [], offline: number[] = []): void {
        let call = 0
        vi.mocked(taxonomyApi.createTaxonomyDirection).mockImplementation(async (body) => {
          call += 1
          if (offline.includes(call)) throw new ApiNetworkError()
          if (catalog.some((d) => d.value === body.value)) {
            throw new ApiResponseError(400, `Direction '${body.value}' already exists`)
          }
          const created = direction({
            id: `dir_new${call}`,
            value: body.value,
            label: body.label,
            display_order: body.display_order ?? 0,
            source: 'custom',
          })
          catalog = [...catalog, created]
          if (lose.includes(call)) throw new ApiTimeoutError()
          return created
        })
      }
      const sentSlugs = (): (string | undefined)[] =>
        vi.mocked(taxonomyApi.createTaxonomyDirection).mock.calls.map(([body]) => body.value)
      const named = (label: string): number => catalog.filter((d) => d.label === label).length

      async function addDirection(label: string): Promise<void> {
        if (!host?.querySelector('[data-testid="direction-add-row"]')) {
          await click(byTestId('direction-add'))
        }
        type(field('Название направления'), label)
        await flush()
        await click(byTestId('direction-add-confirm'))
      }

      it('a retry after a lost answer sends the same slug and makes one direction', async () => {
        directionServer([1])
        await mountAndLoad()

        await addDirection('Звук')
        expect(toastError).toHaveBeenCalledTimes(1)
        await click(byTestId('direction-add-confirm'))

        const [first, second] = sentSlugs()
        expect(second).toBe(first)
        expect(named('Звук')).toBe(1)
        // The refusal of the retry is the first add landing: the screen takes it.
        expect(selectedDirection()).toBe('Звук')
        expect(toastSuccess).toHaveBeenCalledWith('Направление добавлено')
        expect(toastError).toHaveBeenCalledTimes(1)
        expect(host?.querySelector('[data-testid="direction-add-row"]')).toBeNull()
      })

      it('a retry that fails too keeps the slug until one is answered', async () => {
        directionServer([1], [2])
        await mountAndLoad()

        await addDirection('Звук')
        await click(byTestId('direction-add-confirm'))
        await click(byTestId('direction-add-confirm'))

        expect(new Set(sentSlugs()).size).toBe(1)
        expect(named('Звук')).toBe(1)
        expect(selectedDirection()).toBe('Звук')
      })

      it('a changed name is a new add with a new slug', async () => {
        directionServer([1])
        await mountAndLoad()

        await addDirection('Звук')
        await addDirection('Звуки')

        const [first, second] = sentSlugs()
        expect(second).not.toBe(first)
        expect(second).toMatch(SLUG)
      })

      it('the next add after a landed one takes a new slug', async () => {
        directionServer()
        await mountAndLoad()

        await addDirection('Звук')
        await addDirection('Звук')

        const [first, second] = sentSlugs()
        expect(second).not.toBe(first)
        expect(named('Звук')).toBe(2)
      })

      it('a refused retry whose slug the server does not hold stays an error', async () => {
        vi.mocked(taxonomyApi.createTaxonomyDirection)
          .mockRejectedValueOnce(new ApiTimeoutError())
          .mockRejectedValueOnce(new ApiResponseError(400, 'Bad request'))
        await mountAndLoad()

        await addDirection('Звук')
        await click(byTestId('direction-add-confirm'))

        expect(toastError).toHaveBeenCalledTimes(2)
        expect(toastSuccess).not.toHaveBeenCalled()
        expect(field('Название направления').value).toBe('Звук')
        expect(directionItems()).toHaveLength(3)
      })
    })

    it('from the keyboard: Enter adds, Escape closes the form', async () => {
      const created = direction({ id: 'dir_new', label: 'Звук', source: 'custom' })
      vi.mocked(taxonomyApi.createTaxonomyDirection).mockImplementation(async () => {
        catalog = [...catalog, created]
        return created
      })
      await mountAndLoad()

      await click(byTestId('direction-add'))
      field('Название направления').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
      await flush()
      expect(host?.querySelector('[data-testid="direction-add-row"]')).toBeNull()

      await click(byTestId('direction-add'))
      type(field('Название направления'), 'Звук')
      await flush()
      field('Название направления').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      )
      await flush()

      expect(taxonomyApi.createTaxonomyDirection).toHaveBeenCalledTimes(1)
      expect(selectedDirection()).toBe('Звук')
    })

    it('Add is off for a blank name and on once a name is typed', async () => {
      await mountAndLoad()

      await click(byTestId('direction-add'))
      type(field('Название направления'), '   ')
      await flush()
      expect(byTestId('direction-add-confirm').disabled).toBe(true)

      type(field('Название направления'), 'Звук')
      await flush()
      expect(byTestId('direction-add-confirm').disabled).toBe(false)
    })

    it('Save stays off until something changed, then sends only what changed', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyDirection).mockImplementation(async (_id, body) => {
        catalog = [
          { ...DIR_A, ...body, label: body.label ?? DIR_A.label } as AdminTaxonomyDirectionItem,
          DIR_B,
          DIR_C,
        ]
        return catalog[0] as AdminTaxonomyDirectionItem
      })
      await mountAndLoad()
      expect(byTestId('direction-save').disabled).toBe(true)

      type(field('Порядок в каталоге'), '7')
      await flush()
      await click(byTestId('direction-save'))

      expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledWith('dir_a', {
        display_order: 7,
      })
      expect(toastSuccess).toHaveBeenCalledWith('Сохранено')

      type(field('Название'), 'Медитации')
      await flush()
      await click(byTestId('direction-save'))

      expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenLastCalledWith('dir_a', {
        label: 'Медитации',
      })
      expect(directionItems()[0]).toBe('Медитации | 2 стиля · 0 практик · 0 мастеров')
    })

    it('Save stays off for a blank name or an order that is not a whole number', async () => {
      await mountAndLoad()

      type(field('Название'), '  ')
      await flush()
      expect(byTestId('direction-save').disabled).toBe(true)

      type(field('Название'), 'Медитации')
      type(field('Порядок в каталоге'), '1.5')
      await flush()
      expect(byTestId('direction-save').disabled).toBe(true)

      type(field('Порядок в каталоге'), '2')
      await flush()
      expect(byTestId('direction-save').disabled).toBe(false)
    })

    it('a failed save tells it and leaves the draft', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyDirection).mockRejectedValue(new Error('boom'))
      await mountAndLoad()

      type(field('Название'), 'Медитации')
      await flush()
      await click(byTestId('direction-save'))

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить')
      expect(field('Название').value).toBe('Медитации')
    })

    it('is hidden and shown again with the visibility switch', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyDirection).mockImplementation(async (_id, body) => {
        catalog = [{ ...DIR_A, is_active: body.is_active ?? true }, DIR_B, DIR_C]
        return catalog[0] as AdminTaxonomyDirectionItem
      })
      await mountAndLoad()

      await click(byRoleLabel('Виден мастерам'))

      expect(taxonomyApi.updateTaxonomyDirection).toHaveBeenCalledWith('dir_a', {
        is_active: false,
      })
      expect(directionItems()[0]).toBe('Медитация | Скрыто | 2 стиля · 0 практик · 0 мастеров')
    })
  })

  describe('a style', () => {
    it('is added last in the open direction, with a valid machine slug', async () => {
      vi.mocked(taxonomyApi.createTaxonomyStyle).mockImplementation(async (_dirId, body) => {
        const added = style({
          id: 'st_new',
          direction_id: 'dir_a',
          label: body.label,
          display_order: body.display_order ?? 0,
        })
        catalog = [{ ...DIR_A, styles: [...(DIR_A.styles ?? []), added] }, DIR_B, DIR_C]
        return added
      })
      await mountAndLoad()

      await click(button('Добавить стиль'))
      type(field('Название стиля'), ' Дзадзен ')
      await flush()
      await click(byTestId('style-add-confirm'))

      const [directionId, body] = vi.mocked(taxonomyApi.createTaxonomyStyle).mock.calls[0] ?? []
      expect(directionId).toBe('dir_a')
      // The styles in use are 1 and 2: the new one goes after them.
      expect(body).toEqual({
        value: expect.stringMatching(SLUG),
        label: 'Дзадзен',
        display_order: 3,
      })
      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on', 'Дзадзен #3 on'])
      expect(toastSuccess).toHaveBeenCalledWith('Стиль добавлен')
    })

    it('is renamed and reordered in its row; only the changes are sent', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyStyle).mockImplementation(async (id, body) => {
        const styles = (DIR_A.styles ?? []).map((s) => (s.id === id ? { ...s, ...body } : s))
        catalog = [{ ...DIR_A, styles } as AdminTaxonomyDirectionItem, DIR_B, DIR_C]
        return styles[0] as AdminTaxonomyStyleItem
      })
      await mountAndLoad()

      await click(byLabel('Изменить стиль Випассана'))
      type(field('Стиль'), 'Випассана классическая')
      await flush()
      await click(byLabel('Сохранить'))

      expect(taxonomyApi.updateTaxonomyStyle).toHaveBeenCalledWith('st_a1', {
        label: 'Випассана классическая',
      })
      // The row went back to reading, with the refetched name.
      expect(styleRows()).toEqual(['Випассана классическая #1 on', 'Метта #2 on'])
      expect(host?.querySelector('[aria-label="Сохранить"]')).toBeNull()
    })

    it('Cancel leaves the row as it was and sends nothing', async () => {
      await mountAndLoad()

      await click(byLabel('Изменить стиль Метта'))
      type(field('Стиль'), 'Другое имя')
      await flush()
      await click(byLabel('Отмена'))

      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on'])
      expect(taxonomyApi.updateTaxonomyStyle).not.toHaveBeenCalled()
    })

    it('a failed save tells it and keeps the row in edit', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyStyle).mockRejectedValue(new Error('boom'))
      await mountAndLoad()

      await click(byLabel('Изменить стиль Метта'))
      type(field('Стиль'), 'Метта-бхавана')
      await flush()
      await click(byLabel('Сохранить'))

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить')
      expect(field('Стиль').value).toBe('Метта-бхавана')
    })

    it('Enter in the order field saves only the new order', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyStyle).mockImplementation(async (id, body) => {
        const styles = (DIR_A.styles ?? []).map((s) => (s.id === id ? { ...s, ...body } : s))
        catalog = [{ ...DIR_A, styles } as AdminTaxonomyDirectionItem, DIR_B, DIR_C]
        return styles[0] as AdminTaxonomyStyleItem
      })
      await mountAndLoad()

      await click(byLabel('Изменить стиль Метта'))
      const order = field('Порядок')
      type(order, '5')
      await flush()
      order.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      expect(taxonomyApi.updateTaxonomyStyle).toHaveBeenCalledWith('st_a2', { display_order: 5 })
    })

    it('a rejected add tells it and adds nothing', async () => {
      vi.mocked(taxonomyApi.createTaxonomyStyle).mockRejectedValue(new Error('boom'))
      await mountAndLoad()

      await click(button('Добавить стиль'))
      type(field('Название стиля'), 'Дзадзен')
      await flush()
      await click(byTestId('style-add-confirm'))

      expect(toastError).toHaveBeenCalledWith('Не удалось добавить стиль')
      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on'])
    })

    describe('a retry of one add (FE-255)', () => {
      /**
       * The server as the backend is: `value` is unique in a direction, a taken
       * one is a 400. The calls named in `lose` land, their answer is lost.
       */
      function styleServer(...lose: number[]): void {
        let call = 0
        vi.mocked(taxonomyApi.createTaxonomyStyle).mockImplementation(async (dirId, body) => {
          call += 1
          const dir = catalog.find((d) => d.id === dirId)
          if (dir === undefined) throw new ApiResponseError(404, 'Direction not found')
          if ((dir.styles ?? []).some((s) => s.value === body.value)) {
            throw new ApiResponseError(400, `Style '${body.value}' already exists`)
          }
          const added = style({
            id: `st_new${call}`,
            direction_id: dirId,
            value: body.value,
            label: body.label,
            display_order: body.display_order ?? 0,
          })
          catalog = catalog.map((d) =>
            d.id === dirId ? { ...d, styles: [...(d.styles ?? []), added] } : d,
          )
          if (lose.includes(call)) throw new ApiTimeoutError()
          return added
        })
      }
      const sentSlugs = (): (string | undefined)[] =>
        vi.mocked(taxonomyApi.createTaxonomyStyle).mock.calls.map(([, body]) => body.value)

      it('a retry after a lost answer sends the same slug and makes one style', async () => {
        styleServer(1)
        await mountAndLoad()

        await click(button('Добавить стиль'))
        type(field('Название стиля'), 'Дзадзен')
        await flush()
        await click(byTestId('style-add-confirm'))
        expect(toastError).toHaveBeenCalledTimes(1)
        await click(byTestId('style-add-confirm'))

        const [first, second] = sentSlugs()
        expect(second).toBe(first)
        expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on', 'Дзадзен #3 on'])
        expect(toastSuccess).toHaveBeenCalledWith('Стиль добавлен')
        expect(toastError).toHaveBeenCalledTimes(1)
      })

      it('a changed name is a new add with a new slug', async () => {
        styleServer(1)
        await mountAndLoad()

        await click(button('Добавить стиль'))
        type(field('Название стиля'), 'Дзадзен')
        await flush()
        await click(byTestId('style-add-confirm'))
        type(field('Название стиля'), 'Дзадзэн')
        await flush()
        await click(byTestId('style-add-confirm'))

        const [first, second] = sentSlugs()
        expect(second).not.toBe(first)
        expect(second).toMatch(SLUG)
      })
    })

    it('a failed visibility change tells it and keeps the style as it was', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyStyle).mockRejectedValue(new Error('boom'))
      await mountAndLoad()

      await click(byRoleLabel('Виден: Метта'))

      expect(toastError).toHaveBeenCalledWith('Не удалось изменить видимость')
      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on'])
    })

    it('is hidden with its visibility switch', async () => {
      vi.mocked(taxonomyApi.updateTaxonomyStyle).mockImplementation(async (id, body) => {
        const styles = (DIR_A.styles ?? []).map((s) => (s.id === id ? { ...s, ...body } : s))
        catalog = [{ ...DIR_A, styles } as AdminTaxonomyDirectionItem, DIR_B, DIR_C]
        return styles[0] as AdminTaxonomyStyleItem
      })
      await mountAndLoad()

      await click(byRoleLabel('Виден: Метта'))

      expect(taxonomyApi.updateTaxonomyStyle).toHaveBeenCalledWith('st_a2', { is_active: false })
      expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 off'])
    })
  })
})

// Roles exist in a demo build only (FE-370).
describe('ConsoleCatalogView for a role of a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountAs(levels: Parameters<typeof mockRoleLevels>[0]): Promise<void> {
    mockRoleLevels(levels)
    await mountAndLoad()
    await roleLevelsReceived()
    await flush()
  }

  const has = (testid: string): boolean => host?.querySelector(`[data-testid="${testid}"]`) != null
  const buttonTexts = (): string[] =>
    Array.from(host?.querySelectorAll('button') ?? []).map((b) => b.textContent?.trim() ?? '')
  const columns = (): string[] =>
    Array.from(host?.querySelectorAll('[role="table"] [role="columnheader"]') ?? []).map(
      (el) => el.textContent?.trim() ?? '',
    )
  const switches = (): boolean[] =>
    Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="switch"]') ?? []).map(
      (el) => el.disabled,
    )

  it.each([
    ['wide', false],
    ['narrow', true],
  ])('a role that only views reads the %s catalog without writing controls', async (_, narrow) => {
    width.narrow = narrow
    await mountAs({ catalog: 'view' })

    expect(byTestId('catalog-view-only').textContent?.trim()).toBe('Только просмотр')
    expect(has('direction-add')).toBe(false)
    expect(has('direction-save')).toBe(false)
    expect(buttonTexts()).not.toContain('Добавить стиль')
    expect(field('Название').disabled).toBe(true)
    expect(field('Порядок в каталоге').disabled).toBe(true)
    expect(switches()).toEqual([true, true, true])
    expect(columns()).toEqual(['Стиль', 'Порядок', 'Практик', 'Мастеров', 'Виден'])
    expect(styleRows()).toEqual(['Випассана #1 on', 'Метта #2 on'])
  })

  it('a role that manages the catalog has every control and no mark', async () => {
    await mountAs({})

    expect(has('catalog-view-only')).toBe(false)
    expect(has('direction-add')).toBe(true)
    expect(has('direction-save')).toBe(true)
    expect(buttonTexts()).toContain('Добавить стиль')
    expect(field('Название').disabled).toBe(false)
    expect(field('Порядок в каталоге').disabled).toBe(false)
    expect(switches()).toEqual([false, false, false])
    expect(columns()).toHaveLength(6)
  })

  it('takes back what was open when the right to write goes', async () => {
    await mountAs({})
    await click(byTestId('direction-add'))
    await click(button('Добавить стиль'))
    await click(byLabel('Изменить стиль Метта'))
    expect(has('direction-add-row')).toBe(true)
    expect(has('style-add-row')).toBe(true)
    expect(field('Стиль').value).toBe('Метта')
    expect(field('Порядок').value).toBe('2')

    vi.mocked(accessApi.getMyAdminAccess).mockResolvedValue({
      role: { id: 'r1', name: 'Role one', is_owner: false },
      access: { catalog: 'view' } as never,
    })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.myAccess() })
    await flush()

    expect(has('direction-add-row')).toBe(false)
    expect(has('style-add-row')).toBe(false)
    expect(() => field('Стиль')).toThrow()
    expect(() => field('Порядок')).toThrow()
  })
})

/** A control by its data-testid. */
function byTestId(testid: string): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)
  if (!el) throw new Error(`no ${testid}`)
  return el
}
/** A switch by its aria-label. */
function byRoleLabel(label: string): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)
  if (!el) throw new Error(`no switch ${label}`)
  return el
}

// FE-396 (BE-318): the second tab, the instance's service kinds.
describe('ConsoleCatalogView: service kinds tab', () => {
  const kind = (over: Partial<ServiceKindResponse>): ServiceKindResponse => ({
    id: 'k_0',
    value: 'kind',
    label: 'Вид',
    display_order: 0,
    is_active: true,
    billed_per_event: false,
    ...over,
  })
  const CONSULTATION = kind({
    id: 'k_c',
    value: 'consultation',
    label: 'Консультация',
    display_order: 1,
  })
  const WEBINAR = kind({ id: 'k_w', value: 'webinar', label: 'Вебинар', display_order: 2 })
  const RETIRED = kind({
    id: 'k_r',
    value: 'training',
    label: 'Тренинг',
    display_order: 5,
    is_active: false,
  })

  /** The server's service kinds; a test changes it to say what a write did. */
  let kinds: ServiceKindResponse[]

  beforeEach(() => {
    kinds = [CONSULTATION, WEBINAR, RETIRED]
    vi.mocked(kindsApi.getAdminServiceKinds)
      .mockReset()
      .mockImplementation(async () => ({ service_kinds: kinds }))
    vi.mocked(kindsApi.createServiceKind).mockReset()
    vi.mocked(kindsApi.updateServiceKind).mockReset()
  })

  /** The billing column, row by row (BE-323). */
  function billing(): (string | undefined)[] {
    return Array.from(
      host?.querySelectorAll('[role="table"] [data-testid="console-table-row"]') ?? [],
    ).map((row) => row.querySelectorAll('[role="cell"]')[2]?.textContent?.trim())
  }
  /** The billing checkbox of the row being edited (`table`) or of the add row. */
  function checkbox(where: 'table' | 'add' = 'table'): HTMLButtonElement {
    const scope = where === 'table' ? '[role="table"]' : '[data-testid="service-kind-add-row"]'
    const el = host?.querySelector<HTMLButtonElement>(`${scope} [role="checkbox"]`)
    if (!el) throw new Error(`no checkbox in ${where}`)
    return el
  }
  const ticked = (where?: 'table' | 'add'): string | null =>
    checkbox(where).getAttribute('aria-checked')
  /** The server takes a PATCH and the next read shows it. */
  function acceptUpdates(): void {
    vi.mocked(kindsApi.updateServiceKind).mockImplementation(async (id, body) => {
      kinds = kinds.map((k) => (k.id === id ? { ...k, ...body } : k) as ServiceKindResponse)
      return kinds.find((k) => k.id === id) as ServiceKindResponse
    })
  }

  function kindRows(): string[] {
    return Array.from(
      host?.querySelectorAll('[role="table"] [data-testid="console-table-row"]') ?? [],
    ).map((row) => {
      const cells = Array.from(row.querySelectorAll('[role="cell"]'))
      return `${cells[0]?.textContent?.trim()} #${cells[1]?.textContent?.trim()} ${
        row.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true' ? 'on' : 'off'
      }`
    })
  }
  const has = (testid: string): boolean => host?.querySelector(`[data-testid="${testid}"]`) != null

  it('opens on the directions; the second tab lists the kinds, retired ones off, and rides the URL', async () => {
    await mountAndLoad()
    expect(has('catalog-service-kinds')).toBe(false)
    expect(has('direction-item')).toBe(true)

    await click(button('Виды услуг'))

    expect(router.currentRoute.value.query.tab).toBe('service-kinds')
    expect(has('direction-item')).toBe(false)
    expect(kindRows()).toEqual(['Консультация #1 on', 'Вебинар #2 on', 'Тренинг #5 off'])
    expect(vi.mocked(kindsApi.getAdminServiceKinds)).toHaveBeenCalledTimes(1)
  })

  it('a link to the tab opens it; a tab the screen does not know falls back to the directions', async () => {
    await mountAndLoad('/?tab=service-kinds')
    expect(kindRows()).toHaveLength(3)

    app?.unmount()
    host?.remove()
    await mountAndLoad('/?tab=nonsense')
    expect(has('direction-item')).toBe(true)
  })

  it('an empty catalog says so, and the add control stays', async () => {
    kinds = []
    await mountAndLoad('/?tab=service-kinds')

    expect(host?.textContent).toContain('В справочнике пока нет видов услуг')
    expect(button('Добавить вид')).toBeTruthy()
  })

  it('adds a kind last in the order, with a slug the API accepts, and shows what the refetch returned', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.createServiceKind).mockImplementation(async (body) => {
      const created = kind({ id: 'k_new', ...body, display_order: body.display_order ?? 0 })
      kinds = [...kinds, created]
      return created
    })

    await click(button('Добавить вид'))
    type(field('Название вида услуги'), '  Групповая терапия ')
    await flush()
    await click(byTestId('service-kind-add-confirm'))

    const body = vi.mocked(kindsApi.createServiceKind).mock.calls[0]?.[0]
    expect(body).toMatchObject({
      label: 'Групповая терапия',
      display_order: 6,
      billed_per_event: false,
    })
    expect(body?.value).toMatch(SLUG)
    expect(kindRows()).toContain('Групповая терапия #6 on')
    expect(has('service-kind-add-row')).toBe(false)
    expect(toastSuccess).toHaveBeenCalledWith('Вид услуги добавлен')
  })

  it('a blank name cannot be confirmed', async () => {
    await mountAndLoad('/?tab=service-kinds')
    await click(button('Добавить вид'))
    type(field('Название вида услуги'), '   ')

    expect(byTestId('service-kind-add-confirm').disabled).toBe(true)
  })

  it('a refused add (the code is taken) says so in words and keeps the row open', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.createServiceKind).mockRejectedValue(
      new ApiResponseError(400, 'exists', 'service_kind_exists'),
    )

    await click(button('Добавить вид'))
    type(field('Название вида услуги'), 'Вебинар')
    await flush()
    await click(byTestId('service-kind-add-confirm'))

    expect(toastError).toHaveBeenCalledWith('Вид услуги с таким кодом уже есть в справочнике')
    expect(has('service-kind-add-row')).toBe(true)
  })

  describe('a retry of one add (FE-255)', () => {
    /**
     * The server as the backend is: `value` is unique, a taken one is a 400
     * `service_kind_exists`. The calls named in `lose` land, their answer is lost.
     */
    function kindServer(...lose: number[]): void {
      let call = 0
      vi.mocked(kindsApi.createServiceKind).mockImplementation(async (body) => {
        call += 1
        if (kinds.some((k) => k.value === body.value)) {
          throw new ApiResponseError(400, 'exists', 'service_kind_exists')
        }
        const created = kind({
          id: `k_new${call}`,
          ...body,
          display_order: body.display_order ?? 0,
        })
        kinds = [...kinds, created]
        if (lose.includes(call)) throw new ApiTimeoutError()
        return created
      })
    }
    const sentSlugs = (): (string | undefined)[] =>
      vi.mocked(kindsApi.createServiceKind).mock.calls.map(([body]) => body.value)

    it('a retry after a lost answer sends the same slug and makes one kind', async () => {
      kindServer(1)
      await mountAndLoad('/?tab=service-kinds')

      await click(button('Добавить вид'))
      type(field('Название вида услуги'), 'Групповая терапия')
      await flush()
      await click(byTestId('service-kind-add-confirm'))
      expect(toastError).toHaveBeenCalledTimes(1)
      await click(byTestId('service-kind-add-confirm'))

      const [first, second] = sentSlugs()
      expect(second).toBe(first)
      expect(kinds.filter((k) => k.label === 'Групповая терапия')).toHaveLength(1)
      expect(kindRows()).toContain('Групповая терапия #6 on')
      expect(has('service-kind-add-row')).toBe(false)
      expect(toastSuccess).toHaveBeenCalledWith('Вид услуги добавлен')
      expect(toastError).toHaveBeenCalledTimes(1)
    })

    it('a changed billing is a new add with a new slug', async () => {
      kindServer(1)
      await mountAndLoad('/?tab=service-kinds')

      await click(button('Добавить вид'))
      type(field('Название вида услуги'), 'Групповая терапия')
      await flush()
      await click(byTestId('service-kind-add-confirm'))
      await click(checkbox('add'))
      await click(byTestId('service-kind-add-confirm'))

      const [first, second] = sentSlugs()
      expect(second).not.toBe(first)
      expect(second).toMatch(SLUG)
    })
  })

  it('switching a kind off sends only is_active; a failure says so and the switch stays as it was', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.updateServiceKind).mockRejectedValue(new Error('boom'))

    await click(byRoleLabel('Включён: Вебинар'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_w', { is_active: false })
    expect(toastError).toHaveBeenCalledWith('Не удалось изменить видимость')
    expect(kindRows()).toContain('Вебинар #2 on')
  })

  it('brings a retired kind back', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.updateServiceKind).mockImplementation(async (id, body) => {
      kinds = kinds.map((k) => (k.id === id ? { ...k, ...body } : k) as ServiceKindResponse)
      return kinds.find((k) => k.id === id) as ServiceKindResponse
    })

    await click(byRoleLabel('Включён: Тренинг'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_r', { is_active: true })
    expect(kindRows()).toContain('Тренинг #5 on')
  })

  it('one write at a time: a second switch while the first is on its way sends nothing', async () => {
    await mountAndLoad('/?tab=service-kinds')
    let release: () => void = () => {}
    vi.mocked(kindsApi.updateServiceKind).mockImplementation(
      (id, body) =>
        new Promise((resolve) => {
          release = () => resolve({ ...kind({ id }), ...body } as ServiceKindResponse)
        }),
    )

    await click(byRoleLabel('Включён: Вебинар'))
    await click(byRoleLabel('Включён: Консультация'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledTimes(1)
    release()
    await flush()
  })

  it('only the directions fill the page height; the kinds scroll with the page', async () => {
    await mountAndLoad()
    const filled = (): boolean | undefined =>
      host?.querySelector('.console-page')?.classList.contains('console-page--fill')
    expect(filled()).toBe(true)

    await click(button('Виды услуг'))

    expect(filled()).toBe(false)
  })

  it('edits the name and the order; only what changed goes to the PATCH, nothing changed sends nothing', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.updateServiceKind).mockImplementation(async (id, body) => {
      kinds = kinds.map((k) => (k.id === id ? { ...k, ...body } : k) as ServiceKindResponse)
      return kinds.find((k) => k.id === id) as ServiceKindResponse
    })

    await click(byLabel('Изменить вид услуги Вебинар'))
    await click(byLabel('Сохранить'))
    expect(vi.mocked(kindsApi.updateServiceKind)).not.toHaveBeenCalled()

    await click(byLabel('Изменить вид услуги Вебинар'))
    type(field('Название'), 'Онлайн-вебинар')
    await click(byLabel('Сохранить'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_w', {
      label: 'Онлайн-вебинар',
    })
    expect(kindRows()).toContain('Онлайн-вебинар #2 on')

    await click(byLabel('Изменить вид услуги Онлайн-вебинар'))
    type(field('Порядок'), '9')
    await click(byLabel('Сохранить'))
    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenLastCalledWith('k_w', {
      display_order: 9,
    })
  })

  it('says how each kind is billed', async () => {
    kinds = [CONSULTATION, { ...WEBINAR, billed_per_event: true }, RETIRED]
    await mountAndLoad('/?tab=service-kinds')

    expect(billing()).toEqual(['За участника', 'За мероприятие', 'За участника'])
  })

  it('adds a kind billed per event; the next add starts unticked', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.createServiceKind).mockImplementation(async (body) => {
      const created = kind({ id: 'k_new', ...body } as Partial<ServiceKindResponse>)
      kinds = [...kinds, created]
      return created
    })

    await click(button('Добавить вид'))
    type(field('Название вида услуги'), 'Супервизия')
    await click(checkbox('add'))
    await click(byTestId('service-kind-add-confirm'))

    expect(vi.mocked(kindsApi.createServiceKind).mock.calls[0]?.[0]).toMatchObject({
      label: 'Супервизия',
      billed_per_event: true,
    })
    expect(billing().at(-1)).toBe('За мероприятие')

    await click(button('Добавить вид'))
    expect(ticked('add')).toBe('false')
  })

  it('edits the billing; only the flag goes to the PATCH', async () => {
    await mountAndLoad('/?tab=service-kinds')
    acceptUpdates()

    await click(byLabel('Изменить вид услуги Вебинар'))
    await click(checkbox())
    await click(byLabel('Сохранить'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_w', {
      billed_per_event: true,
    })
    expect(billing()).toEqual(['За участника', 'За мероприятие', 'За участника'])
  })

  it('a cancelled click on the billing does not travel to the next row', async () => {
    await mountAndLoad('/?tab=service-kinds')

    await click(byLabel('Изменить вид услуги Вебинар'))
    await click(checkbox())
    await click(byLabel('Отмена'))
    await click(byLabel('Изменить вид услуги Консультация'))

    expect(ticked()).toBe('false')
  })

  it('a kind a practice holds keeps its billing: told why, the checkbox locks, the rest saves', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.updateServiceKind).mockRejectedValue(
      new ApiResponseError(409, 'held', 'service_kind_in_use'),
    )

    await click(byLabel('Изменить вид услуги Вебинар'))
    type(field('Название'), 'Онлайн-вебинар')
    await click(checkbox())
    await click(byLabel('Сохранить'))

    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_w', {
      label: 'Онлайн-вебинар',
      billed_per_event: true,
    })
    expect(toastError).toHaveBeenCalledWith(
      'Этот вид услуги уже есть у практики: расчёт за него не меняется',
    )
    expect(checkbox().disabled).toBe(true)
    expect(ticked()).toBe('false')
    expect(host?.textContent).toContain('Уже есть практики')

    // The name typed is still there; saved again, it goes without the flag.
    acceptUpdates()
    await click(byLabel('Сохранить'))
    expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenLastCalledWith('k_w', {
      label: 'Онлайн-вебинар',
    })

    // The lock stays with that kind, and with that kind only.
    await click(byLabel('Изменить вид услуги Онлайн-вебинар'))
    expect(checkbox().disabled).toBe(true)
    await click(byLabel('Отмена'))
    await click(byLabel('Изменить вид услуги Консультация'))
    expect(checkbox().disabled).toBe(false)
    expect(host?.textContent).not.toContain('Уже есть практики')
  })

  it('another failure leaves the checkbox open, with the choice for a retry', async () => {
    await mountAndLoad('/?tab=service-kinds')
    vi.mocked(kindsApi.updateServiceKind).mockRejectedValue(
      new ApiResponseError(500, 'boom', 'internal_error'),
    )

    await click(byLabel('Изменить вид услуги Вебинар'))
    await click(checkbox())
    await click(byLabel('Сохранить'))

    expect(checkbox().disabled).toBe(false)
    expect(ticked()).toBe('true')
  })

  it('a failed first read is an error with Retry, not an empty catalog', async () => {
    vi.mocked(kindsApi.getAdminServiceKinds).mockRejectedValueOnce(new Error('offline'))
    await mountAndLoad('/?tab=service-kinds')

    expect(host?.textContent).toContain('Не удалось загрузить виды услуг')
    expect(host?.textContent).not.toContain('В справочнике пока нет видов услуг')
    // The error is on the screen, with Retry: a toast would say it a second time.
    expect(toastError).not.toHaveBeenCalled()

    await click(button('Повторить'))
    expect(kindRows()).toHaveLength(3)
  })

  describe('background refetch (a return to the app)', () => {
    /** A background refetch of the kinds, as a return to the app does. */
    async function refetchInBackground(): Promise<void> {
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.serviceKinds() })
        .catch(() => {})
      await flush()
    }

    it('keeps the rows on screen while it runs, then shows the fresh answer', async () => {
      await mountAndLoad('/?tab=service-kinds')

      let resolveFresh!: (value: { service_kinds: ServiceKindResponse[] }) => void
      vi.mocked(kindsApi.getAdminServiceKinds).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve
          }),
      )
      await refetchInBackground()

      expect(kindRows()).toHaveLength(3)
      expect(host?.textContent).not.toContain('Не удалось загрузить виды услуг')

      resolveFresh({ service_kinds: [WEBINAR] })
      await flush()
      expect(kindRows()).toEqual(['Вебинар #2 on'])
      expect(toastError).not.toHaveBeenCalled()
    })

    it('an untouched billing checkbox follows the fresh answer and is not sent', async () => {
      await mountAndLoad('/?tab=service-kinds')
      acceptUpdates()
      await click(byLabel('Изменить вид услуги Вебинар'))

      kinds = [CONSULTATION, { ...WEBINAR, billed_per_event: true }, RETIRED]
      await refetchInBackground()
      expect(ticked()).toBe('true')

      type(field('Название'), 'Онлайн-вебинар')
      await click(byLabel('Сохранить'))
      expect(vi.mocked(kindsApi.updateServiceKind)).toHaveBeenCalledWith('k_w', {
        label: 'Онлайн-вебинар',
      })
    })

    it('failing again and again is told once, until an answer arrives; the rows stay', async () => {
      await mountAndLoad('/?tab=service-kinds')
      vi.mocked(kindsApi.getAdminServiceKinds).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground()
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить виды услуг')
      expect(kindRows()).toEqual(['Консультация #1 on', 'Вебинар #2 on', 'Тренинг #5 off'])
      expect(host?.textContent).not.toContain('В справочнике пока нет видов услуг')

      vi.mocked(kindsApi.getAdminServiceKinds).mockImplementation(async () => ({
        service_kinds: kinds,
      }))
      await refetchInBackground()
      vi.mocked(kindsApi.getAdminServiceKinds).mockImplementation(() =>
        Promise.reject(new Error('down again')),
      )
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(2)
    })
  })

  it('a role that only views reads the kinds without writing controls', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ catalog: 'view' })
    await mountAndLoad('/?tab=service-kinds')
    await roleLevelsReceived()
    await flush()

    expect(byTestId('catalog-view-only').textContent?.trim()).toBe('Только просмотр')
    expect(
      Array.from(host?.querySelectorAll('button') ?? []).map((b) => b.textContent?.trim()),
    ).not.toContain('Добавить вид')
    expect(
      Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="switch"]') ?? []).map(
        (el) => el.disabled,
      ),
    ).toEqual([true, true, true])
    expect(billing()).toEqual(['За участника', 'За участника', 'За участника'])
    expect(host?.querySelector('[role="checkbox"]')).toBeNull()
    expect(host?.querySelector('button[aria-label^="Изменить вид услуги"]')).toBeNull()
    vi.unstubAllGlobals()
  })
})

// FE-382 (BE-314): the tab of the topics a client comes with.
describe('ConsoleCatalogView: topics tab', () => {
  const topic = (over: Partial<AdminTopic>): AdminTopic => ({
    id: 't_0',
    label: 'Тема',
    display_order: 0,
    is_active: true,
    ...over,
  })
  const ANXIETY = topic({ id: 't_a', label: 'Тревога', display_order: 1 })
  const STRESS = topic({ id: 't_s', label: 'Выгорание', display_order: 2 })
  const HIDDEN = topic({ id: 't_h', label: 'Перемены', display_order: 7, is_active: false })

  /** The server's topics; a test changes them to say what a write did. */
  let topics: AdminTopic[]

  beforeEach(() => {
    topics = [ANXIETY, STRESS, HIDDEN]
    vi.mocked(topicsApi.getAdminTopics)
      .mockReset()
      .mockImplementation(async () => ({ topics }))
    vi.mocked(topicsApi.createTopic).mockReset()
    vi.mocked(topicsApi.updateTopic).mockReset()
  })

  /** The server takes a PATCH and the next read shows it. */
  function acceptUpdates(): void {
    vi.mocked(topicsApi.updateTopic).mockImplementation(async (id, body) => {
      topics = topics.map((x) => (x.id === id ? { ...x, ...body } : x) as AdminTopic)
      return topics.find((x) => x.id === id) as AdminTopic
    })
  }

  const topicRows = (): string[] => styleRows()
  const has = (testid: string): boolean => host?.querySelector(`[data-testid="${testid}"]`) != null

  it('the tab lists the topics, hidden ones off, and rides the URL', async () => {
    await mountAndLoad()
    expect(has('catalog-topics')).toBe(false)
    expect(topicsApi.getAdminTopics).not.toHaveBeenCalled()

    await click(button('Темы'))

    expect(router.currentRoute.value.query.tab).toBe('topics')
    expect(has('direction-item')).toBe(false)
    expect(topicRows()).toEqual(['Тревога #1 on', 'Выгорание #2 on', 'Перемены #7 off'])
  })

  it('an empty list says so, and the add control stays', async () => {
    topics = []
    await mountAndLoad('/?tab=topics')

    expect(host?.textContent).toContain('Тем пока нет')
    expect(button('Добавить тему')).toBeTruthy()
  })

  it('adds a topic last in the order and shows what the refetch returned', async () => {
    await mountAndLoad('/?tab=topics')
    vi.mocked(topicsApi.createTopic).mockImplementation(async (body) => {
      const created = topic({ id: 't_new', ...body })
      topics = [...topics, created]
      return created
    })

    await click(button('Добавить тему'))
    type(field('Название темы'), '  Самооценка ')
    await flush()
    await click(byTestId('topic-add-confirm'))

    expect(topicsApi.createTopic).toHaveBeenCalledWith({ label: 'Самооценка', display_order: 8 })
    expect(toastSuccess).toHaveBeenCalledWith('Тема добавлена')
    expect(has('topic-add-row')).toBe(false)
    expect(topicRows()).toContain('Самооценка #8 on')
  })

  it('a name already taken is said in words and stays typed', async () => {
    await mountAndLoad('/?tab=topics')
    vi.mocked(topicsApi.createTopic).mockRejectedValue(
      new ApiResponseError(409, 'twin', 'topic_label_taken'),
    )

    await click(button('Добавить тему'))
    type(field('Название темы'), 'тревога')
    await flush()
    await click(byTestId('topic-add-confirm'))

    expect(toastError).toHaveBeenCalledWith('Тема с таким названием уже есть')
    expect(field('Название темы').value).toBe('тревога')
  })

  it('renames and reorders in the row; only the changes are sent', async () => {
    acceptUpdates()
    await mountAndLoad('/?tab=topics')

    await click(byLabel('Изменить тему Тревога'))
    type(field('Порядок'), '4')
    await flush()
    await click(byLabel('Сохранить'))

    expect(topicsApi.updateTopic).toHaveBeenCalledWith('t_a', { display_order: 4 })

    await click(byLabel('Изменить тему Выгорание'))
    type(field('Тема'), 'Стресс и выгорание')
    await flush()
    await click(byLabel('Сохранить'))

    expect(topicsApi.updateTopic).toHaveBeenLastCalledWith('t_s', { label: 'Стресс и выгорание' })
    expect(topicRows()).toContain('Стресс и выгорание #2 on')
  })

  it('saving an unchanged row sends nothing', async () => {
    await mountAndLoad('/?tab=topics')

    await click(byLabel('Изменить тему Тревога'))
    await click(byLabel('Сохранить'))

    expect(topicsApi.updateTopic).not.toHaveBeenCalled()
  })

  it('Save is off for a blank name', async () => {
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))

    type(field('Тема'), '  ')
    await flush()
    expect(byLabel('Сохранить').disabled).toBe(true)
  })

  it('says at the field an order the API refuses, once it is saved (FE-550)', async () => {
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))
    const error = (): string =>
      host?.querySelector('.v-field-error--open')?.textContent?.trim() ?? ''
    expect([field('Порядок').min, field('Порядок').max]).toEqual(['0', '10000'])

    for (const order of ['-1', '1.5', '1e3', '10001', '']) {
      type(field('Порядок'), order)
      await flush()
      expect(error(), `typed ${order}`).toBe('')

      await click(byLabel('Сохранить'))
      expect(error(), `saved ${order}`).toBe('Целое число от 0 до 10000')

      type(field('Порядок'), '10000')
      await flush()
      expect(error()).toBe('')
    }
    expect(topicsApi.updateTopic).not.toHaveBeenCalled()

    await click(byLabel('Сохранить'))
    expect(topicsApi.updateTopic).toHaveBeenCalledWith('t_a', { display_order: 10000 })
  })

  it('keeps the order reason while what is typed still does not fit (FE-550)', async () => {
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))
    type(field('Порядок'), '-1')
    await click(byLabel('Сохранить'))

    type(field('Порядок'), '-2')
    await flush()

    expect(host?.querySelector('.v-field-error--open')?.textContent?.trim()).toBe(
      'Целое число от 0 до 10000',
    )
  })

  it('renames a topic whose stored order is over the bound (FE-550)', async () => {
    topics = [topic({ id: 't_a', label: 'Тревога', display_order: 20_000 })]
    acceptUpdates()
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))

    type(field('Тема'), 'Паника')
    await flush()
    await click(byLabel('Сохранить'))

    expect(topicsApi.updateTopic).toHaveBeenCalledWith('t_a', { label: 'Паника' })
  })

  it('drops the order reason with the editor it was said in (FE-550)', async () => {
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))
    type(field('Порядок'), '-1')
    await click(byLabel('Сохранить'))
    await click(byLabel('Отмена'))

    await click(byLabel('Изменить тему Тревога'))

    expect(host?.querySelector('.v-field-error--open')).toBeNull()
  })

  // The order shown does not change here, so nothing else would clear the reason.
  it('does not carry the order reason over to the next row (FE-550)', async () => {
    topics = [
      topic({ id: 't_a', label: 'Тревога', display_order: 1 }),
      topic({ id: 't_b', label: 'Выгорание', display_order: 20_000 }),
    ]
    await mountAndLoad('/?tab=topics')
    await click(byLabel('Изменить тему Тревога'))
    type(field('Порядок'), '20000')
    await click(byLabel('Сохранить'))

    await click(byLabel('Изменить тему Выгорание'))

    expect(field('Порядок').value).toBe('20000')
    expect(host?.querySelector('.v-field-error--open')).toBeNull()
  })

  it('a rename onto another topic is told and keeps the row in edit', async () => {
    await mountAndLoad('/?tab=topics')
    vi.mocked(topicsApi.updateTopic).mockRejectedValue(
      new ApiResponseError(409, 'twin', 'topic_label_taken'),
    )

    await click(byLabel('Изменить тему Тревога'))
    type(field('Тема'), 'Выгорание')
    await flush()
    await click(byLabel('Сохранить'))

    expect(toastError).toHaveBeenCalledWith('Тема с таким названием уже есть')
    expect(field('Тема').value).toBe('Выгорание')
  })

  it('hides and shows with the switch; a failure says so and the switch stays', async () => {
    acceptUpdates()
    await mountAndLoad('/?tab=topics')

    await click(byRoleLabel('Видна: Тревога'))
    expect(topicsApi.updateTopic).toHaveBeenCalledWith('t_a', { is_active: false })
    expect(topicRows()).toContain('Тревога #1 off')

    vi.mocked(topicsApi.updateTopic).mockRejectedValue(new Error('down'))
    await click(byRoleLabel('Видна: Перемены'))

    expect(toastError).toHaveBeenCalledWith('Не удалось изменить видимость')
    expect(topicRows()).toContain('Перемены #7 off')
  })

  it('a failed first read is an error with Retry, not an empty list', async () => {
    vi.mocked(topicsApi.getAdminTopics).mockRejectedValueOnce(new Error('down'))
    await mountAndLoad('/?tab=topics')

    expect(host?.querySelector('.v-empty__title')?.textContent).toBe('Не удалось загрузить темы')
    expect(host?.textContent).not.toContain('Тем пока нет')

    await click(button('Повторить'))

    expect(topicRows()).toHaveLength(3)
  })

  it('a refetch on a return keeps the rows, takes the fresh answer and tells a failure', async () => {
    await mountAndLoad('/?tab=topics')
    const refetch = async (): Promise<void> => {
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.topics() })
        .catch(() => {})
      await flush()
    }

    topics = [ANXIETY]
    await refetch()
    expect(topicRows()).toEqual(['Тревога #1 on'])

    vi.mocked(topicsApi.getAdminTopics).mockRejectedValue(new Error('down'))
    await refetch()

    expect(topicRows()).toEqual(['Тревога #1 on'])
    expect(toastError).toHaveBeenCalledWith('Не удалось загрузить темы')
  })

  it('a role that only views reads the topics without writing controls', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ catalog: 'view' })
    await mountAndLoad('/?tab=topics')
    await roleLevelsReceived()
    await flush()

    expect(topicRows()).toHaveLength(3)
    expect(
      Array.from(host?.querySelectorAll('button') ?? []).map((b) => b.textContent?.trim()),
    ).not.toContain('Добавить тему')
    expect(
      Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="switch"]') ?? []).map(
        (el) => el.disabled,
      ),
    ).toEqual([true, true, true])
    expect(host?.querySelector('button[aria-label^="Изменить тему"]')).toBeNull()
    vi.unstubAllGlobals()
  })
})
