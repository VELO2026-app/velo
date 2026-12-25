// =============================================================================
// VELO Frontend -- api/client.ts Unit Tests (W29-trimmed: request id suffix)
// =============================================================================
//
// Every OTHER consumer of @/api/client mocks the module itself (or a
// domain-level @/api/* wrapper), so request()'s real body never runs under
// test -- see api/bookings.test.ts's header comment ("Client mocked at the
// seam"). This file stubs global fetch directly so request() executes for
// real, which is the only way to exercise the request-id suffix it appends.
// FE-157 adds the 401-for-the-current-token rule and api.request's options
// (timeoutMs, signal) on the same real path.
// =============================================================================

import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  api,
  ApiNetworkError,
  ApiResponseError,
  ApiTimeoutError,
  isGoneError,
  parseRetryAfter,
  resetClientState,
  setAuthToken,
  setOnUnauthorized,
} from '@/api/client'

function stubFetch(status: number, body: unknown, headers?: Record<string, string>) {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(body), { status, ...(headers ? { headers } : {}) }),
      ),
  )
}

async function captureError(): Promise<ApiResponseError> {
  try {
    await api.get('/whatever')
  } catch (e) {
    return e as ApiResponseError
  }
  throw new Error('expected api.get to reject')
}

describe('request() request id suffix (W29-trimmed)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('appends " · код <first 6 chars>" when X-Request-ID is present', async () => {
    stubFetch(
      400,
      { error: 'bad_request', message: 'Insufficient balance' },
      { 'X-Request-ID': 'abcdef1234567890' },
    )
    const err = await captureError()
    expect(err.detail).toBe('Insufficient balance · код abcdef')
    // The full id travels as data too (useApiError reads it from here).
    expect(err.traceId).toBe('abcdef1234567890')
  })

  it('appends nothing when X-Request-ID is absent', async () => {
    stubFetch(400, { error: 'bad_request', message: 'Insufficient balance' })
    const err = await captureError()
    expect(err.detail).toBe('Insufficient balance')
    expect(err.detail).not.toContain('код')
    expect(err.traceId).toBeNull()
  })

  it('also suffixes the 401 path (message constructed before the body is read)', async () => {
    stubFetch(401, {}, { 'X-Request-ID': 'ffffff000000' })
    const err = await captureError()
    expect(err.detail).toBe('Session expired · код ffffff')
    expect(err.traceId).toBe('ffffff000000')
  })

  it('also suffixes the Pydantic 422 validation-error path', async () => {
    stubFetch(
      422,
      { detail: [{ loc: ['body', 'title'], msg: 'field required', type: 'missing' }] },
      { 'X-Request-ID': '112233445566' },
    )
    const err = await captureError()
    expect(err.detail).toBe('field required · код 112233')
  })
})

// FE-192: a `{detail}` body is FastAPI's shape for every status, not only a
// 422 -- a 502 from a service that did not answer is not a typing mistake.
describe('the code of a {detail} refusal follows its status (FE-192)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names a 422 validation_error', async () => {
    stubFetch(422, { detail: [{ loc: ['body', 'x'], msg: 'field required', type: 'missing' }] })
    const err = await captureError()
    expect(err.code).toBe('validation_error')
    expect(err.validation).toHaveLength(1)
  })

  it.each([500, 502, 503])(
    'names a %i with a string detail service_unavailable',
    async (status) => {
      stubFetch(status, { detail: 'Notification service is unavailable' })
      const err = await captureError()
      expect(err.code).toBe('service_unavailable')
      expect(err.validation).toBeUndefined()
    },
  )

  it('leaves another 4xx unknown, so the caller keeps its own text', async () => {
    stubFetch(404, { detail: 'Not Found' })
    const err = await captureError()
    expect(err.code).toBe('unknown')
  })

  it('shows the service phrase for a 5xx and the typing phrase for a 422', async () => {
    const { extractApiError } = await import('@/composables/useApiError')
    stubFetch(502, { detail: 'Notification service is unavailable' })
    expect(extractApiError(await captureError(), 'fallback')).toBe(
      'Сервис временно недоступен. Попробуйте позже',
    )
    stubFetch(422, { detail: [{ loc: ['body', 'x'], msg: 'bad', type: 'value_error' }] })
    expect(extractApiError(await captureError(), 'fallback')).toBe('Проверьте введённые данные')
  })
})

