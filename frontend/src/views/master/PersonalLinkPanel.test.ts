// =============================================================================
// VELO Frontend -- PersonalLinkPanel tests (FE-445)
// =============================================================================
//
// The card decides two things that cannot be walked back: approving or
// declining a request (money moves, a person loses or gains the practice) and
// issuing a link (every earlier one stops working). So the assertions are
// which endpoint fires, with which id, and that it does NOT fire before the
// confirmation a destructive step asks for.
//
// Real Colada over a mocked @/api/oneOnOneMaster: the background refresh on a
// return to the app is part of what is under test. Only Date is faked: the
// card compares the practice's start with the clock.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions, useQueryScopeStore } from '@/composables/queries/setup'
import PersonalLinkPanel from '@/views/master/PersonalLinkPanel.vue'
import { forgetPersonalLink } from '@/composables/queries/personalRequests'
import * as oneOnOneApi from '@/api/oneOnOneMaster'
import { ApiResponseError } from '@/api/client'
import type {
  AttendanceResponse,
  BookingStatus,
  OneOnOneRequestResponse,
  PracticeResponse,
} from '@/api/types'

vi.mock('@/api/oneOnOneMaster')

const route = reactive<{ query: Record<string, string | undefined> }>({ query: {} })
const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ replace }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

const authState: { user: { id: string } } = { user: { id: 'master_1' } }
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
  }),
}))

const myPracticesChanged = vi.hoisted(() => vi.fn())
vi.mock('@/composables/queries/master', () => ({ myPracticesChanged }))

const list = vi.mocked(oneOnOneApi.getOneOnOneRequests)
const issue = vi.mocked(oneOnOneApi.issueOneOnOneLink)
const accept = vi.mocked(oneOnOneApi.acceptOneOnOneRequest)
const decline = vi.mocked(oneOnOneApi.declineOneOnOneRequest)
const writeText = vi.fn()

const URL_1 = 'https://api.example.com/i/personal__first'
const URL_2 = 'https://api.example.com/i/personal__second'

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'master_1',
    practice_type: 'one_on_one',
    status: 'scheduled',
    title: 'Разговор вдвоём',
    scheduled_at: '2026-12-20T10:00:00Z',
    timezone: 'Europe/Kyiv',
    addressee_user_id: null,
    ...overrides,
  } as PracticeResponse
}

function request(overrides: Partial<OneOnOneRequestResponse> = {}): OneOnOneRequestResponse {
  return {
    id: 'r1',
    practice_id: 'p1',
    user_id: 'u1',
    user_name: 'Анна',
    status: 'open',
    held_cents: 0,
    created_at: '2026-12-16T08:00:00Z',
    decided_at: null,
    ...overrides,
  }
}

function participants(userId: string, status: BookingStatus): AttendanceResponse {
  return { items: [{ user_id: userId, status }] } as unknown as AttendanceResponse
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia
const shown = ref<PracticeResponse>(practice())
const roster = ref<AttendanceResponse | null>(null)
const changed = vi.fn()

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(
    defineComponent({
      render: () =>
        h(PersonalLinkPanel, {
          practice: shown.value,
          attendance: roster.value,
          onChanged: changed,
        }),
    }),
  ).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
}

function unmount(): void {
  app?.unmount()
  app = null
  host?.remove()
  host = null
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function open(): Promise<void> {
  mount()
  await flush()
}

function text(): string {
  return host?.textContent ?? ''
}

function byTestId(id: string): HTMLElement | null {
  return host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
}

async function tap(id: string): Promise<void> {
  const el = byTestId(id)
  if (!el) throw new Error(`no [data-testid="${id}"] on screen`)
  el.click()
  await flush()
}

/** The open confirmation dialog (VModal is teleported to the body), or null. */
function dialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay')
}

async function answerDialog(label: string): Promise<void> {
  const button = Array.from(dialog()?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
  if (!button) throw new Error(`no "${label}" in the dialog`)
  button.click()
  await flush()
}

async function returnToApp(): Promise<void> {
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-16T09:00:00Z'))
  vi.resetAllMocks()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  pinia = createPinia()
  setActivePinia(pinia)
  forgetPersonalLink('p1')
  route.query = {}
  authState.user = { id: 'master_1' }
  shown.value = practice()
  roster.value = null
  list.mockResolvedValue([])
  issue.mockResolvedValue({ url: URL_1 })
  myPracticesChanged.mockResolvedValue(undefined)
})

afterEach(() => {
  unmount()
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
  vi.useRealTimers()
})

