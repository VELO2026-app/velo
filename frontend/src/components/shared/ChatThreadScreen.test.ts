// =============================================================================
// VELO Frontend -- ChatThreadScreen Tests (Phase 6 / T2, H-T2-UI)
// =============================================================================
//
// THE thread, shared by both roles (UserChatView / MasterChatView are thin
// peer-resolving wrappers). Seam: @/api/chats, mocked whole. Real Pinia for
// the auth store -- bubble alignment keys off authStore.user.id vs sender.
//
// What is under test, and why:
//   1. HISTORY ORDER -- comms feeds NEWEST-first; the screen must reverse
//      to top-down reading order. Asserted on rendered body order, not on
//      internal state.
//   2. READ ON SIGHT -- markChatRead fires on mount (the list badge dies
//      exactly when the messages were actually seen), and AGAIN when the
//      poll delivers new messages.
//   3. SEND -- posts the trimmed body to THIS thread, appends the returned
//      message (comms' copy, not the local draft), clears the draft.
//      Negative twin: a failed send keeps the draft (nothing typed is
//      lost) and appends nothing.
//   4. POLLING -- fake timers: the 12s tick refetches; growth re-reads.
//   5. Bubble alignment: sender===me -> mine, else peer.
//   6. BE-166 translation states (body: null -> the wording), the 3s
//      translating leash and the same-id state flip re-render.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import ChatThreadScreen from '@/components/shared/ChatThreadScreen.vue'
import * as chatsApi from '@/api/chats'
import type { ChatMessage } from '@/api/chats'
import { ApiResponseError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import type { UserResponse } from '@/api/types'

vi.mock('@/api/chats')

// FE-342: the chat composer takes its mic from COMPOSER_VOICE_INPUT (the transcription service is
// connected AND the instance turns `llm` on). A getter over this holder lets a test flip it.
const voiceFlag = vi.hoisted(() => ({ enabled: true }))
vi.mock('@/utils/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/constants')>()
  return {
    ...actual,
    get COMPOSER_VOICE_INPUT() {
      return voiceFlag.enabled
    },
  }
})

// FE-261: the support mark follows the skin's `supportMark` setting; the test
// build ships the core skin ('logo'), so a test flips it here.
const skin = vi.hoisted(() => ({ supportMark: 'logo' as 'logo' | 'icon' }))
vi.mock('virtual:skin-brand', async (importOriginal) => ({
  ...(await importOriginal<typeof import('virtual:skin-brand')>()),
  get SKIN_SUPPORT_MARK() {
    return skin.supportMark
  },
}))
const LOGO_SET = ['/icons/mandala-blue.png', '/icons/velo-word-blue.svg']
const BRAND_ICON = ['/icons/favicon.svg']

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: vi.fn() }),
}))

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const MY_ID = 'me-1'
const THREAD_ID = 'thread-1'
let keySeq = 0

function me(): UserResponse {
  return {
    id: MY_ID,
    telegram_id: 1,
    role: 'user',
    first_name: 'Аня',
    last_name: 'Иванова',
    avatar_url: null,
    timezone: 'Europe/Moscow',
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: true,
    master_onboarding_completed: false,
    phone: null,
    bio: null,
    email: null,
    role_switch: null,
  } as unknown as UserResponse
}

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm-1',
    thread_id: THREAD_ID,
    sender: 'peer-1',
    body: 'привет',
    created_at: '2026-08-07T09:00:00+00:00',
    ...overrides,
  }
}

/** comms order: NEWEST first. */
function feed(messages: ChatMessage[]) {
  return { messages, next_cursor: null }
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(ChatThreadScreen, {
    threadId: THREAD_ID,
    peer: { user_id: 'peer-1', name: 'Анна Петрова', avatar_url: null },
    peerFallback: 'Мастер',
  }).use(createTestI18n())
  app.use(pinia)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

function bodies(): string[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.chat-thread__body') ?? []).map(
    (el) => el.textContent?.trim() ?? '',
  )
}

function composerTextarea(): HTMLTextAreaElement {
  const el = host?.querySelector<HTMLTextAreaElement>('.chat-thread__composer textarea')
  if (!el) throw new Error('no composer textarea')
  return el
}

function sendBtn(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('[data-testid="chat-send"]')
  if (!el) throw new Error('no send button')
  return el
}

