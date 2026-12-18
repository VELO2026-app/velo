// =============================================================================
// VELO Frontend -- MasterMessagesView Screen Tests (Phase 6 / T2, H-T2-UI)
// =============================================================================
//
// The master's chats list: the comms operator-scoped list passed through
// GET /api/v1/chats (full _thread_out shape with `client`), each thread
// enriched with the P-1 `peer` block by the proxy. The chat is a pre-sale
// channel, so a peer may be nobody's student -- the enrichment is the ONLY
// name source, and a null peer must degrade to the student fallback
// (i18n:masterScreens.masterMessages.peerFallback), never break.
//
// Sibling of UserMessagesView.test.ts (same seam, same states); what is
// DIFFERENT here and therefore tested here: the comms thread shape renders
// as-is, and the fallback wording is the master's
// (i18n:masterScreens.masterMessages.peerFallback, not the user-side
// i18n:user.screens.userMessages.peerFallback).
//
// UNREAD SINCE T-51: comms attaches it to the row itself (with_unread), so
// there are no per-thread calls left to mock.
//
// THE POOL-ROW CASE WAS RETRACTED IN T-53, and it is worth saying why rather
// than just deleting it. This file used to assert that a master's list can
// hold a row with no `unread` key -- the unclaimed support thread every
// operator sees. True of the code then. T-53 removed those rows from the
// master's list entirely (a privacy leak, not a badge question), so that row
// can no longer arrive here and a test for it would document an unreachable
// state. The screen still reads `t.unread ?? 0`, because the field is
// optional in the shared type and IS absent on the student list.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import MasterMessagesView from '@/views/master/MasterMessagesView.vue'
import * as chatsApi from '@/api/chats'
import type { ChatThread } from '@/api/chats'
import { SKIN_BRAND } from 'virtual:skin-brand'

vi.mock('@/api/chats')

const back = vi.fn()
const push = vi.fn()
const replace = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ back, push, replace }),
}))

// -----------------------------------------------------------------------------
// Fixtures: the comms _thread_out shape as the proxy forwards it (P-1 added)
// -----------------------------------------------------------------------------

function commsThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'thread-1',
    channel: 'chat',
    client: 'student-1',
    operator_value: 'master-me',
    kind: 'dm',
    status: 'open',
    last_message_at: '2026-08-07T09:00:00+00:00',
    last_message: null,
    created_at: '2026-08-01T10:30:00+00:00',
    peer: { user_id: 'student-1', name: 'Вера Соколова', avatar_url: null },
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterMessagesView).use(createTestI18n())
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

function rows(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.chat-row') ?? [])
}

function row(i: number): HTMLElement {
  const el = rows()[i]
  if (!el) throw new Error(`no chat row #${i}`)
  return el
}