describe('waiting for somebody to follow the link', () => {
  it('asks before issuing, without claiming that a link was ever issued', async () => {
    await open()
    expect(text()).toContain('Ждёт перехода')
    expect(text()).toContain('Если вы уже отправили ссылку, дождитесь запроса')
    expect(text()).not.toContain('видна только сразу после создания')
    expect(byTestId('personal-link-issue')?.textContent?.trim()).toBe('Создать ссылку')

    await tap('personal-link-issue')
    expect(dialog()?.textContent).toContain(
      'Если вы уже отправляли ссылку, она перестанет работать',
    )
    expect(dialog()?.textContent).not.toContain('Прежняя ссылка')
    expect(issue).not.toHaveBeenCalled()

    await answerDialog('Создать ссылку')
    expect(issue).toHaveBeenCalledWith('p1')
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
  })

  it('issues nothing when the confirmation is cancelled', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Отмена')
    expect(issue).not.toHaveBeenCalled()
  })

  it('copies the ready message with the link, as often as asked, and issues no new link', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    await tap('personal-link-copy')
    await tap('personal-link-copy')
    const message = `Разговор вдвоём\n20 декабря, 12:00 (UTC+2)\n${URL_1}`
    expect(writeText.mock.calls).toEqual([[message], [message]])
    expect(issue).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Сообщение скопировано')
  })

  it('says so when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    await tap('personal-link-copy')
    expect(toastError).toHaveBeenCalledWith('Не удалось скопировать сообщение')
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('keeps the link with Copy when the master comes back to the screen in the same session', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    unmount()
    await open()
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
    expect(byTestId('personal-link-copy')).not.toBeNull()
  })

  it('does not offer a link issued in a session that has ended', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    unmount()
    useQueryScopeStore().$reset()
    await open()
    expect(byTestId('personal-link-url')).toBeNull()
    expect(byTestId('personal-link-issue')).not.toBeNull()
  })

  it('replaces the link with the new one', async () => {
    issue.mockResolvedValueOnce({ url: URL_1 }).mockResolvedValueOnce({ url: URL_2 })
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    await tap('personal-link-reissue')
    expect(dialog()?.textContent).toContain('Прежняя ссылка перестанет работать')
    await answerDialog('Создать новую')
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_2)
  })

  it('keeps the previous link when the server refuses a new one', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    issue.mockRejectedValue(new ApiResponseError(409, 'closed', 'practice_not_open'))
    await tap('personal-link-reissue')
    await answerDialog('Создать новую')

    expect(toastError).toHaveBeenCalledWith(
      'Запись уже закрыта: время начала прошло, её отменили или ещё не опубликовали.',
    )
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
  })

  it('drops the previous link when a new one failed without an answer', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    issue.mockRejectedValue(new ApiResponseError(502, 'gateway'))
    await tap('personal-link-reissue')
    await answerDialog('Создать новую')

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(byTestId('personal-link-url')).toBeNull()
  })

  it('reads the requests again when the refusal says one is already waiting', async () => {
    await open()
    issue.mockRejectedValue(new ApiResponseError(409, 'open', 'request_open'))
    list.mockResolvedValue([request()])

    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    expect(toastError).toHaveBeenCalledWith(
      'По ссылке уже пришёл запрос. Сначала ответьте на него.',
    )
    expect(changed).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Запрос от Анна')
  })
})

