// =============================================================================
// VELO Frontend -- the person's sessions on Colada (FE-286)
// =============================================================================
//
// The list and its two mutations (queries/sessions.ts) against a real Colada
// cache and a mocked `@/api/sessions`: the cache is read back, so "the closed
// rows left", "the list was asked again" and "nothing was written after the
// session ended" are observed on the entry itself.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache, type QueryCache } from '@pinia/colada'
import { coladaOptions, useQueryScopeStore } from '@/composables/queries/setup'
import { keys } from '@/composables/queries/keys'
import {
  useCloseOtherSessions,
  useCloseSession,
  useSessions,
  type SessionsList,
} from '@/composables/queries/sessions'
import { ApiResponseError } from '@/api/client'
import * as sessionsApi from '@/api/sessions'
import type { SessionItem } from '@/api/types'

vi.mock('@/api/sessions')

function session(id: string, current = false): SessionItem {
  return {
    id,
    method: 'password',
    client: null,
    created_at: '2026-11-29T10:00:00Z',
    last_seen_at: '2026-11-30T10:00:00Z',
    current,
  }
}

const HERE = session('here', true)
const PHONE = session('phone')
const LAPTOP = session('laptop')

let app: App | null = null
let pinia: Pinia
let queryCache: QueryCache
let list: SessionsList
let closeOne: (id: string) => Promise<unknown>
let closeOthers: () => Promise<unknown>

/** A screen holding the list on screen and both mutations. */
const Screen = defineComponent({
  setup() {
    queryCache = useQueryCache()
    list = useSessions()
    closeOne = useCloseSession().mutateAsync
    closeOthers = useCloseOtherSessions().mutateAsync
    return () => h('div')
  },
})

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await nextTick()
}

function mountScreen(): void {
  pinia = createPinia()
  app = createApp(Screen).use(pinia).use(PiniaColada, coladaOptions)
  app.mount(document.createElement('div'))
}

const held = (): SessionItem[] | undefined =>
  queryCache.getQueryData<SessionItem[]>(keys.sessions.list())

beforeEach(() => {
  vi.mocked(sessionsApi.listSessions).mockReset().mockResolvedValue([HERE, PHONE, LAPTOP])
  vi.mocked(sessionsApi.closeSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(sessionsApi.closeOtherSessions).mockReset().mockResolvedValue({ closed: 2 })
})

afterEach(() => {
  app?.unmount()
  app = null
})

describe('useSessions', () => {
  it('has nothing to show until the first answer, then the rows in the server order', async () => {
    mountScreen()
    expect(list.loading.value).toBe(true)
    expect(list.loaded.value).toBe(false)
    expect(list.sessions.value).toEqual([])

    await flush()

    expect(list.loading.value).toBe(false)
    expect(list.loaded.value).toBe(true)
    expect(list.sessions.value.map((s) => s.id)).toEqual(['here', 'phone', 'laptop'])
  })

  it('a first load that fails is `failed`, and `retry` asks again', async () => {
    vi.mocked(sessionsApi.listSessions).mockRejectedValueOnce(new Error('down'))
    mountScreen()
    await flush()

    expect(list.failed.value).toBe(true)
    expect(list.loaded.value).toBe(false)
    // Nothing is held, so there is no list that may be out of date: the first-load error is `failed`.
    expect(list.refreshFailed.value).toBe(false)

    await list.retry()
    await flush()

    expect(list.failed.value).toBe(false)
    expect(list.sessions.value).toHaveLength(3)
  })

  it('a refresh that fails over a held list keeps the rows and says it failed once it settled, not while a retry runs', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.listSessions).mockRejectedValueOnce(new Error('down'))

    await list.retry()
    await flush()

    expect(list.sessions.value).toHaveLength(3)
    expect(list.failed.value).toBe(false)
    expect(list.refreshFailed.value).toBe(true)

    // The entry still holds the old error while the retry runs: not reported over a running request.
    let answer!: (rows: SessionItem[]) => void
    vi.mocked(sessionsApi.listSessions).mockReturnValue(
      new Promise<SessionItem[]>((resolve) => {
        answer = resolve
      }),
    )
    const retrying = list.retry()
    await flush()
    expect(list.refreshFailed.value).toBe(false)

    // The next successful read clears it.
    answer([HERE, PHONE, LAPTOP])
    await retrying
    await flush()
    expect(list.refreshFailed.value).toBe(false)
  })

  it('a return to the app asks again and keeps the rows on screen meanwhile', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.listSessions).mockReturnValue(new Promise(() => {}))

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(2)
    expect(list.loading.value).toBe(false)
    expect(list.sessions.value).toHaveLength(3)
  })
})