beforeEach(() => {
  push.mockReset()
  back.mockReset()
  replace.mockReset()
  vi.mocked(chatsApi.listChats).mockReset()
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

// -----------------------------------------------------------------------------

describe('MasterMessagesView', () => {
  it('renders the comms-shaped list with P-1 peer names, in comms order (activity-ordered upstream)', async () => {
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [
        commsThread(),
        commsThread({
          id: 'thread-2',
          client: 'student-2',
          peer: { user_id: 'student-2', name: 'Глеб Орлов', avatar_url: null },
        }),
      ],
      next_cursor: null,
    })
    mount()
    await flush()

    const names = rows().map((r) => r.querySelector('.chat-row__name')?.textContent?.trim())
    expect(names).toEqual(['Вера Соколова', 'Глеб Орлов'])
  })

  it('P-1 degrade, UI half: peer=null (a client velo could not resolve) renders «Ученик», the row lives', async () => {
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [commsThread({ peer: null })],
      next_cursor: null,
    })
    mount()
    await flush()

    expect(rows()).toHaveLength(1)
    expect(row(0).querySelector('.chat-row__name')?.textContent?.trim()).toBe('Ученик')
  })

  // FE-103 / BE-163: the master's OWN support conversation rides the same
  // list -- the support mark (the brand icon, see UserMessagesView.test.ts)
  // instead of the avatar, the support title (i18n:chat.supportTitle) instead
  // of the student fallback (i18n:masterScreens.masterMessages.peerFallback)
  // a null peer would degrade to.
  it("the master's own support row renders the support mark and «Поддержка <brand>», not «Ученик»", async () => {
    const supportThread = commsThread({
      id: 'support-1',
      channel: 'support',
      peer: null,
      last_message: {
        id: 'm-1',
        sender: 'admin-1',
        created_at: '2026-08-07T09:00:00+00:00',
        body: 'Ваш вопрос рассматривается',
        translation: null,
      },
    })
    delete supportThread.client
    delete supportThread.kind
    delete supportThread.status
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [supportThread],
      next_cursor: null,
    })
    mount()
    await flush()

    expect(row(0).querySelector('.chat-row__name')?.textContent?.trim()).toBe(
      `Поддержка ${SKIN_BRAND}`,
    )
    expect(row(0).querySelector('.chat-row__brand-mark')).not.toBeNull()
    expect(row(0).querySelector('.v-avatar')).toBeNull()
    expect(row(0).querySelector('.chat-row__preview')?.textContent?.trim()).toBe(
      'Ваш вопрос рассматривается',
    )
  })

  it('unread badge renders from the row itself, with no extra request', async () => {
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [commsThread({ unread: 2 })],
      next_cursor: null,
    })
    mount()
    await flush()

    expect(row(0).querySelector('[data-testid="chat-unread"]')?.textContent?.trim()).toBe('2')
    expect(chatsApi.listChats).toHaveBeenCalledTimes(1)
  })

  it('an explicit zero renders no badge, and the neighbouring badge is untouched', async () => {
    // What replaced the retracted pool-row case (see the header). Zero is
    // now the only badge-less state this screen can reach, and it must stay
    // distinguishable from a count of its own.
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [
        commsThread({ unread: 0 }),
        commsThread({ id: 'thread-2', client: 'student-2', unread: 4 }),
      ],
      next_cursor: null,
    })
    mount()
    await flush()

    expect(row(0).querySelector('[data-testid="chat-unread"]')).toBeNull()
    expect(row(1).querySelector('[data-testid="chat-unread"]')?.textContent?.trim()).toBe('4')
  })

  it("clicking a row navigates to 'master-chat' with that thread's id", async () => {
    vi.mocked(chatsApi.listChats).mockResolvedValue({
      threads: [commsThread()],
      next_cursor: null,
    })
    mount()
    await flush()

    row(0).click()
    await flush()

    expect(push).toHaveBeenCalledWith({ name: 'master-chat', params: { id: 'thread-1' } })
  })

  it('a failed list is an error with Retry, not the empty state; Retry shows the rows (FE-259)', async () => {
    vi.mocked(chatsApi.listChats)
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce({ threads: [commsThread()], next_cursor: null })
    mount()
    await flush()

    expect(host?.textContent).toContain('Не удалось загрузить сообщения')
    expect(host?.textContent).toContain('Попробуйте ещё раз')
    expect(host?.textContent).not.toContain('Здесь появятся переписки с учениками')
    expect(rows()).toHaveLength(0)

    Array.from(host?.querySelectorAll('button') ?? [])
      .find((b) => b.textContent?.includes('Повторить'))
      ?.click()
    await flush()

    expect(host?.textContent).not.toContain('Не удалось загрузить сообщения')
    expect(row(0).querySelector('.chat-row__name')?.textContent?.trim()).toBe('Вера Соколова')
  })

  it('empty list shows the honest empty-state', async () => {
    vi.mocked(chatsApi.listChats).mockResolvedValue({ threads: [], next_cursor: null })
    mount()
    await flush()

    expect(rows()).toHaveLength(0)
    expect(host?.textContent).toContain('Здесь появятся переписки с учениками')
  })
})

// FE-479 / FE-467: Messages can be the first screen (support form opened by a
// link, then replaced by this list), so "back" leads home when nothing is behind.
it.each([
  ['nothing behind it, leads home', null, 'home'],
  ['a screen behind it, goes back', { back: '/x' }, 'back'],
] as const)('back: %s', async (_what, state, goes) => {
  window.history.replaceState(state, '')
  vi.mocked(chatsApi.listChats).mockResolvedValue({ threads: [], next_cursor: null })
  mount()
  await flush()

  document.querySelector<HTMLButtonElement>('.v-back')?.click()
  await flush()

  expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
  expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
  window.history.replaceState(null, '')
})