describe('an open request', () => {
  beforeEach(() => {
    list.mockResolvedValue([request()])
    accept.mockResolvedValue({
      request: request({ status: 'accepted' }),
      booking_id: 'b1',
      awaiting_payment: false,
    })
    decline.mockResolvedValue(request({ status: 'declined' }))
  })

  it('shows the master who asks, with Approve and Decline', async () => {
    await open()
    expect(text()).toContain('Запрос от Анна')
    expect(byTestId('personal-link-accept')).not.toBeNull()
    expect(byTestId('personal-link-decline')).not.toBeNull()
    expect(byTestId('personal-link-issue')).toBeNull()
  })

  it('shows somebody else who manages the practice the request without the buttons', async () => {
    authState.user = { id: 'curator_1' }
    await open()
    expect(text()).toContain('Ответить на запрос может только мастер')
    expect(byTestId('personal-link-accept')).toBeNull()
    expect(byTestId('personal-link-decline')).toBeNull()
  })

  it('offers no answer once the start time has passed', async () => {
    shown.value = practice({ scheduled_at: '2026-12-16T08:30:00Z' })
    await open()
    expect(text()).toContain('Время начала прошло, ответить на запрос уже нельзя')
    expect(byTestId('personal-link-accept')).toBeNull()
  })

  it('offers no answer on a practice that is no longer scheduled', async () => {
    shown.value = practice({ status: 'live' })
    await open()
    expect(byTestId('personal-link-no-answer')).not.toBeNull()
    expect(byTestId('personal-link-accept')).toBeNull()
  })

  it('approves that request and shows who it is', async () => {
    await open()
    list.mockResolvedValue([request({ status: 'accepted' })])

    await tap('personal-link-accept')

    expect(accept).toHaveBeenCalledWith('r1')
    expect(decline).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('Запрос одобрен')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(myPracticesChanged).toHaveBeenCalledTimes(1)
    expect(byTestId('personal-link-accepted')?.textContent).toContain('Анна')
    expect(byTestId('personal-link-issue')).toBeNull()
  })

  it('says the booking waits for a payment when the server made none', async () => {
    accept.mockResolvedValue({
      request: request({ status: 'accepted' }),
      booking_id: null,
      awaiting_payment: true,
    })
    await open()
    await tap('personal-link-accept')
    expect(toastSuccess).toHaveBeenCalledWith('Запрос одобрен. Запись появится после оплаты')
  })

  it('shows the answer at once, before the list is read again', async () => {
    await open()
    list.mockReturnValue(new Promise(() => {}))
    await tap('personal-link-accept')
    expect(byTestId('personal-link-request')).toBeNull()
    expect(byTestId('personal-link-accepted')).not.toBeNull()
  })

  it('sends one answer however many times the button is tapped', async () => {
    accept.mockReturnValue(new Promise(() => {}))
    await open()
    const button = byTestId('personal-link-accept')
    button?.click()
    button?.click()
    await flush()
    expect(accept).toHaveBeenCalledTimes(1)
  })

  it('declines only after the confirmation, then offers a new link without asking', async () => {
    await open()

    await tap('personal-link-decline')
    expect(dialog()?.textContent).toContain('Отклонить запрос от Анна?')
    expect(decline).not.toHaveBeenCalled()

    list.mockResolvedValue([request({ status: 'declined' })])
    await answerDialog('Отклонить')

    expect(decline).toHaveBeenCalledWith('r1')
    expect(accept).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('Запрос отклонён')
    expect(text()).toContain('Запрос от Анна отклонён')
    expect(byTestId('personal-link-issue')?.textContent?.trim()).toBe('Создать новую ссылку')

    dialog()?.remove()
    await tap('personal-link-issue')
    expect(issue).toHaveBeenCalledWith('p1')
  })

  it('declines nothing when the confirmation is cancelled', async () => {
    await open()
    await tap('personal-link-decline')
    await answerDialog('Отмена')
    expect(decline).not.toHaveBeenCalled()
    expect(byTestId('personal-link-request')).not.toBeNull()
  })

  it('tells the master that held money goes back', async () => {
    list.mockResolvedValue([request({ held_cents: 2500 })])
    await open()
    await tap('personal-link-decline')
    expect(dialog()?.textContent).toContain('Оплата вернётся на баланс этого человека.')
  })

  it('says nothing about money when none was held', async () => {
    await open()
    await tap('personal-link-decline')
    expect(dialog()?.textContent).not.toContain('Оплата вернётся')
  })

  it.each([
    ['accept', 'request_decided', 'На этот запрос уже ответили или он закрыт.'],
    ['accept', 'request_expired', 'Время начала прошло, ответить на запрос уже нельзя.'],
    ['decline', 'request_decided', 'На этот запрос уже ответили или он закрыт.'],
  ] as const)(
    '%s refused with %s: says why and reads the state again',
    async (verb, code, words) => {
      const refusal = new ApiResponseError(409, 'refused', code)
      accept.mockRejectedValue(refusal)
      decline.mockRejectedValue(refusal)
      await open()
      list.mockClear().mockResolvedValue([request({ status: 'cancelled' })])

      if (verb === 'accept') await tap('personal-link-accept')
      else {
        await tap('personal-link-decline')
        await answerDialog('Отклонить')
      }

      expect(toastError).toHaveBeenCalledWith(words)
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(list).toHaveBeenCalled()
      expect(changed).toHaveBeenCalledTimes(1)
      expect(byTestId('personal-link-request')).toBeNull()
    },
  )

  it.each([
    ['accept', 'Не удалось одобрить запрос'],
    ['decline', 'Не удалось отклонить запрос'],
  ] as const)('%s failed on the server: keeps the request on screen', async (verb, words) => {
    accept.mockRejectedValue(new Error('offline'))
    decline.mockRejectedValue(new Error('offline'))
    await open()
    list.mockClear()

    if (verb === 'accept') await tap('personal-link-accept')
    else {
      await tap('personal-link-decline')
      await answerDialog('Отклонить')
    }

    expect(toastError).toHaveBeenCalledWith(words)
    expect(list).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    expect(byTestId('personal-link-request')).not.toBeNull()
  })
})