describe('useCloseSession', () => {
  it('closes the session by its id and the list loses the row, before the refetch answers', async () => {
    mountScreen()
    await flush()
    // The server's next read is slow: the row must already be gone.
    vi.mocked(sessionsApi.listSessions).mockReturnValue(new Promise(() => {}))

    void closeOne('phone')
    await flush()

    expect(sessionsApi.closeSession).toHaveBeenCalledWith('phone')
    expect(held()?.map((s) => s.id)).toEqual(['here', 'laptop'])
  })

  it('resolves after the list is read again', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, LAPTOP])

    await closeOne('phone')

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(2)
    expect(held()?.map((s) => s.id)).toEqual(['here', 'laptop'])
  })

  it('a refusal rejects and leaves the list as it was', async () => {
    mountScreen()
    await flush()
    const error = new ApiResponseError(500, 'down', 'internal')
    vi.mocked(sessionsApi.closeSession).mockRejectedValue(error)

    await expect(closeOne('phone')).rejects.toBe(error)
    await flush()

    expect(held()).toHaveLength(3)
    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('a session that is already gone (404 session_not_found) reloads the list, then rejects', async () => {
    mountScreen()
    await flush()
    const error = new ApiResponseError(404, 'gone', 'session_not_found')
    vi.mocked(sessionsApi.closeSession).mockRejectedValue(error)
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE, LAPTOP])

    await expect(closeOne('phone')).rejects.toBe(error)

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(2)
    expect(held()?.map((s) => s.id)).toEqual(['here', 'laptop'])
  })

  it('a 404 without the session_not_found code (no such endpoint) is not "already gone": no reload', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.closeSession).mockRejectedValue(
      new ApiResponseError(404, 'off', 'not_found'),
    )

    await expect(closeOne('phone')).rejects.toBeInstanceOf(ApiResponseError)
    await flush()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('writes and refetches nothing when the person logged out while the DELETE was in flight', async () => {
    mountScreen()
    await flush()
    let answer!: () => void
    vi.mocked(sessionsApi.closeSession).mockReturnValue(
      new Promise<undefined>((resolve) => {
        answer = () => resolve(undefined)
      }),
    )
    const done = closeOne('phone')
    await flush()

    // Logout / 401: resetAccountScope calls every member's $reset.
    useQueryScopeStore(pinia).$reset()
    answer()
    await done
    await flush()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('a session-gone refusal that lands after the session ended reloads nothing', async () => {
    mountScreen()
    await flush()
    let refuse!: () => void
    vi.mocked(sessionsApi.closeSession).mockReturnValue(
      new Promise<undefined>((_resolve, reject) => {
        refuse = () => reject(new ApiResponseError(404, 'gone', 'session_not_found'))
      }),
    )
    const done = closeOne('phone')
    // The rejection is awaited below; keep it from being reported unhandled meanwhile.
    done.catch(() => {})
    await flush()

    useQueryScopeStore(pinia).$reset()
    refuse()
    await expect(done).rejects.toBeInstanceOf(ApiResponseError)
    await flush()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })
})

describe('useCloseOtherSessions', () => {
  it('resolves with how many the server closed; only the current session stays, before the refetch', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.listSessions).mockReturnValue(new Promise(() => {}))

    let closed: unknown
    void closeOthers().then((n) => {
      closed = n
    })
    await flush()

    expect(sessionsApi.closeOtherSessions).toHaveBeenCalledTimes(1)
    expect(held()?.map((s) => s.id)).toEqual(['here'])
    // The refetch is still running: the mutation resolves after it.
    expect(closed).toBeUndefined()
  })

  it('resolves with the count once the list is read again', async () => {
    mountScreen()
    await flush()
    vi.mocked(sessionsApi.listSessions).mockResolvedValue([HERE])

    await expect(closeOthers()).resolves.toBe(2)

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(2)
  })

  it('a refusal rejects and leaves the list as it was', async () => {
    mountScreen()
    await flush()
    const error = new ApiResponseError(429, 'slow', 'too_many_requests')
    vi.mocked(sessionsApi.closeOtherSessions).mockRejectedValue(error)

    await expect(closeOthers()).rejects.toBe(error)
    await flush()

    expect(held()).toHaveLength(3)
    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('writes and refetches nothing when the session ended while the POST was in flight', async () => {
    mountScreen()
    await flush()
    let answer!: () => void
    vi.mocked(sessionsApi.closeOtherSessions).mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ closed: 2 })
      }),
    )
    const done = closeOthers()
    await flush()

    useQueryScopeStore(pinia).$reset()
    answer()
    await done
    await flush()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })
})
