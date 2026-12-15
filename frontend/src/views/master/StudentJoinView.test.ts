// =============================================================================
// VELO Frontend -- StudentJoinView Screen Tests (FE-443)
// =============================================================================
//
// Landing for the students__<token> deeplink. The person must see whom they
// were added to: success stays on screen, unlike GroupJoinView's toast.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import StudentJoinView from '@/views/master/StudentJoinView.vue'
import * as mastersApi from '@/api/masters'
import { ApiResponseError } from '@/api/client'

vi.mock('@/api/masters')

const push = vi.fn()
const replace = vi.fn()
const TOKEN = 'a'.repeat(43)
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { token: TOKEN } }),
  useRouter: () => ({ push, replace }),
}))

const ANSWER = { master_id: 'm1', master_name: 'Мария Иванова' }

let app: App | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

async function mount(): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(StudentJoinView).use(createTestI18n())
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
  vi.mocked(mastersApi.joinStudentInvite).mockReset().mockResolvedValue(ANSWER)
  push.mockReset().mockResolvedValue(undefined)
  replace.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('StudentJoinView', () => {
  it('shows the check while the join is in flight', async () => {
    vi.mocked(mastersApi.joinStudentInvite).mockReturnValue(new Promise(() => {}))
    await mount()

    expect(text()).toContain('Проверяем приглашение…')
  })

  it('joins with the route token and stays, naming the master', async () => {
    await mount()

    expect(mastersApi.joinStudentInvite).toHaveBeenCalledWith(TOKEN)
    expect(text()).toContain('Вы теперь ученик мастера')
    expect(text()).toContain('Мария Иванова')
    expect(replace).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  it("opens the master's page with the start screen under it", async () => {
    await mount()

    press('Расписание мастера')
    await flush()

    expect(replace).toHaveBeenCalledWith({ name: 'root' })
    expect(push).toHaveBeenCalledWith({ name: 'user-master-public', params: { id: 'm1' } })
    expect(replace.mock.invocationCallOrder[0]).toBeLessThan(push.mock.invocationCallOrder[0] ?? 0)
  })

  it('goes home from the success screen', async () => {
    await mount()

    press('На главную')

    expect(replace).toHaveBeenCalledWith({ name: 'root' })
  })

  it.each([
    [403, 'forbidden', 'Мастер ограничил вам доступ'],
    [404, 'not_found', 'Ссылка недействительна'],
    [422, 'validation_error', 'Ссылка недействительна'],
    [409, 'own_invite', 'Это ваша ссылка'],
  ])('%i %s: a final answer, no retry', async (status, code, title) => {
    vi.mocked(mastersApi.joinStudentInvite).mockRejectedValueOnce(
      new ApiResponseError(status, code, code),
    )
    await mount()

    expect(text()).toContain(title)
    expect(text()).not.toContain('Вы теперь ученик')
    expect(buttons()).toEqual(['На главную'])
    press('На главную')
    expect(replace).toHaveBeenCalledWith({ name: 'root' })
  })

  it.each([
    ['a lost connection', new Error('network')],
    ['another refusal', new ApiResponseError(409, 'conflict', 'conflict')],
  ])('%s: offers a retry, and the retry joins', async (_what, failure) => {
    vi.mocked(mastersApi.joinStudentInvite).mockRejectedValueOnce(failure)
    await mount()

    expect(text()).toContain('Не удалось проверить приглашение')
    expect(text()).not.toContain('Ссылка недействительна')

    press('Повторить')
    await flush()

    expect(mastersApi.joinStudentInvite).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Мария Иванова')
  })
})
