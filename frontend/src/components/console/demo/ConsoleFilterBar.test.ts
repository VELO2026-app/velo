// =============================================================================
// VELO Frontend -- ConsoleFilterBar, the search field (FE-271)
// =============================================================================
//
// When the typed text is told to the screen, and when the field follows the
// screen instead.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import ConsoleFilterBar from '@/components/console/demo/ConsoleFilterBar.vue'

let app: App | null = null
let root: HTMLElement | null = null
const applied = ref('')
const onSearch = vi.fn((text: string) => (applied.value = text))
const onReset = vi.fn()

const input = () => root?.querySelector('input') as HTMLInputElement

async function type(value: string): Promise<void> {
  input().value = value
  input().dispatchEvent(new Event('input'))
  await nextTick()
}

beforeEach(() => {
  vi.useFakeTimers()
  applied.value = ''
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
        active: true,
        onSearch,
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
})
