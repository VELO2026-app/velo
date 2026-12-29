// =============================================================================
// VELO Frontend -- ConsoleFilterBar, the search field and the dates (FE-271)
// =============================================================================
//
// When the typed text or day is told to the screen, and when the field follows
// the screen instead.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import ConsoleFilterBar from '@/components/console/filters/ConsoleFilterBar.vue'

let app: App | null = null
let root: HTMLElement | null = null
const applied = ref('')
const onSearch = vi.fn((text: string) => (applied.value = text))
const onReset = vi.fn()

const range = ref({ from: '', to: '' })
const onSelect = vi.fn((key: string, value: string) => {
  range.value = { ...range.value, [key]: value }
})

const input = () => root?.querySelector('input') as HTMLInputElement
const from = () => root?.querySelector('[data-testid="filter-from"]') as HTMLInputElement

async function type(value: string, into = input()): Promise<void> {
  into.value = value
  into.dispatchEvent(new Event('input'))
  await nextTick()
}

beforeEach(() => {
  vi.useFakeTimers()
  applied.value = ''
  range.value = { from: '', to: '' }
  onSelect.mockClear()
  onSearch.mockClear()
  onReset.mockClear()
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({
    render: () =>
      h(ConsoleFilterBar, {
        search: applied.value,
        searchLabel: 'Search',
        selects: [],
        range: range.value,
        active: true,
        onSearch,
        onSelect,
        onReset,
      }),
  }).use(createTestI18n())
  app.mount(root)
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  vi.useRealTimers()
})

describe('ConsoleFilterBar', () => {
  // FE-550.
  it('opens a search keyboard with no correction, and offers the days the API filters by', () => {
    expect(input().getAttribute('enterkeyhint')).toBe('search')
    expect(input().getAttribute('autocorrect')).toBe('off')
    expect(input().getAttribute('autocapitalize')).toBe('none')
    for (const edge of ['from', 'to']) {
      const date = root?.querySelector<HTMLInputElement>(`[data-testid="filter-${edge}"]`)
      expect([date?.min, date?.max]).toEqual(['2000-01-01', '2100-12-31'])
    }
  })

  it('tells the trimmed text after a pause, once, and leaves the field as typed', async () => {
    await type('anna ')
    expect(onSearch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(onSearch.mock.calls).toEqual([['anna']])
    expect(input().value).toBe('anna ')

    await type('anna')
    await vi.advanceTimersByTimeAsync(300)
    expect(onSearch).toHaveBeenCalledTimes(1)
  })

  it('follows the applied text when it moves without typing', async () => {
    applied.value = 'boris'
    await nextTick()
    expect(input().value).toBe('boris')
  })

  it('drops text typed and not applied yet when it is reset', async () => {
    await type('anna')
    root?.querySelector<HTMLButtonElement>('[data-testid="filters-reset"]')?.click()
    await vi.advanceTimersByTimeAsync(300)
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(onSearch).not.toHaveBeenCalled()
    expect(input().value).toBe('')
  })

  it('tells a day once its year is whole, and leaves the field as typed until then', async () => {
    await type('0002-12-01', from())
    expect(onSelect).not.toHaveBeenCalled()
    expect(from().value).toBe('0002-12-01')

    await type('2026-12-01', from())
    expect(onSelect.mock.calls).toEqual([['from', '2026-12-01']])

    await type('', from())
    expect(onSelect).toHaveBeenLastCalledWith('from', '')
  })

  it('follows the applied day when it moves, and a reset drops one not applied', async () => {
    range.value = { from: '2026-12-05', to: '' }
    await nextTick()
    expect(from().value).toBe('2026-12-05')

    range.value = { from: '', to: '' }
    await nextTick()
    await type('0020-12-01', from())
    root?.querySelector<HTMLButtonElement>('[data-testid="filters-reset"]')?.click()
    await nextTick()
    expect(from().value).toBe('')
  })
})