// FE-282: the email doors (BE-271) put more into a refusal -- the wait of a
// 429 in Retry-After, the tries left after a wrong code in the body.
describe('a refusal carries its wait and its extra fields (FE-282)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads Retry-After in seconds off a 429', async () => {
    stubFetch(
      429,
      { error: 'too_many_requests', message: 'Too many attempts.' },
      { 'Retry-After': '120' },
    )
    const err = await captureError()
    expect(err.status).toBe(429)
    expect(err.retryAfterSeconds).toBe(120)
  })

  it('no Retry-After (or one this origin may not read) is no wait', async () => {
    stubFetch(429, { error: 'too_many_requests', message: 'Too many attempts.' })
    expect((await captureError()).retryAfterSeconds).toBeNull()
  })

  it('keeps the body fields beside error and message', async () => {
    stubFetch(422, { error: 'code_wrong', message: 'The code is not right.', attempts_left: 3 })
    const err = await captureError()
    expect(err.code).toBe('code_wrong')
    expect(err.extra).toEqual({ attempts_left: 3 })
  })

  it('a plain refusal has no extra fields', async () => {
    stubFetch(400, { error: 'bad_request', message: 'Insufficient balance' })
    expect((await captureError()).extra).toEqual({})
  })
})

describe('parseRetryAfter', () => {
  const NOW = Date.parse('2026-11-30T12:00:00Z')

  it.each([
    ['90', 90],
    [' 5 ', 5],
    ['0', null],
    ['-3', null],
    ['soon', null],
    ['Mon, 30 Nov 2026 12:02:00 GMT', 120],
    ['Mon, 30 Nov 2026 11:59:00 GMT', null],
  ])('%j -> %s', (value, seconds) => {
    expect(parseRetryAfter(value, NOW)).toBe(seconds)
  })

  it('no header is no wait', () => {
    expect(parseRetryAfter(null, NOW)).toBeNull()
  })
})

describe('isGoneError (FE-242)', () => {
  it('404 and 403 mean gone; any other failure is retryable', () => {
    expect(isGoneError(new ApiResponseError(404, 'x'))).toBe(true)
    expect(isGoneError(new ApiResponseError(403, 'x'))).toBe(true)
    expect(isGoneError(new ApiResponseError(500, 'x'))).toBe(false)
    expect(isGoneError(new ApiResponseError(401, 'x'))).toBe(false)
    expect(isGoneError(new ApiNetworkError())).toBe(false)
    expect(isGoneError(new TypeError('boom'))).toBe(false)
  })
})

describe('GET in-flight dedupe', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetClientState()
  })

  const ok = () => new Response(JSON.stringify({}), { status: 200 })

  it('joins identical simultaneous GETs into one network call', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok())
    vi.stubGlobal('fetch', fetchMock)
    await Promise.all([api.get('/x'), api.get('/x')])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a mutation while a GET is in flight makes the next GET hit the network', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok())
    vi.stubGlobal('fetch', fetchMock)
    const first = api.get('/x')
    const mutation = api.post('/x', { a: 1 })
    const second = api.get('/x')
    await Promise.all([first, mutation, second])
    const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).method)
    expect(methods).toEqual(['GET', 'POST', 'GET'])
  })

  it('a settled pre-mutation GET does not evict the newer in-flight GET', async () => {
    // Deferred fetches: GET#1 must still be in flight when GET#2 registers,
    // and settle only after it -- the order the guard exists for.
    const pending: Array<() => void> = []
    const fetchMock = vi
      .fn()
      .mockImplementation((_url: string, init: RequestInit) =>
        init.method === 'GET'
          ? new Promise((resolve) => pending.push(() => resolve(ok())))
          : Promise.resolve(ok()),
      )
    vi.stubGlobal('fetch', fetchMock)
    const first = api.get('/x')
    await api.patch('/x', {})
    const second = api.get('/x')
    pending[0]?.() // GET#1 settles while GET#2 is in flight
    await first
    const third = api.get('/x') // must join GET#2, not open a new request
    pending[1]?.()
    await Promise.all([second, third])
    expect(fetchMock).toHaveBeenCalledTimes(3) // GET, PATCH, one shared GET
  })

  it('a GET issued during a mutation is not joined by a GET after it', async () => {
    let finishPost!: () => void
    const pendingGets: Array<() => void> = []
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) =>
      init.method === 'POST'
        ? new Promise((resolve) => {
            finishPost = () => resolve(ok())
          })
        : new Promise((resolve) => pendingGets.push(() => resolve(ok()))),
    )
    vi.stubGlobal('fetch', fetchMock)
    const mutation = api.post('/x', { a: 1 })
    const during = api.get('/x') // still in flight after the mutation: pre-mutation state
    finishPost()
    await mutation
    const after = api.get('/x')
    for (const settle of pendingGets) settle()
    await Promise.all([during, after])
    const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).method)
    expect(methods).toEqual(['POST', 'GET', 'GET'])
  })
})