describe('after a decline', () => {
  beforeEach(() => {
    list.mockResolvedValue([request()])
    decline.mockResolvedValue(request({ status: 'declined' }))
  })

  async function declineHere(): Promise<void> {
    await open()
    await tap('personal-link-decline')
    list.mockResolvedValue([request({ status: 'declined' })])
    await answerDialog('Отклонить')
    dialog()?.remove()
  }

  it('waits for the request again once the new link is issued here', async () => {
    await declineHere()
    await tap('personal-link-issue')

    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
    expect(text()).toContain('Ждёт перехода')
    expect(text()).not.toContain('отклонён')
  })

  it('still offers a new link without asking after an issue that was refused', async () => {
    issue.mockRejectedValueOnce(new ApiResponseError(429, 'slow down'))
    await declineHere()

    await tap('personal-link-issue')
    expect(text()).toContain('Запрос от Анна отклонён')

    await tap('personal-link-issue')
    expect(issue).toHaveBeenCalledTimes(2)
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
  })

  it('does not take a later decline made elsewhere for the one made here', async () => {
    await declineHere()

    list.mockResolvedValue([
      request({ id: 'r2', user_name: 'Борис', status: 'declined' }),
      request({ status: 'declined' }),
    ])
    await returnToApp()

    expect(text()).toContain('Ждёт перехода')
    expect(text()).not.toContain('отклонён')
    await tap('personal-link-issue')
    expect(dialog()).not.toBeNull()
    expect(issue).not.toHaveBeenCalled()
  })

  it('a reload after the new link was issued waits for the request and asks before another', async () => {
    await declineHere()
    await tap('personal-link-issue')
    expect(issue).toHaveBeenCalledTimes(1)

    // A reload: a new component, an empty cache and no held url. The newest request is
    // still the declined one.
    unmount()
    forgetPersonalLink('p1')
    pinia = createPinia()
    setActivePinia(pinia)
    await open()

    expect(text()).toContain('Ждёт перехода')
    expect(text()).not.toContain('отклонён')
    await tap('personal-link-issue')
    expect(dialog()).not.toBeNull()
    expect(issue).toHaveBeenCalledTimes(1)
  })
})

describe('an approved request', () => {
  beforeEach(() => {
    list.mockResolvedValue([request({ status: 'accepted' })])
    shown.value = practice({ addressee_user_id: 'u1' })
  })

  it.each(['pending', 'confirmed'] as const)(
    'draws no panel for a booked person (%s)',
    async (status) => {
      roster.value = participants('u1', status)
      await open()
      expect(byTestId('personal-link')).toBeNull()
      expect(text()).not.toContain('Записан')
      expect(text()).not.toContain('Запрос одобрен')
      expect(text()).not.toContain('Записи пока нет')
    },
  )

  it('says there is no booking yet when the participants have nobody', async () => {
    roster.value = participants('u1', 'cancelled')
    await open()
    expect(byTestId('personal-link-accepted')?.textContent).toContain('Запрос одобрен: Анна')
    expect(text()).toContain('Записи пока нет')
  })

  it('claims nothing about the booking while the participants are unknown', async () => {
    await open()
    expect(text()).toContain('Запрос одобрен: Анна')
    expect(text()).not.toContain('Записи пока нет')
  })

  it('knows the booked person before the practice names its addressee', async () => {
    shown.value = practice({ addressee_user_id: null })
    roster.value = participants('u1', 'confirmed')
    await open()
    expect(byTestId('personal-link')).toBeNull()
    expect(byTestId('personal-link-issue')).toBeNull()
  })

  it('waits for a link again when the addressee was removed', async () => {
    shown.value = practice({ addressee_user_id: null })
    roster.value = { items: [] } as unknown as AttendanceResponse
    await open()
    expect(text()).toContain('Ждёт перехода')
  })

  it('draws nothing when the practice is for somebody else by now', async () => {
    shown.value = practice({ addressee_user_id: 'u2' })
    await open()
    expect(byTestId('personal-link')).toBeNull()
  })
})

