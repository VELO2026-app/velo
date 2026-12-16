// =============================================================================
// VELO Frontend -- UserChatView Screen Tests (FE-104, item 3)
// =============================================================================
//
// The view resolves WHICH row a route id opens (one GET /api/v1/chats), then
// hands over to ChatThreadScreen. BE-162 made a person's support threads --
// a ticket each, plus the pre-ticket history -- ONE row: `id` is the newest
// thread, `thread_ids` all of them. A push (`open_thread__<id>`) and the
// "translation unavailable" notice name the thread the message is IN, which
// need not be the newest -- so the row is found by `id` OR by `thread_ids`
// (api/chats.ts::chatRowFor, used here REAL; only listChats is mocked).
//
// ChatThreadScreen is stubbed: what this file asserts is the hand-over --
// which id, and whether the screen is told it is support.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import UserChatView from '@/views/user/UserChatView.vue'
import type { ChatThread } from '@/api/chats'
import { SKIN_BRAND } from 'virtual:skin-brand'

const back = vi.fn()
const replace = vi.fn()
const current = { value: { meta: {} as { alone?: boolean } } }
const routeParams: { id: string } = { id: '' }
vi.mock('vue-router', () => ({
  useRouter: () => ({ back, replace, currentRoute: current }),
  useRoute: () => ({ params: routeParams, query: {} }),
}))

const listChats = vi.fn()
vi.mock('@/api/chats', async (importOriginal) => ({
  chatRowFor: (await importOriginal<typeof import('@/api/chats')>()).chatRowFor,
  listChats: (...args: unknown[]) => listChats(...args),
}))

vi.mock('@/components/shared/ChatThreadScreen.vue', () => ({
  default: defineComponent({
    props: {
      threadId: { type: String, required: true },
      support: { type: Boolean, default: false },
      peerFallback: { type: String, default: '' },
      peer: { type: Object, default: null },
    },
    emits: ['back'],
    setup(props, { emit }) {
      return () =>
        h('div', {
          class: 'thread-stub',
          onClick: () => emit('back'),
          'data-thread-id': props.threadId,
          'data-support': String(props.support),
          'data-fallback': props.peerFallback,
          'data-peer-name': (props.peer as { name?: string } | null)?.name ?? '',
        })
    },
  }),
}))

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

function supportRow(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'ticket_new',
    channel: 'support',
    created_at: '2026-10-25T09:00:00Z',
    last_message: null,
    peer: null,
    thread_ids: ['ticket_new', 'ticket_old', 'history_1'],
    ...overrides,
  }
}

function chatRow(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'dm_1',
    channel: 'chat',
    created_at: '2026-10-25T09:00:00Z',
    last_message: null,
    peer: { user_id: 'p_1', name: 'Анна', avatar_url: null },
    ...overrides,
  }
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null

function mount(id: string): HTMLElement {
  routeParams.id = id
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(UserChatView).use(createTestI18n())
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

function stub(): HTMLElement | null {
  return host?.querySelector<HTMLElement>('.thread-stub') ?? null
}

function notFound(): boolean {
  // FE-108: the state is worded as the gone-thread title
  // (i18n:user.screens.userChat.gone) -- a deleted support thread (spam past
  // the retention) and a foreign id are one screen.
  return (host?.textContent ?? '').includes('Этой переписки больше нет')
}

beforeEach(() => {
  back.mockReset()
  listChats.mockReset().mockResolvedValue({
    threads: [chatRow(), supportRow()],
    next_cursor: null,
  })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('UserChatView -- which row a route id opens', () => {
  it('the id of the support row itself opens the support conversation', async () => {
    mount('ticket_new')
    await flush()

    expect(notFound()).toBe(false)
    expect(stub()?.dataset.threadId).toBe('ticket_new')
    expect(stub()?.dataset.support).toBe('true')
    expect(stub()?.dataset.fallback).toBe(`Поддержка ${SKIN_BRAND}`)
  })

  it('the id of an OLDER ticket (a push about it) opens the same support conversation, not «not found»', async () => {
    mount('ticket_old')
    await flush()

    expect(notFound()).toBe(false)
    expect(stub()?.dataset.threadId).toBe('ticket_old')
    expect(stub()?.dataset.support).toBe('true')
  })

  it('the id of the pre-ticket history opens it too', async () => {
    mount('history_1')
    await flush()

    expect(stub()?.dataset.support).toBe('true')
  })

  it('an id that is the row id AND in thread_ids is one row -- the support one', async () => {
    listChats.mockResolvedValue({
      threads: [supportRow({ id: 'ticket_new', thread_ids: ['ticket_new'] })],
      next_cursor: null,
    })
    mount('ticket_new')
    await flush()

    expect(stub()?.dataset.support).toBe('true')
  })

  it('a DM row still opens by its id, as a chat -- rows without thread_ids are no obstacle', async () => {
    mount('dm_1')
    await flush()

    expect(notFound()).toBe(false)
    expect(stub()?.dataset.threadId).toBe('dm_1')
    expect(stub()?.dataset.support).toBe('false')
    // The resolved peer is what titles the thread (the counterpart of the failed-lookup test).
    expect(stub()?.dataset.peerName).toBe('Анна')
  })

  it('a failed row lookup does not hide the thread: it opens as a plain chat titled by the role fallback (the row carries the name and the support mode, so both are lost) (FE-259)', async () => {
    listChats.mockRejectedValue(new Error('Failed to fetch'))
    mount('dm_1')
    await flush()

    expect(notFound()).toBe(false)
    expect(stub()?.dataset.threadId).toBe('dm_1')
    expect(stub()?.dataset.peerName).toBe('')
    expect(stub()?.dataset.fallback).toBe('Мастер')
  })

  it('an id in no row id and no thread_ids -> «not found»', async () => {
    mount('someone_elses')
    await flush()

    expect(stub()).toBeNull()
    expect(notFound()).toBe(true)
  })

  it('an EMPTY thread_ids on the support row matches nothing but its own id', async () => {
    listChats.mockResolvedValue({
      threads: [supportRow({ id: 'ticket_new', thread_ids: [] })],
      next_cursor: null,
    })
    mount('ticket_old')
    await flush()

    expect(notFound()).toBe(true)
  })
})

// FE-425: a link may open this screen alone at a computer (no tab bar); a new
// tab from a letter has nothing behind it.
// Both "back" controls: the thread's own and the gone-thread state's.
it.each([
  ['a thread alone with nothing behind it, leads home', 'dm_1', '.thread-stub', true, null, 'home'],
  ['a gone thread alone with nothing behind it, leads home', 'gone', '.v-back', true, null, 'home'],
  [
    'alone with a screen behind it, goes there',
    'dm_1',
    '.thread-stub',
    true,
    { back: '/x' },
    'back',
  ],
  [
    'a thread not alone, nothing behind it, leads home (FE-467)',
    'dm_1',
    '.thread-stub',
    false,
    null,
    'home',
  ],
  [
    'a gone thread not alone, nothing behind it, leads home (FE-467)',
    'gone',
    '.v-back',
    false,
    null,
    'home',
  ],
  [
    'not alone with a screen behind it, goes there',
    'dm_1',
    '.thread-stub',
    false,
    { back: '/x' },
    'back',
  ],
] as const)('back: %s', async (_what, id, control, alone, state, goes) => {
  window.history.replaceState(state, '')
  current.value.meta = { alone }
  mount(id)
  await flush()
  back.mockClear()
  replace.mockClear()

  document.querySelector<HTMLElement>(control)?.click()

  expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'user-dashboard' }]] : [])
  expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
  current.value.meta = {}
  window.history.replaceState(null, '')
})
