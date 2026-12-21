// ClientEmail (FE-489): the client's address on the psychologist's screens --
// no address, no line; a copy button; personal data stays out of attributes
// and out of recordings.
import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import ClientEmail from '@/components/shared/ClientEmail.vue'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))

const writeText = vi.fn()
let app: App | null = null
let root: HTMLElement | null = null

function mount(email: string | null): HTMLElement {
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(ClientEmail, { email }).use(createTestI18n())
  app.mount(root)
  return root
}

async function press(el: HTMLElement): Promise<void> {
  el.querySelector<HTMLButtonElement>('[data-testid="client-email-copy"]')?.click()
  await Promise.resolve()
  await nextTick()
}

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  toast.success.mockReset()
  toast.error.mockReset()
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  document.getSelection()?.removeAllRanges()
  vi.unstubAllGlobals()
})

describe('ClientEmail', () => {
  it('draws nothing without an address', () => {
    expect(mount(null).querySelector('[data-testid="client-email"]')).toBeNull()
  })

  it('shows the address in a block that recordings skip, and in no attribute', () => {
    const el = mount('client@example.com')
    const line = el.querySelector('[data-testid="client-email"]')

    expect(line?.textContent?.trim()).toBe('client@example.com')
    expect(line?.classList.contains('ph-no-capture')).toBe(true)
    const attributes = [...el.querySelectorAll('*')].flatMap((node) =>
      [...node.attributes].map((attribute) => attribute.value),
    )
    expect(attributes.join(' ')).not.toContain('@')
  })

  it('copies the address and says so', async () => {
    const el = mount('client@example.com')

    await press(el)

    expect(writeText).toHaveBeenCalledWith('client@example.com')
    expect(toast.success).toHaveBeenCalledWith('Почта скопирована')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('selects the address for a manual copy when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const el = mount('client@example.com')

    await press(el)

    expect(document.getSelection()?.toString()).toBe('client@example.com')
    expect(toast.error).toHaveBeenCalledWith('Не удалось скопировать. Адрес выделен')
    expect(toast.success).not.toHaveBeenCalled()
  })
})
