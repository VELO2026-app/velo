// =============================================================================
// VELO Frontend -- MasterGroupCreateView Screen Tests (Master GROUPS P2, PROMPT №591)
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import MasterGroupCreateView from '@/views/master/MasterGroupCreateView.vue'
import * as groupsApi from '@/api/groups'
import { ApiResponseError } from '@/api/client'

vi.mock('@/api/groups')

const push = vi.fn()
const back = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterGroupCreateView).use(createTestI18n())
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
}

function nameInput(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('input') ?? null
}
function typeInto(el: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string) {
  if (!el) throw new Error('the field is not on screen')
  el.value = value
  el.dispatchEvent(new Event('input'))
}
function submitBtn(): HTMLElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes('Создать группу'),
  )
}

beforeEach(() => {
  vi.mocked(groupsApi.createGroup).mockReset()
  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('MasterGroupCreateView', () => {
  it('G17 (PROMPT №609): shows the «Основное» section heading', () => {
    mount()

    expect(host?.querySelector('.velo-section-title')?.textContent?.trim()).toBe('Основное *')
  })

  it('owner 2026-10-01: an empty submit shows the inline slot error and scrolls to it', async () => {
    if (!('scrollIntoView' in Element.prototype)) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        value: vi.fn(),
        configurable: true,
        writable: true,
      })
    }
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    mount()
    await flush()
    submitBtn()?.click()
    await flush()
    expect(vi.mocked(groupsApi.createGroup)).not.toHaveBeenCalled()
    const slot = host?.querySelector('.v-field-error--open')
    expect(slot?.textContent).toBe('Введите название группы')
    expect(scrollSpy).toHaveBeenCalled()
    scrollSpy.mockRestore()
  })

  it('T24-5/6 (PROMPT №639): both fields carry the placeholder AND a visually-hidden (not deleted) label', () => {
    mount()

    expect(nameInput()?.getAttribute('placeholder')).toBe('Название')
    expect(host?.querySelector('textarea')?.getAttribute('placeholder')).toBe('Описание')

    const labels = Array.from(host?.querySelectorAll('label') ?? [])
    expect(labels).toHaveLength(2)
    // Each component's own hidden-label class -- still real <label> elements
    // (the accessible name), not deleted.
    expect(host?.querySelector('.v-input__label--visually-hidden')?.textContent).toBe('Название')
    expect(host?.querySelector('.v-textarea__label--visually-hidden')?.textContent).toBe('Описание')
  })

  it('an empty name toasts and does not call createGroup', async () => {
    mount()

    submitBtn()?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Введите название группы')
    expect(groupsApi.createGroup).not.toHaveBeenCalled()
  })

  it('on success: calls createGroup with the trimmed name + description, toasts, and navigates to the list', async () => {
    vi.mocked(groupsApi.createGroup).mockResolvedValue({
      id: 'g1',
      name: 'VIP',
      members_count: 0,
      description: null,
    })
    mount()

    typeInto(nameInput(), '  VIP  ')
    submitBtn()?.click()
    await flush()

    expect(groupsApi.createGroup).toHaveBeenCalledWith('VIP', '')
    expect(toastSuccess).toHaveBeenCalledWith('Группа создана')
    expect(push).toHaveBeenCalledWith({ name: 'master-groups' })
  })

  it('on success with a description: calls createGroup with the trimmed description too (owner Q4, PROMPT №610)', async () => {
    vi.mocked(groupsApi.createGroup).mockResolvedValue({
      id: 'g1',
      name: 'VIP',
      members_count: 0,
      description: 'Для продвинутых',
    })
    mount()

    typeInto(nameInput(), 'VIP')
    const descField = host?.querySelector<HTMLTextAreaElement>('textarea')
    typeInto(descField, '  Для продвинутых  ')
    submitBtn()?.click()
    await flush()

    expect(groupsApi.createGroup).toHaveBeenCalledWith('VIP', 'Для продвинутых')
  })

  it('409 duplicate name (conflict): shows the mapped table phrase inline AND as a toast, does not navigate', async () => {
    // B8 (PROMPT №747): 'conflict' IS a real backend code (VeloError base
    // default) -- extractApiError now returns its table phrase regardless
    // of the mocked detail text, and BOTH fieldError and the toast read
    // from the same `message` (.vue:128-130), so both now show it.
    vi.mocked(groupsApi.createGroup).mockRejectedValue(
      new ApiResponseError(409, "Группа с именем 'VIP' уже существует", 'conflict'),
    )
    mount()

    typeInto(nameInput(), 'VIP')
    submitBtn()?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith(
      'Конфликт с текущим состоянием — попробуйте обновить страницу',
    )
    expect(host?.querySelector('.v-input__error')?.textContent).toContain('Конфликт')
    expect(push).not.toHaveBeenCalled()
  })

  it('FE-550: holds the name to 100 characters and the description to 500', () => {
    mount()

    expect(nameInput()?.maxLength).toBe(100)
    expect(host?.querySelector<HTMLTextAreaElement>('textarea')?.maxLength).toBe(500)
  })
})