describe('401 ends the session only for the token that is still current (FE-157)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetClientState()
  })

  const unauthorized = () => new Response(JSON.stringify({}), { status: 401 })

  /** A fetch whose 401 answer the test releases by hand. */
  function deferredFetch(): { release: () => void } {
    let release = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve(unauthorized())
          }),
      ),
    )
    return { release: () => release() }
  }

  it('a 401 for the current token calls the session callback', async () => {
    const onUnauthorized = vi.fn()
    setOnUnauthorized(onUnauthorized)
    setAuthToken('tok_1')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(unauthorized()))

    await expect(api.get('/x')).rejects.toMatchObject({ status: 401, code: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('a late 401 for a token replaced in flight leaves the new session alone', async () => {
    const onUnauthorized = vi.fn()
    setOnUnauthorized(onUnauthorized)
    setAuthToken('tok_1')
    const fetch = deferredFetch()
    const pending = api.get('/x')

    setAuthToken('tok_2') // a new sign-in while the old request is in flight
    fetch.release()

    await expect(pending).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('a late 401 after the session was already cleared does not clear again', async () => {
    const onUnauthorized = vi.fn()
    setOnUnauthorized(onUnauthorized)
    setAuthToken('tok_1')
    const fetch = deferredFetch()
    const pending = api.get('/x')

    setAuthToken(null) // logout finished first
    fetch.release()

    await expect(pending).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('a 401 to an anonymous request is not about any session', async () => {
    const onUnauthorized = vi.fn()
    setOnUnauthorized(onUnauthorized)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(unauthorized()))

    await expect(api.post('/api/v1/auth/telegram', {})).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })
})

describe('api.request options: timeoutMs and signal (FE-157)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    resetClientState()
  })

  const ok = () => new Response(JSON.stringify({ done: true }), { status: 200 })

  /** A fetch that never answers and rejects with AbortError once its signal fires. */
  function hangingFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('sends the body and the extra headers next to the bearer', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    setAuthToken('tok_1')

    await expect(
      api.request('POST', '/x', { body: { a: 1 }, headers: { 'Idempotency-Key': 'k1' } }),
    ).resolves.toEqual({ done: true })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"a":1}')
    expect(init.headers).toEqual({
      'Idempotency-Key': 'k1',
      Authorization: 'Bearer tok_1',
      'Content-Type': 'application/json',
    })
  })

  it('sends a form as it is: the browser writes its Content-Type (BE-137)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    setAuthToken('tok_1')
    const body = new FormData()
    body.append('title', 'T')

    await api.request('POST', '/x', { body })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.body).toBe(body)
    expect(init.headers).toEqual({ Authorization: 'Bearer tok_1' })
  })

  it('blob: the answer is the file; a refusal still brings its code (FE-405)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('%PDF-', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'document_not_found', message: 'x' }), {
          status: 404,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const file = await api.request<Blob>('GET', '/file', { blob: true })
    expect(await file.text()).toBe('%PDF-')
    await expect(api.request('GET', '/file', { blob: true })).rejects.toMatchObject({
      status: 404,
      code: 'document_not_found',
    })
  })

  /** Headers at once, a body that never ends and breaks off once the request is aborted. */
  function hangingBody(status = 200): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new Promise<never>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      })
      const read = () => body
      return { ok: status < 300, status, headers: new Headers(), json: read, blob: read }
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('blob: the timeout holds while the file is on its way, not only until the headers', async () => {
    vi.useFakeTimers()
    hangingBody()
    const pending = api.request('GET', '/file', { blob: true, timeoutMs: 30_000 })
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError)
    await vi.advanceTimersByTimeAsync(30_000)
    await assertion
  })

  it('blob: the caller can cancel a file on its way; a file that came leaves no timer', async () => {
    vi.useFakeTimers()
    hangingBody()
    const controller = new AbortController()
    const pending = api.request('GET', '/file', { blob: true, signal: controller.signal })
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await assertion

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('%PDF-')))
    await api.request('GET', '/file', { blob: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  // FE-537: headers that arrived say nothing about the body. The GET is shared
  // until it settles, so a request left pending also holds every later reader.
  it.each([200, 409])('a %i whose body never comes times out and is let go', async (status) => {
    vi.useFakeTimers()
    const fetchMock = hangingBody(status)
    const settled = vi.fn()
    api.get('/x').then(settled, settled)

    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).toHaveBeenCalledWith(expect.any(ApiTimeoutError))

    api.get('/x').catch(() => {})
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a caller abort ends a body that never comes', async () => {
    vi.useFakeTimers()
    hangingBody()
    const controller = new AbortController()
    const settled = vi.fn()
    api.request('GET', '/x', { signal: controller.signal }).then(settled, settled)
    await vi.advanceTimersByTimeAsync(0) // the headers are in, the body is being read

    controller.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
  })

  it('an answered request leaves no timer and no listener on the caller signal', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok()))
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')

    await api.request('GET', '/x', { signal: controller.signal })

    expect(vi.getTimerCount()).toBe(0)
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('timeoutMs replaces the default 15 seconds', async () => {
    vi.useFakeTimers()
    hangingFetch()
    const pending = api.request('POST', '/slow', { timeoutMs: 30_000 })
    const settled = vi.fn()
    pending.then(settled, settled)

    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(15_000)
    await expect(pending).rejects.toBeInstanceOf(ApiTimeoutError)
    await expect(pending).rejects.toThrow('Request timed out after 30s')
  })

  it('the shorthands keep the default 15-second timeout', async () => {
    vi.useFakeTimers()
    hangingFetch()
    const pending = api.get('/slow')
    const assertion = expect(pending).rejects.toThrow('Request timed out after 15s')

    await vi.advanceTimersByTimeAsync(15_000)
    await assertion
  })

  it('a caller abort rejects with AbortError, never as a timeout or a network failure', async () => {
    const fetchMock = hangingFetch()
    const controller = new AbortController()
    const pending = api.request('GET', '/x', { signal: controller.signal })

    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await expect(pending).rejects.not.toBeInstanceOf(ApiTimeoutError)
    await expect(pending).rejects.not.toBeInstanceOf(ApiNetworkError)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal?.aborted).toBe(true)
  })

  it('a caller abort with an Error reason rejects with that reason', async () => {
    hangingFetch()
    const controller = new AbortController()
    const reason = new Error('screen left')
    const pending = api.request('GET', '/x', { signal: controller.signal })

    controller.abort(reason)

    await expect(pending).rejects.toBe(reason)
  })

  it('an already-aborted signal never reaches the network', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort()

    await expect(api.request('GET', '/x', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a cancel that lands after the answer still rejects', async () => {
    const controller = new AbortController()
    // The fetch ignores the signal and answers; the caller cancels before
    // the answer is handed back.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        controller.abort()
        return ok()
      }),
    )

    await expect(api.request('GET', '/x', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('a GET through api.request is never joined with another GET', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok())
    vi.stubGlobal('fetch', fetchMock)

    await Promise.all([api.get('/x'), api.request('GET', '/x'), api.request('GET', '/x')])

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('a non-GET through api.request still drops the in-flight GETs', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok())
    vi.stubGlobal('fetch', fetchMock)

    const first = api.get('/x')
    await api.request('POST', '/y', { body: {} })
    const second = api.get('/x')
    await Promise.all([first, second])

    const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).method)
    expect(methods).toEqual(['GET', 'POST', 'GET'])
  })
})

describe('FE-157 s3 review: cancel during the body, token change', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetClientState()
  })

  it('a cancel that lands while the body is read still rejects', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => {
          controller.abort()
          return { late: true }
        },
      })),
    )
    await expect(api.request('GET', '/x', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('a GET in flight for the previous token is not joined under a new one', async () => {
    const pending: Array<() => void> = []
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) =>
          pending.push(() =>
            resolve({ status: 200, ok: true, headers: new Headers(), json: async () => ({}) }),
          ),
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    setAuthToken('token-a')
    const first = api.get('/x')
    setAuthToken('token-b')
    const second = api.get('/x')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const settle of pending) settle()
    await Promise.all([first, second])
  })
})
