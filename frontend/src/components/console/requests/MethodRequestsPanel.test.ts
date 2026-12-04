// =============================================================================
// VELO Frontend -- MethodRequestsPanel tests (FE-333)
// =============================================================================
//
// The refusal window of the method-change queue. A reason typed there is
// unsaved work: every way out (Escape, Cancel) asks "Discard changes?" first,
// an empty field leaves at once, and a refusal on its way closes the window as
// it always did. Only the refusal of THIS card counts as on its way: another
// card's approval in flight leaves the typed reason guarded. The verdicts
// themselves (approve, the custom-method pause, a refusal sent trimmed) are
// the screen test's: ConsoleModerationView.test.ts.
//
// The panel mounts with a real Pinia and Pinia Colada, as in production; the
// seam mocked is @/api/admin, with a small queue behind it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount as vtuMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MethodRequestsPanel from '@/components/console/requests/MethodRequestsPanel.vue'
import * as adminApi from '@/api/admin'
import type { AdminMethodChangeItem } from '@/api/admin'

vi.mock('@/api/admin')
vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return { ...actual, primeMethodTaxonomyCatalog: vi.fn().mockResolvedValue(undefined) }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

/** Two requests with different people, so the card a button belongs to is told by its position and its call. */
function queue(): AdminMethodChangeItem[] {
  return [
    {
      user_id: 'm_anna',
      display_name: 'Anna Lebedeva',
      current_methods: ['Медитация'],
      proposed_methods: ['Медитация'],
      submitted_at: new Date(Date.now() - 3600000).toISOString(),
    },
    {
      user_id: 'm_boris',
      display_name: 'Boris Orlov',
      current_methods: ['Медитация'],
      proposed_methods: ['Медитация'],
      submitted_at: new Date(Date.now() - 7200000).toISOString(),
    },
  ]
}

let wrapper: VueWrapper | null = null
let host: HTMLElement | null = null

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(MethodRequestsPanel, {
    attachTo: host,
    global: { plugins: [createTestI18n(), pinia, [PiniaColada, coladaOptions]] },
  })
  await flush()
}

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

/** A button of `root` by its exact text. */
function button(name: string, root: ParentNode): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.replace(/\s+/g, ' ').trim() === name,
  )
  if (!found) throw new Error(`no button ${name}`)
  return found
}

/** The `index`-th request card of the queue. */
function card(index: number): HTMLElement {
  const found = host?.querySelectorAll<HTMLElement>('[data-testid="method-request"]')[index]
  if (!found) throw new Error(`no card ${index}`)
  return found
}

// A closed teleported window leaks in happy-dom (its leave <Transition> never
// ends), so the newest one is the one on screen; whether one IS on screen is
// the kit's own contract: the page under an open window is inert.
function dialog(): HTMLElement {
  const found = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).pop()
  if (!found) throw new Error('no dialog')
  return found
}
function isDialogOpen(): boolean {
  return host?.hasAttribute('inert') ?? false
}
function asking(): boolean {
  return document.body.textContent?.includes('Сбросить изменения?') ?? false
}
function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
}
function reasonField(): HTMLTextAreaElement {
  const field = document.body.querySelector('textarea')
  if (!field) throw new Error('no reason field')
  return field
}
function type(text: string): void {
  const field = reasonField()
  field.value = text
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Open the refusal window of the `index`-th card. */
async function openReject(index = 0): Promise<void> {
  button('Отклонить с причиной', card(index)).click()
  await flush()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type Verdict = Awaited<ReturnType<typeof adminApi.rejectMethodChange>>

beforeEach(() => {
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(adminApi.getMethodChangeRequests)
    .mockReset()
    .mockImplementation(async (limit = 20, offset = 0) => {
      const items = queue()
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset }
    })
  vi.mocked(adminApi.approveMethodChange).mockReset()
  vi.mocked(adminApi.rejectMethodChange).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  host?.remove()
  wrapper = null
  host = null
  // A closed window leaks past unmount (see dialog()): the next test must not meet it.
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('MethodRequestsPanel: leaving the refusal window (FE-333)', () => {
  it('an empty or blank reason closes at once, on Escape and on Отмена', async () => {
    await mount()
    await openReject()
    type('   ')
    await flush()
    pressEscape()
    await flush()
    expect(isDialogOpen()).toBe(false)

    await openReject()
    button('Отмена', dialog()).click()
    await flush()
    expect(isDialogOpen()).toBe(false)
    expect(asking()).toBe(false)
  })

  it('a typed reason: Escape asks, and keeping it returns to the field with the reason', async () => {
    await mount()
    await openReject()
    type('Нет сертификата')
    await flush()

    pressEscape()
    await flush()
    expect(asking()).toBe(true)
    expect(isDialogOpen()).toBe(true)

    button('Продолжить', dialog()).click()
    await flush()
    // The question's own window may still be parked mid-leave: read the field itself.
    expect(reasonField().value).toBe('Нет сертификата')
    expect(adminApi.rejectMethodChange).not.toHaveBeenCalled()
  })

  it('Отмена with a typed reason asks; discarding closes the window, sends nothing, and the next opening is empty', async () => {
    await mount()
    await openReject()
    type('Черновик причины')
    await flush()

    button('Отмена', dialog()).click()
    await flush()
    expect(asking()).toBe(true)
    expect(isDialogOpen()).toBe(true)
    button('Сбросить', dialog()).click()
    await flush()
    expect(isDialogOpen()).toBe(false)

    await openReject()
    expect(reasonField().value).toBe('')
    expect(adminApi.rejectMethodChange).not.toHaveBeenCalled()
  })

  it('a refusal in flight closes the window on Escape as it always did, and asks nothing', async () => {
    const inFlight = deferred<Verdict>()
    vi.mocked(adminApi.rejectMethodChange).mockImplementation(() => inFlight.promise)
    await mount()
    await openReject(1)
    type('Нет сертификата')
    await flush()
    button('Отклонить заявку', dialog()).click()
    await flush()
    expect(adminApi.rejectMethodChange).toHaveBeenCalledWith('m_boris', 'Нет сертификата')

    pressEscape()
    await flush()
    expect(asking()).toBe(false)
    expect(isDialogOpen()).toBe(false)

    inFlight.resolve({ status: 'ok' } as unknown as Verdict)
    await flush()
  })

  it('another card approving in flight does not unguard the typed reason', async () => {
    const approving = deferred<Awaited<ReturnType<typeof adminApi.approveMethodChange>>>()
    vi.mocked(adminApi.approveMethodChange).mockImplementation(() => approving.promise)
    await mount()
    button('Одобрить', card(0)).click()
    await flush()
    expect(adminApi.approveMethodChange).toHaveBeenCalledWith('m_anna', undefined, undefined)

    await openReject(1)
    type('Нет сертификата')
    await flush()
    pressEscape()
    await flush()

    expect(asking()).toBe(true)
    expect(isDialogOpen()).toBe(true)

    approving.resolve({ status: 'ok' } as unknown as Awaited<
      ReturnType<typeof adminApi.approveMethodChange>
    >)
    await flush()
  })
})
