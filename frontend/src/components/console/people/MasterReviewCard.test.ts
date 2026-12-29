// =============================================================================
// VELO Frontend -- MasterReviewCard tests (FE-333)
// =============================================================================
//
// The refusal window of the web master card. A reason typed there is unsaved
// work: every way out (Escape, Cancel) asks "Discard changes?" first, an empty
// field leaves at once, and a refusal on its way keeps the window as it always
// did. Leaving the catalog question of an approval sends nothing (FE-450).
// The verdict itself (verify, the promote pause, a refusal sent trimmed) is
// the screen test's: ConsoleMasterDetailView.test.ts.
//
// The card mounts with a real Pinia and Pinia Colada, as in production; the
// seam mocked is @/api/admin.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount as vtuMount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterReviewCard from '@/components/console/people/MasterReviewCard.vue'
import { dismissTopLayer } from '@/components/ui'
import * as adminApi from '@/api/admin'
import type { AdminMasterDetail } from '@/api/admin'

vi.mock('@/api/admin')
// The catalog the approval matches the master's methods against (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG } = await import('@/utils/taxonomy.test.fixture')
  return { getActiveTaxonomy: vi.fn(async () => TEST_CATALOG) }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function master(): AdminMasterDetail {
  return {
    id: 'm1',
    telegram_id: 1,
    first_name: 'Anna',
    last_name: 'Lebedeva',
    avatar_url: null,
    role: 'master',
    is_active: true,
    telegram_username: null,
    school_names: [],
    master_status: 'pending',
    methods: ['Медитация'],
    practices_count: 3,
    students_count: 40,
    schools_count: 0,
    available_cents: 0,
    can_create_schools: false,
    experience_years: 5,
    bio: 'Practising for five years',
    display_name: 'Anna L',
    email: 'anna@example.com',
    phone: '+491512345678',
    languages: [],
    documents: [],
    topic_ids: [],
    gender: null,
  }
}

let wrapper: VueWrapper | null = null
let host: HTMLElement | null = null

async function mount(methods: string[] = ['Медитация']): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = vtuMount(MasterReviewCard, {
    attachTo: host,
    props: { master: { ...master(), methods } },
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
function tapBackdrop(): void {
  const overlays = document.body.querySelectorAll('.v-modal__overlay')
  overlays[overlays.length - 1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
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

/** Open the refusal window of the card. */
async function openReject(): Promise<void> {
  if (!host) throw new Error('not mounted')
  button('Отклонить', host).click()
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

beforeEach(() => {
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(adminApi.rejectMaster).mockReset()
  vi.mocked(adminApi.verifyMaster).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  host?.remove()
  wrapper = null
  host = null
  // A closed window leaks past unmount (see dialog()): the next test must not meet it.
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
})

describe('MasterReviewCard: the reason field (FE-550)', () => {
  it('takes no more of a reason than the API takes', async () => {
    await mount()
    await openReject()

    expect(reasonField().maxLength).toBe(1000)
  })
})

describe('MasterReviewCard: leaving the refusal window (FE-333)', () => {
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
    type('Нет документов')
    await flush()

    pressEscape()
    await flush()
    expect(asking()).toBe(true)
    expect(isDialogOpen()).toBe(true)

    button('Продолжить', dialog()).click()
    await flush()
    // The question's own window may still be parked mid-leave: read the field itself.
    expect(reasonField().value).toBe('Нет документов')
    expect(adminApi.rejectMaster).not.toHaveBeenCalled()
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
    expect(adminApi.rejectMaster).not.toHaveBeenCalled()
  })

  it('a refusal in flight keeps the window and asks nothing; once it fails the typed reason is guarded again', async () => {
    const inFlight = deferred<Awaited<ReturnType<typeof adminApi.rejectMaster>>>()
    vi.mocked(adminApi.rejectMaster).mockImplementation(() => inFlight.promise)
    await mount()
    await openReject()
    type('Нет документов')
    await flush()
    button('Отклонить заявку', dialog()).click()
    await flush()

    pressEscape()
    await flush()
    expect(asking()).toBe(false)
    expect(isDialogOpen()).toBe(true)
    expect(adminApi.rejectMaster).toHaveBeenCalledWith('m1', 'Нет документов')

    inFlight.reject(new Error('500'))
    await flush()
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(reasonField().value).toBe('Нет документов')
    pressEscape()
    await flush()
    expect(asking()).toBe(true)
  })
})

describe('MasterReviewCard: leaving the catalog question (FE-450)', () => {
  it.each([
    ['Escape', () => pressEscape()],
    ['the host Back button', () => dismissTopLayer()],
    ['a backdrop tap', () => tapBackdrop()],
  ])('%s verifies nothing and returns to the card', async (_, leave) => {
    await mount(['Гвоздестояние'])
    if (!host) throw new Error('not mounted')
    button('Одобрить', host).click()
    await flush()
    expect(isDialogOpen()).toBe(true)

    leave()
    await flush()

    expect(adminApi.verifyMaster).not.toHaveBeenCalled()
    expect(isDialogOpen()).toBe(false)
    expect(button('Одобрить', host).disabled).toBe(false)
  })
})