describe('where there is nothing to draw', () => {
  it('draws nothing for a practice whose addressee was picked from the students', async () => {
    shown.value = practice({ addressee_user_id: 'u7' })
    await open()
    expect(byTestId('personal-link')).toBeNull()
  })

  it('draws no loader for it while the requests are read', async () => {
    shown.value = practice({ addressee_user_id: 'u7' })
    list.mockReturnValue(new Promise(() => {}))
    await open()
    expect(byTestId('personal-link')).toBeNull()
  })

  it('draws nothing for a reader who does not manage the practice', async () => {
    list.mockRejectedValue(new ApiResponseError(404, 'none', 'not_found'))
    await open()
    expect(byTestId('personal-link')).toBeNull()
  })

  it('draws nothing for a practice that has started with nobody by the link', async () => {
    shown.value = practice({ scheduled_at: '2026-12-16T08:30:00Z' })
    await open()
    expect(byTestId('personal-link')).toBeNull()
  })

  it('tells a draft that the link comes after publication', async () => {
    shown.value = practice({ status: 'draft' })
    await open()
    expect(text()).toContain('Личную ссылку можно будет получить после публикации')
    expect(byTestId('personal-link-issue')).toBeNull()
  })
})

describe('loading', () => {
  it('holds a loader until the first answer', async () => {
    list.mockReturnValue(new Promise(() => {}))
    await open()
    expect(byTestId('personal-link')).not.toBeNull()
    expect(byTestId('personal-link-state')).toBeNull()
    expect(byTestId('personal-link-issue')).toBeNull()
  })

  it('a failed first read is an error with Retry, not an empty state', async () => {
    list.mockRejectedValue(new ApiResponseError(500, 'boom', 'internal_error'))
    await open()
    expect(text()).toContain('Не удалось загрузить запросы по личной ссылке')
    expect(byTestId('personal-link-issue')).toBeNull()

    list.mockResolvedValue([request()])
    await tap('personal-link-retry')
    expect(text()).toContain('Запрос от Анна')
  })
})

describe('a return to the app', () => {
  it('shows a request that came while the screen was open, and takes back the spent link', async () => {
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')
    expect(byTestId('personal-link-url')).not.toBeNull()

    list.mockResolvedValue([request()])
    await returnToApp()
    expect(text()).toContain('Запрос от Анна')

    // Declined on another device: the link issued above is spent, so it is not offered again,
    // and whether a newer one was sent from there is unknown here.
    list.mockResolvedValue([request({ status: 'declined' })])
    await returnToApp()
    expect(byTestId('personal-link-url')).toBeNull()
    expect(text()).toContain('Ждёт перехода')
    expect(text()).not.toContain('отклонён')
    await tap('personal-link-issue')
    expect(dialog()).not.toBeNull()
    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('keeps the link when nothing has come by it', async () => {
    list.mockResolvedValue([request({ id: 'r0', status: 'declined' })])
    await open()
    await tap('personal-link-issue')
    await answerDialog('Создать ссылку')

    await returnToApp()
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
  })

  it('keeps the request on screen while it is read again', async () => {
    list.mockResolvedValue([request()])
    await open()
    list.mockClear().mockReturnValue(new Promise(() => {}))

    await returnToApp()
    expect(list).toHaveBeenCalledTimes(1)
    expect(byTestId('personal-link-accept')).not.toBeNull()
  })

  it('keeps the request and says so when the read fails', async () => {
    list.mockResolvedValue([request()])
    await open()
    list.mockRejectedValue(new ApiResponseError(500, 'boom', 'internal_error'))

    await returnToApp()
    expect(byTestId('personal-link-accept')).not.toBeNull()
    expect(text()).toContain('Не удалось обновить')
  })
})

describe('?link=new (the screen opened right after the create)', () => {
  beforeEach(() => {
    route.query = { link: 'new', from: 'create' }
  })

  it('issues the first link without a tap and takes the flag off the route', async () => {
    await open()
    expect(issue).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith({ query: { link: undefined, from: 'create' } })
    expect(byTestId('personal-link-url')?.textContent).toBe(URL_1)
  })

  it('issues once, whatever the screen learns afterwards', async () => {
    issue.mockRejectedValue(new Error('offline'))
    await open()
    shown.value = practice({ title: 'Другое название' })
    list.mockResolvedValue([request({ id: 'r0', status: 'declined' })])
    await returnToApp()
    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('issues nothing when a request is already waiting', async () => {
    list.mockResolvedValue([request()])
    await open()
    expect(issue).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('waits for the requests before it decides', async () => {
    list.mockReturnValue(new Promise(() => {}))
    await open()
    expect(issue).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })

  it('waits for a practice still read as a draft to arrive published', async () => {
    shown.value = practice({ status: 'draft' })
    await open()
    expect(issue).not.toHaveBeenCalled()

    shown.value = practice()
    await flush()
    expect(issue).toHaveBeenCalledTimes(1)
  })

  it('does nothing without the flag', async () => {
    route.query = {}
    await open()
    expect(issue).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })
})
