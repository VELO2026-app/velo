// =============================================================================
// VELO Frontend -- PersonalLinkView Screen Tests (FE-446)
// =============================================================================
//
// Landing for the personal__<token> deeplink. A link that opens takes the
// person on to the practice; every refusal of the backend has its own words,
// and only a failure that says nothing about the link offers a retry.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import PersonalLinkView from '@/views/user/PersonalLinkView.vue'
import * as oneOnOneApi from '@/api/oneOnOne'
import { ApiResponseError } from '@/api/client'

vi.mock('@/api/oneOnOne')

const replace = vi.fn()
const TOKEN = 'a'.repeat(43)
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { token: TOKEN } }),
  useRouter: () => ({ replace }),
}))

let app: App | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(PersonalLinkView).use(createTestI18n())
  app.mount(host)
  await flush()
}

function text(): string {
  return host?.textContent ?? ''
}

function buttons(): string[] {
  return Array.from(host?.querySelectorAll('button') ?? [], (b) => b.textContent?.trim() ?? '')
}

function press(label: string): void {
  const found = Array.from(host?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
  if (!found) throw new Error(`no button "${label}"`)
  found.click()
}

beforeEach(() => {
  vi.mocked(oneOnOneApi.openOneOnOneLink).mockReset().mockResolvedValue({ practice_id: 'p1' })
  replace.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('PersonalLinkView', () => {
  it('shows the check while the link is being opened', async () => {
    vi.mocked(oneOnOneApi.openOneOnOneLink).mockReturnValue(new Promise(() => {}))
    await mount()

    expect(text()).toContain('Проверяем приглашение…')
    expect(replace).not.toHaveBeenCalled()
  })

  it('opens the link of the route and puts the practice in its place', async () => {
    await mount()

    expect(oneOnOneApi.openOneOnOneLink).toHaveBeenCalledWith(TOKEN)
    expect(replace).toHaveBeenCalledExactlyOnceWith({
      name: 'practice-detail',
      params: { id: 'p1' },
    })
  })

  it('takes nobody anywhere when the answer comes after they left', async () => {
    let answer: (value: { practice_id: string }) => void = () => {}
    vi.mocked(oneOnOneApi.openOneOnOneLink).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await mount()

    app?.unmount()
    app = null
    answer({ practice_id: 'p1' })
    await flush()

    expect(replace).not.toHaveBeenCalled()
  })

  it.each([
    [409, 'link_used', 'Ссылка уже использована', 'Напишите мастеру, если это ошибка.'],
    [404, 'link_not_found', 'Ссылка недействительна', 'скопирована не полностью'],
    [422, 'validation_error', 'Ссылка недействительна', 'скопирована не полностью'],
    [409, 'own_link', 'Это ваша ссылка', 'Отправьте её человеку'],
    [409, 'practice_not_open', 'Запись уже закрыта', 'Время начала прошло'],
    [403, 'blocked', 'Доступ ограничен', 'Записаться по этой ссылке не получится'],
  ])('%i %s: a final answer, no retry', async (status, code, title, body) => {
    vi.mocked(oneOnOneApi.openOneOnOneLink).mockRejectedValueOnce(
      new ApiResponseError(status, code, code),
    )
    await mount()

    expect(text()).toContain(title)
    expect(text()).toContain(body)
    expect(buttons()).toEqual(['На главную'])
    press('На главную')
    expect(replace).toHaveBeenCalledExactlyOnceWith({ name: 'root' })
  })

  it.each([
    ['a lost connection', new Error('network')],
    ['a server failure', new ApiResponseError(500, 'boom', 'internal_error')],
    ['a conflict it has no words for', new ApiResponseError(409, 'conflict', 'conflict')],
  ])('%s: offers a retry, and the retry opens the link', async (_what, failure) => {
    vi.mocked(oneOnOneApi.openOneOnOneLink).mockRejectedValueOnce(failure)
    await mount()

    expect(text()).toContain('Не удалось проверить приглашение')
    expect(replace).not.toHaveBeenCalled()

    press('Повторить')
    await flush()

    expect(oneOnOneApi.openOneOnOneLink).toHaveBeenCalledTimes(2)
    expect(replace).toHaveBeenCalledExactlyOnceWith({
      name: 'practice-detail',
      params: { id: 'p1' },
    })
  })
})
