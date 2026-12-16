// =============================================================================
// VELO Frontend -- StudentInvite (FE-443): the master's link into his students
// =============================================================================
//
// The link is read on mount so the tap can write the clipboard with no request
// in between (WebKit drops the right to write after one). The tests hold that
// order, the reset behind its confirm, and that a dead link is never copied.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import StudentInvite from '@/components/shared/StudentInvite.vue'
import * as mastersApi from '@/api/masters'

vi.mock('@/api/masters')

const toastSuccess = vi.fn()
const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: vi.fn() }),
}))

const authState = vi.hoisted(() => ({
  user: { first_name: 'Мира', last_name: 'Тестова' } as {
    first_name: string | null
    last_name: string | null
  },
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => authState }))

const OLD = 'https://api.example/i/students__old'
const NEW = 'https://api.example/i/students__new'
const message = (link: string): string => `Мира Тестова приглашает вас в свои ученики\n${link}`

let app: App | null = null
let host: HTMLElement | null = null
let writeText: ReturnType<typeof vi.fn>

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(StudentInvite).use(createTestI18n())
  app.mount(host)
  await flush()
}

function button(label: string, root: ParentNode | null = host): HTMLButtonElement {
  const found = Array.from(root?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
  if (!found) throw new Error(`no button "${label}"`)
  return found
}

const copyButton = (): HTMLButtonElement => button('Пригласить по ссылке')
const dialog = (): HTMLElement | null => document.body.querySelector('.v-modal__overlay')

async function askReset(): Promise<HTMLButtonElement> {
  button('Сбросить ссылку').click()
  await flush()
  return button('Сбросить', dialog())
}

beforeEach(() => {
  vi.mocked(mastersApi.getStudentInvite).mockReset().mockResolvedValue({ invite_url: OLD })
  vi.mocked(mastersApi.resetStudentInvite).mockReset().mockResolvedValue({ invite_url: NEW })
  authState.user = { first_name: 'Мира', last_name: 'Тестова' }
  toastSuccess.mockReset()
  toastError.mockReset()
  writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText },
  })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
})

describe('StudentInvite', () => {
  it('says whom the link is for, under the button', async () => {
    await mount()

    expect(host?.textContent).toContain('все, кто перейдёт, станут вашими учениками')
  })

  it.each([
    ['Мира', null, `Мира приглашает вас в свои ученики\n${OLD}`],
    [null, null, `Приглашение в ученики\n${OLD}`],
  ])('names the master by the parts the account has: %s %s', async (first, last, copied) => {
    authState.user = { first_name: first, last_name: last }
    await mount()

    copyButton().click()

    expect(writeText).toHaveBeenCalledWith(copied)
  })

  it('writes the message with the link read on mount inside the tap, with no request between', async () => {
    await mount()
    expect(writeText).not.toHaveBeenCalled()

    copyButton().click()

    // No await: the clipboard is written in the same task as the tap.
    expect(writeText).toHaveBeenCalledWith(message(OLD))
    await flush()
    expect(mastersApi.getStudentInvite).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Сообщение скопировано')
  })

  it('after a failed read the tap asks again, once however fast it is tapped', async () => {
    vi.mocked(mastersApi.getStudentInvite).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(toastError).not.toHaveBeenCalled()

    copyButton().click()
    copyButton().click()
    await flush()

    expect(mastersApi.getStudentInvite).toHaveBeenCalledTimes(2)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(message(OLD))
  })

  it('a tap that gets no link says so and copies nothing', async () => {
    vi.mocked(mastersApi.getStudentInvite).mockImplementation(() =>
      Promise.reject(new Error('down')),
    )
    await mount()

    copyButton().click()
    await flush()

    expect(writeText).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Не удалось скопировать сообщение')
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('resets only after the confirm, once, and copies the new link from then on', async () => {
    await mount()

    const confirm = await askReset()
    expect(dialog()?.textContent).toContain('Старая перестанет работать')
    expect(mastersApi.resetStudentInvite).not.toHaveBeenCalled()

    confirm.click()
    confirm.click()
    await flush()

    expect(mastersApi.resetStudentInvite).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Старая ссылка больше не работает')
    copyButton().click()
    expect(writeText).toHaveBeenCalledWith(message(NEW))
  })

  it('cancel leaves the link as it was', async () => {
    await mount()
    await askReset()

    button('Отмена', dialog()).click()
    await flush()

    expect(mastersApi.resetStudentInvite).not.toHaveBeenCalled()
    copyButton().click()
    expect(writeText).toHaveBeenCalledWith(message(OLD))
  })

  it('a read that lands after a reset does not bring the old link back', async () => {
    let answer: (value: { invite_url: string }) => void = () => {}
    vi.mocked(mastersApi.getStudentInvite).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await mount()

    ;(await askReset()).click()
    await flush()
    answer({ invite_url: OLD })
    await flush()

    copyButton().click()
    expect(writeText).toHaveBeenCalledWith(message(NEW))
  })

  it('a failed reset says so and reads the link again: the held one may be dead', async () => {
    vi.mocked(mastersApi.resetStudentInvite).mockRejectedValueOnce(new Error('timeout'))
    vi.mocked(mastersApi.getStudentInvite)
      .mockResolvedValueOnce({ invite_url: OLD })
      .mockResolvedValueOnce({ invite_url: NEW })
    await mount()

    ;(await askReset()).click()
    await flush()

    expect(toastError).toHaveBeenCalledWith('Не удалось сбросить ссылку')
    copyButton().click()
    expect(writeText).toHaveBeenCalledWith(message(NEW))
  })
})