async function type(text: string): Promise<void> {
  const ta = composerTextarea()
  ta.value = text
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
}

beforeEach(() => {
  voiceFlag.enabled = true
  skin.supportMark = 'logo'
  pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = me()

  toastError.mockReset()
  vi.mocked(chatsApi.listChatMessages).mockReset().mockResolvedValue(feed([]))
  vi.mocked(chatsApi.markChatRead).mockReset().mockResolvedValue({ unread: 0 })
  vi.mocked(chatsApi.sendChatMessage).mockReset()
  // The automock would leave the screen's key factory returning undefined --
  // give it a countable, assertable implementation.
  keySeq = 0
  vi.mocked(chatsApi.newIdempotencyKey)
    .mockReset()
    .mockImplementation(() => `key-${++keySeq}`)
})

afterEach(() => {
  vi.useRealTimers()
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

// -----------------------------------------------------------------------------

describe('ChatThreadScreen', () => {
  it('FE-342: the composer draws the mic when the voice flag is on, none when it is off', async () => {
    mount()
    await flush()
    expect(host?.querySelector('.chat-thread__composer [data-testid="voice-mic"]')).not.toBeNull()

    app?.unmount()
    host?.remove()
    voiceFlag.enabled = false
    mount()
    await flush()
    expect(composerTextarea()).not.toBeNull()
    expect(host?.querySelector('[data-testid="voice-mic"]')).toBeNull()
  })

  it('renders the NEWEST-first comms feed in top-down reading order, aligned by sender', async () => {
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([
        msg({
          id: 'm-2',
          sender: MY_ID,
          body: 'и вам привет',
          created_at: '2026-08-07T09:05:00+00:00',
        }),
        msg({ id: 'm-1', body: 'привет', created_at: '2026-08-07T09:00:00+00:00' }),
      ]),
    )
    mount()
    await flush()

    // Reversed: the OLDER message reads first.
    expect(bodies()).toEqual(['привет', 'и вам привет'])
    expect(host?.querySelectorAll('[data-testid="bubble-peer"]')).toHaveLength(1)
    expect(host?.querySelectorAll('[data-testid="bubble-mine"]')).toHaveLength(1)
  })

  it('marks the thread read on mount -- the badge dies when the messages were actually seen', async () => {
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await flush()

    expect(chatsApi.markChatRead).toHaveBeenCalledWith(THREAD_ID)
  })

  // B49: scrollToBottom() used to run inside reload()'s try-block WHILE
  // `loading` was still true -- the feed's v-else branch (and its `feedEl`
  // ref) does not exist yet on that render, so `if (feedEl.value)` silently
  // skipped the scroll. Only the LATER poll's own scrollToBottom (loading
  // already false by then) ever worked, so a thread opened fresh landed at
  // the top of the history instead of the newest message. happy-dom measures
  // nothing real, so scrollHeight/scrollTop are stubbed on the prototype
  // (WeakMap-backed, per-element) -- what's under test is WHETHER the
  // assignment ran at all, not a real pixel value.
  function stubGlobalScrollMetrics(scrollHeight: number) {
    const tops = new WeakMap<Element, number>()
    const origHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    const origTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get() {
        return tops.get(this as Element) ?? 0
      },
      set(v: number) {
        tops.set(this as Element, v)
      },
    })
    return {
      topOf: (el: Element) => tops.get(el) ?? 0,
      restore: () => {
        if (origHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origHeight)
        if (origTop) Object.defineProperty(HTMLElement.prototype, 'scrollTop', origTop)
      },
    }
  }

  it('B49: autoscrolls to the newest message on the INITIAL load, not only on a later poll', async () => {
    const metrics = stubGlobalScrollMetrics(500)
    try {
      vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
      mount()
      await flush()

      const feedEl = host?.querySelector<HTMLElement>('[data-testid="chat-feed"]')
      if (!feedEl) throw new Error('no feed element')
      expect(metrics.topOf(feedEl)).toBe(500)
    } finally {
      metrics.restore()
    }
  })

  it('the header carries the P-1 peer name; an empty thread invites honestly instead of faking history', async () => {
    mount()
    await flush()

    expect(host?.textContent).toContain('Анна Петрова')
    expect(host?.textContent).toContain('Сообщений пока нет')
  })

  it('send: posts the trimmed body to THIS thread, appends the RETURNED message, clears the draft', async () => {
    vi.mocked(chatsApi.sendChatMessage).mockResolvedValue(
      msg({ id: 'm-9', sender: MY_ID, body: 'вопрос про практику' }),
    )
    mount()
    await flush()

    await type('  вопрос про практику  ')
    sendBtn().click()
    await flush()

    // BE-163: the send carries the screen-minted Idempotency-Key.
    expect(chatsApi.sendChatMessage).toHaveBeenCalledWith(
      THREAD_ID,
      'вопрос про практику',
      expect.any(String),
    )
    expect(bodies()).toEqual(['вопрос про практику'])
    expect(composerTextarea().value).toBe('')
  })

  it('negative twin: a FAILED send toasts, restores the draft (nothing typed is lost) and leaves a "not sent" bubble with a retry', async () => {
    vi.mocked(chatsApi.sendChatMessage).mockRejectedValue(new Error('down'))
    mount()
    await flush()

    await type('не потеряй меня')
    sendBtn().click()
    await flush()

    expect(toastError).toHaveBeenCalled()
    expect(composerTextarea().value).toBe('не потеряй меня')
    // Nothing was delivered: the only bubble is the optimistic one, failed.
    const bubbles = host?.querySelectorAll('[data-testid="bubble-mine"]') ?? []
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0]?.getAttribute('data-state')).toBe('failed')
    expect(host?.querySelector('[data-testid="bubble-retry"]')).not.toBeNull()
  })

  it('optimistic: the bubble shows as "sending" before the answer and brightens IN PLACE (same node) when it lands', async () => {
    let resolveSend!: (m: ChatMessage) => void
    vi.mocked(chatsApi.sendChatMessage).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSend = resolve
      }),
    )
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await flush()

    await type('сейчас')
    sendBtn().click()
    await flush()

    expect(composerTextarea().value).toBe('')
    expect(composerTextarea().disabled).toBe(false)
    const pending = host?.querySelector('[data-state="sending"]')
    expect(pending).not.toBeNull()
    expect(bodies()).toEqual([msg().body, 'сейчас'])

    resolveSend(msg({ id: 'm-9', sender: MY_ID, body: 'сейчас' }))
    await flush()

    // The same element, now an ordinary delivered bubble -- no remount, no
    // reorder, no twin.
    const mine = host?.querySelectorAll('[data-testid="bubble-mine"]') ?? []
    expect(mine).toHaveLength(1)
    expect(mine[0]).toBe(pending)
    expect(mine[0]?.getAttribute('data-state')).toBeNull()
    expect(bodies()).toEqual([msg().body, 'сейчас'])
  })

  it('the failed bubble retries under the SAME key and, once delivered, clears the restored draft', async () => {
    vi.mocked(chatsApi.sendChatMessage)
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(msg({ id: 'm-9', sender: MY_ID, body: 'ещё раз' }))
    mount()
    await flush()

    await type('ещё раз')
    sendBtn().click()
    await flush()
    expect(composerTextarea().value).toBe('ещё раз')

    host?.querySelector<HTMLButtonElement>('[data-testid="bubble-retry"]')?.click()
    await flush()

    const calls = vi.mocked(chatsApi.sendChatMessage).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1]?.[2]).toBe(calls[0]?.[2])
    expect(host?.querySelector('[data-state]')).toBeNull()
    expect(bodies()).toEqual(['ещё раз'])
    expect(composerTextarea().value).toBe('')
  })

  it('a poll that already carries the just-delivered message does not render it twice', async () => {
    // The delivered send waits in the queue behind an earlier failed one, so
    // it is still a pending row when the poll brings the same message in.
    vi.useFakeTimers()
    const delivered = msg({ id: 'm-9', sender: MY_ID, body: 'второе' })
    vi.mocked(chatsApi.sendChatMessage)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(delivered)
    mount()
    await vi.advanceTimersByTimeAsync(0)
    await type('первое')
    sendBtn().click()
    await vi.advanceTimersByTimeAsync(0)
    await type('второе')
    sendBtn().click()
    await vi.advanceTimersByTimeAsync(0)

    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([delivered]))
    await vi.advanceTimersByTimeAsync(12_000)

    expect(bodies().filter((b) => b === 'второе')).toHaveLength(1)
    expect(host?.querySelectorAll('[data-state="failed"]')).toHaveLength(1)
  })

  // FE-530: the poll checks for a send only BEFORE it asks. An answer read by
  // the server before the send, landing after it, must not erase the message.
  /** The next read stays on the wire until the test answers it. */
  function holdNextRead(): (page: ReturnType<typeof feed>) => void {
    let answer!: (page: ReturnType<typeof feed>) => void
    vi.mocked(chatsApi.listChatMessages).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    return answer
  }

  async function sendOwn(text: string): Promise<void> {
    vi.mocked(chatsApi.sendChatMessage).mockResolvedValueOnce(
      msg({ id: 'm-9', sender: MY_ID, body: text }),
    )
    await type(text)
    sendBtn().click()
    await vi.advanceTimersByTimeAsync(0)
  }

  it('FE-530: a poll answer read before a send does not erase the delivered message', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)

    const answer = holdNextRead()
    await vi.advanceTimersByTimeAsync(12_000)
    await sendOwn('моё')
    expect(bodies()).toEqual(['привет', 'моё'])

    answer(feed([msg()]))
    await vi.advanceTimersByTimeAsync(0)

    expect(bodies()).toEqual(['привет', 'моё'])
  })

  it('FE-530: that late answer still delivers the peer message and the translation it carries', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: null, translation: 'translating' })]),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)

    const answer = holdNextRead()
    await vi.advanceTimersByTimeAsync(3_000)
    await sendOwn('моё')
    vi.mocked(chatsApi.markChatRead).mockClear()

    answer(
      feed([
        msg({ id: 'm-2', body: 'чужое' }),
        msg({ id: 'm-1', body: 'вот перевод', translation: null }),
      ]),
    )
    await vi.advanceTimersByTimeAsync(0)

    expect(bodies()).toEqual(['вот перевод', 'чужое', 'моё'])
    expect(chatsApi.markChatRead).toHaveBeenCalledWith(THREAD_ID)
  })

  it('FE-530: a late answer that already holds the sent message does not draw it twice', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)

    const answer = holdNextRead()
    await vi.advanceTimersByTimeAsync(12_000)
    await sendOwn('моё')

    answer(feed([msg({ id: 'm-9', sender: MY_ID, body: 'моё' }), msg()]))
    await vi.advanceTimersByTimeAsync(0)

    expect(bodies()).toEqual(['привет', 'моё'])
  })

  // PROMPT №740 (track 2, B48) used to make the send control ABSENT while
  // empty (v-if, not :disabled). [owner pass] That is superseded: the disc is
  // ALWAYS rendered, Telegram-style -- an empty/whitespace tap is a guarded
  // no-op inside onSend, never a send.
  it('send button renders on an empty/whitespace draft too; an empty tap sends nothing', async () => {
    mount()
    await flush()

    expect(host?.querySelector('[data-testid="chat-send"]')).not.toBeNull()
    await type('   ')
    expect(host?.querySelector('[data-testid="chat-send"]')).not.toBeNull()

    sendBtn().click()
    await flush()
    expect(chatsApi.sendChatMessage).not.toHaveBeenCalled()

    await type('а')
    expect(sendBtn()).not.toBeNull()
  })

  it('polls the visible thread every 12s; a new tail re-renders AND re-marks read', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)

    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)
    vi.mocked(chatsApi.markChatRead).mockClear()

    // The peer answers between ticks.
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([
        msg({ id: 'm-2', body: 'новое сообщение', created_at: '2026-08-07T09:10:00+00:00' }),
        msg(),
      ]),
    )
    await vi.advanceTimersByTimeAsync(12_000)

    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(2)
    expect(bodies()).toEqual(['привет', 'новое сообщение'])
    expect(chatsApi.markChatRead).toHaveBeenCalledWith(THREAD_ID)
  })

  // CH-1 (review): the regression the ORIGINAL poll test could not catch,
  // because it asserted the same false invariant the code used (growth of
  // the array length). Past one page an eternal DM is length-pinned:
  // 100 === 100 forever, and a length compare silently blinds the poll to
  // exactly the peer's replies. Detection must key off the newest id.
  it("CH-1: a FULL page whose newest message changed (length pinned at 100) still renders the peer's reply and re-marks read", async () => {
    vi.useFakeTimers()
    const fullPage = (offset: number) =>
      Array.from({ length: 100 }, (_, i) =>
        msg({
          id: `m-${offset + (99 - i)}`, // newest-first, as comms feeds it
          body: `сообщение ${offset + (99 - i)}`,
          created_at: `2026-08-07T09:00:${String(offset + (99 - i)).padStart(2, '0')}+00:00`,
        }),
      )
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed(fullPage(0)))
    mount()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(chatsApi.markChatRead).mockClear()

    // The peer answers: the window slides by one -- SAME length, new tail.
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed(fullPage(1)))
    await vi.advanceTimersByTimeAsync(12_000)

    expect(bodies()[bodies().length - 1]).toBe('сообщение 100')
    expect(chatsApi.markChatRead).toHaveBeenCalledWith(THREAD_ID)
  })

  // CH-3 (review): incoming messages must not yank a reader who scrolled up
  // into history; only a reader already at the bottom follows the thread
  // down. happy-dom measures nothing, so the feed's scroll metrics are
  // stubbed -- the REAL wiring (poll -> readerNearBottom -> scrollTop) is
  // still what runs.
  function stubFeedScroll(metrics: {
    scrollTop: number
    scrollHeight: number
    clientHeight: number
  }) {
    const el = host?.querySelector<HTMLElement>('[data-testid="chat-feed"]')
    if (!el) throw new Error('no feed element')
    let top = metrics.scrollTop
    Object.defineProperty(el, 'scrollHeight', {
      configurable: true,
      get: () => metrics.scrollHeight,
    })
    Object.defineProperty(el, 'clientHeight', {
      configurable: true,
      get: () => metrics.clientHeight,
    })
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v
      },
    })
    return {
      get top() {
        return top
      },
    }
  }

  it('CH-3: a reader deep in history is NOT scrolled down by an incoming message', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)

    // 2000px of history, viewport 800, reader parked at the top.
    const scroll = stubFeedScroll({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 })

    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-2', body: 'входящее' }), msg()]),
    )
    await vi.advanceTimersByTimeAsync(12_000)

    expect(bodies()).toContain('входящее') // the message itself still lands
    expect(scroll.top).toBe(0) // ...but the reader stays where they were
    expect(chatsApi.markChatRead).toHaveBeenCalled() // and it still counts as seen-able
  })

  it('CH-3 twin: a reader AT the bottom follows the conversation down', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)

    // Within the 120px near-bottom band.
    const scroll = stubFeedScroll({ scrollTop: 1150, scrollHeight: 2000, clientHeight: 800 })

    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-2', body: 'входящее' }), msg()]),
    )
    await vi.advanceTimersByTimeAsync(12_000)

    expect(scroll.top).toBe(2000) // scrollToBottom drove it to scrollHeight
  })

  // CH-2 (review, cheap half): the composer mirrors the server's 4000-char
  // limit (chats/router.py MessageCreate max_length) so an over-long draft
  // is stopped at the keyboard, not by a 400 round-trip.
  it('CH-2: the composer textarea carries maxlength=4000 (server limit mirrored)', async () => {
    mount()
    await flush()

    expect(composerTextarea().getAttribute('maxlength')).toBe('4000')
  })

  // FE-103 / BE-166: a support feed may hold an admin reply whose body the
  // reader must never see in the original language -- body: null and the
  // translation state IS the wording. The chat feeds' shape (always-string
  // bodies) is untouched.
  it('renders the BE-166 translation states for a body-less admin reply', async () => {
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([
        msg({ id: 'm-2', body: null, translation: 'translating' }),
        msg({ id: 'm-1', body: null, translation: 'unavailable' }),
      ]),
    )
    mount()
    await flush()

    expect(bodies()).toEqual(['Перевод недоступен', 'Переводится…'])
    expect(host?.querySelectorAll('.chat-thread__body--state')).toHaveLength(2)
  })

  // BE-166 (owner ruling 24.10, variant 1): while a message is still in the
  // translating state (i18n:chat.translating), the visible thread is re-read
  // every few seconds -- 3s, not the 12s cadence; once the state resolves
  // the plain cadence returns.
  it('polls on the 3s leash while translating, and relaxes to 12s once resolved', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: null, translation: 'translating' })]),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3_000)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(2)

    // Still translating at the second tick -> the leash stays 3s.
    await vi.advanceTimersByTimeAsync(3_000)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(3)

    // The translation landed -> this tick relaxes the cadence back to 12s.
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: 'вот перевод', translation: null })]),
    )
    await vi.advanceTimersByTimeAsync(3_000)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(4)

    vi.mocked(chatsApi.listChatMessages).mockClear()
    await vi.advanceTimersByTimeAsync(11_999)
    expect(chatsApi.listChatMessages).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)
  })

  // BE-166: the state flips on the SAME id -- newestId and the length do
  // not move, so the poll's drift check must see the translation shape
  // change or the bubble would hang on the translating placeholder
  // (i18n:chat.translating) forever.
  it('a translation state flip on the same message id re-renders the bubble (no false read-mark)', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: null, translation: 'translating' })]),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(bodies()).toEqual(['Переводится…'])
    vi.mocked(chatsApi.markChatRead).mockClear()

    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: 'вот перевод', translation: null })]),
    )
    await vi.advanceTimersByTimeAsync(3_000)

    expect(bodies()).toEqual(['вот перевод'])
    expect(chatsApi.markChatRead).not.toHaveBeenCalled()
  })

  it('a failed initial load shows the retry state, and «Повторить» refetches', async () => {
    vi.mocked(chatsApi.listChatMessages)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(feed([msg()]))
    mount()
    await flush()

    expect(host?.textContent).toContain('Не удалось загрузить переписку')

    const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Повторить'),
    )
    retry?.click()
    await flush()

    expect(bodies()).toEqual(['привет'])
  })

  // -- FE-108: the thread is gone (deleted with its spam ticket) -------------

  it('FE-108: a 404 from the messages read is not a load failure -- the «gone» screen, no retry, a way back', async () => {
    vi.mocked(chatsApi.listChatMessages).mockRejectedValue(
      new ApiResponseError(404, 'Chat not found'),
    )
    mount()
    await flush()

    expect(host?.textContent).toContain('Этой переписки больше нет')
    expect(host?.textContent).not.toContain('Не удалось загрузить переписку')
    const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Повторить'),
    )
    expect(retry).toBeUndefined()
    const back = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Назад'),
    )
    expect(back).toBeDefined()
  })

  it('FE-108: gone is terminal -- the poll stops asking for a thread that is not there', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockRejectedValue(
      new ApiResponseError(404, 'Chat not found'),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)
    expect(host?.textContent).toContain('Этой переписки больше нет')
  })

  // The gap the first cut left: a thread deleted WHILE OPEN -- the poll's
  // silent catch used to swallow the 404, leaving a stale feed with a live
  // composer polling a dead id every 12s. The poll now flips the same
  // `gone` flag the load path flips.
  it('FE-108: a deletion discovered by the POLL mid-session flips the gone screen; feed and composer give way, ticks stop', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValueOnce(feed([msg()]))
    mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(bodies()).toEqual(['привет'])
    expect(host?.querySelector('[data-testid="chat-send"]')).not.toBeNull()

    // The retention empties the spam bin under the open screen.
    vi.mocked(chatsApi.listChatMessages).mockRejectedValue(
      new ApiResponseError(404, 'Chat not found'),
    )
    await vi.advanceTimersByTimeAsync(12_000)

    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(2)
    expect(host?.textContent).toContain('Этой переписки больше нет')
    expect(host?.querySelector('[data-testid="chat-feed"]')).toBeNull()
    expect(host?.querySelector('[data-testid="chat-send"]')).toBeNull()
    const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Повторить'),
    )
    expect(retry).toBeUndefined()

    // Terminal: no further ticks against the dead id.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(2)
  })

  // -- FE-103 / BE-163: the support conversation -----------------------------

  /** Mount with `support: true` (the wrappers pass the row's `channel`). */
  function mountSupport(): HTMLElement {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(ChatThreadScreen, {
      threadId: THREAD_ID,
      peer: null,
      peerFallback: 'Поддержка VELO',
      support: true,
    }).use(createTestI18n())
    app.use(pinia)
    app.mount(host)
    return host
  }

  it('a support thread: support mark in the header, «Поддержка» caption on peer bubbles only', async () => {
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg(), msg({ id: 'm-2', sender: MY_ID, body: 'мой вопрос' })]),
    )
    mountSupport()
    await flush()

    // The default skin setting is 'logo': the logo set, as before FE-261.
    const mark = Array.from(host?.querySelectorAll('.v-header__brand-mark img') ?? []).map((img) =>
      img.getAttribute('src'),
    )
    expect(mark).toEqual(LOGO_SET)
    expect(host?.textContent).toContain('Поддержка VELO')
    // The caption is the SERVICE -- never an admin's name, never on own words.
    const senders = Array.from(host?.querySelectorAll('[data-testid="bubble-sender"]') ?? []).map(
      (el) => el.textContent?.trim(),
    )
    expect(senders).toEqual(['Поддержка'])
  })

  // FE-261 (Goodo): a skin whose brand record says `supportMark: "icon"` shows
  // the brand's app icon here instead of the logo set.
  it("a skin with supportMark 'icon' draws the brand icon in the support header", async () => {
    skin.supportMark = 'icon'
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mountSupport()
    await flush()

    const mark = Array.from(host?.querySelectorAll('.v-header__brand-mark img') ?? []).map((img) =>
      img.getAttribute('src'),
    )
    expect(mark).toEqual(BRAND_ICON)
  })

  it('a person-to-person thread renders no captions and no brand mark (default)', async () => {
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(feed([msg()]))
    mount()
    await flush()

    expect(host?.querySelector('.v-header__brand-mark')).toBeNull()
    expect(host?.querySelector('[data-testid="bubble-sender"]')).toBeNull()
  })

  it("BE-163: a retry of the SAME draft reuses the failed attempt's Idempotency-Key; success clears it", async () => {
    vi.mocked(chatsApi.sendChatMessage)
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValueOnce(msg({ id: 'm-9', sender: MY_ID }))
      .mockResolvedValueOnce(msg({ id: 'm-10', sender: MY_ID }))
    mount()
    await flush()

    await type('первый раз')
    sendBtn().click()
    await flush()
    const sendCalls = vi.mocked(chatsApi.sendChatMessage).mock.calls
    const failedKey = sendCalls[0]?.[2]
    expect(failedKey).toEqual(expect.any(String))

    // Same draft again -> the SAME key goes out (the backend dedups on it).
    sendBtn().click()
    await flush()
    expect(sendCalls[1]?.[2]).toBe(failedKey)

    // A NEW draft -> a fresh key (a different logical message).
    await type('второй текст')
    sendBtn().click()
    await flush()
    expect(sendCalls[2]?.[2]).toEqual(expect.any(String))
    expect(sendCalls[2]?.[2]).not.toBe(failedKey)
  })

  it('BE-166: the 3s leash gives up after 2 minutes of translating and falls back to the 12s cadence', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: null, translation: 'translating' })]),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)
    const callsAt = (n: number) => {
      expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(n)
    }
    callsAt(1)

    // Fast ticks while young (3s apart)...
    await vi.advanceTimersByTimeAsync(3_000)
    callsAt(2)
    await vi.advanceTimersByTimeAsync(117_000) // t=120s: the lease is spent
    expect(vi.mocked(chatsApi.listChatMessages).mock.calls.length).toBeGreaterThan(20)

    vi.mocked(chatsApi.listChatMessages).mockClear()
    // ...then the plain 12s cadence takes over.
    await vi.advanceTimersByTimeAsync(11_999)
    expect(chatsApi.listChatMessages).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)
  })

  it('BE-166: a hidden screen parks the re-read loop; visibility re-kicks it', async () => {
    vi.useFakeTimers()
    vi.mocked(chatsApi.listChatMessages).mockResolvedValue(
      feed([msg({ id: 'm-1', body: null, translation: 'translating' })]),
    )
    mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)

    const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(30_000)
      // Parked: not a single further fetch while hidden.
      expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(1)

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(chatsApi.listChatMessages).toHaveBeenCalledTimes(2)
    } finally {
      if (hidden) Object.defineProperty(Document.prototype, 'hidden', hidden)
      else delete (document as { hidden?: boolean }).hidden
    }
  })
})
