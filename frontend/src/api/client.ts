// =============================================================================
// VELO Frontend -- API Client (Phase F1.2, fixed 10.2, fixed CRITICAL-2, F-03)
// =============================================================================
//
// FIX 10.2: 401 handler delegates cleanup to auth store via
// onUnauthorized callback. No direct token/sessionStorage mutation.
// No window.location.href redirect -- Vue reactivity does it.
// FE-157: the callback fires only for a 401 to a request that left with the
// CURRENT token -- a late 401 for a session that is already gone must not
// tear down the one that replaced it.
//
// FIX CRITICAL-2: AbortController + 15s timeout on every request.
// Timeout throws ApiTimeoutError. Network failure throws ApiNetworkError.
// FE-157: api.request() takes its own timeout and a caller AbortSignal.
// FE-537: both hold until the body is read, not until the headers.
//
// FIX F-03: Backend returns { error: string, message: string } for VeloErrors
// and { detail: Array<...> } for 422 Pydantic errors. Previously client.ts
// read only `detail`, causing all non-422 errors to show "Request failed (NNN)".
// ApiResponseError now carries both `detail` (human message) and `code`
// (machine-readable) so callers can switch on code instead of string-matching.
// =============================================================================

import type { ApiError } from './types'
import i18n from '@/locales'
import { INSTANCE } from '@/platform/instance'

const BASE_URL = INSTANCE.apiBaseUrl
/** How long a request waits when its caller names no timeout of its own (ms). */
export const REQUEST_TIMEOUT_MS = 15_000

// -- Error classes --

/** A backend-answered failure: status, human detail, machine code, optional 422 validation entries. */
export class ApiResponseError extends Error {
  constructor(
    public status: number,
    /** Human-readable message (for toast display). */
    public detail: string,
    /** Machine-readable error code from backend (e.g. "insufficient_balance"). */
    public code: string = 'unknown',
    /**
     * Raw Pydantic 422 entries (`{loc, msg, type}`) when the failure is a
     * validation error, else undefined. FE-70: the external-activity form
     * binds each 422 to its control (the backend deliberately returns
     * SEVERAL field errors at once), which a joined string cannot express.
     * `detail` stays the single toast line; this is the per-field structure.
     */
    public validation?: Array<{ loc: (string | number)[]; msg: string; type: string }>,
  ) {
    super(detail)
    this.name = 'ApiResponseError'
  }

  /**
   * The backend request id of the failed response (X-Request-ID), or null when
   * the response carried none. The full id; `detail` already shows its
   * first six characters (i18n:common.traceSuffix), this keeps it readable
   * as data (useApiError, the error reporter) without parsing the text.
   */
  traceId: string | null = null

  /**
   * How long the server asks to wait before the next try, in whole seconds
   * (the Retry-After header of a 429, FE-282), or null when it named none or
   * the header is not readable here (another origin that does not expose it).
   */
  retryAfterSeconds: number | null = null

  /**
   * The other fields of a VeloError body beside `error` and `message` (for
   * example `attempts_left` of a wrong code, BE-271). Empty for every other
   * failure.
   */
  extra: Readonly<Record<string, unknown>> = {}
}

/**
 * The Retry-After header as whole seconds from `now`: a delay in seconds or
 * an HTTP date (RFC 9110 10.2.3). Null when absent, unreadable or not
 * in the future.
 */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null) return null
  const raw = value.trim()
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    return seconds > 0 ? seconds : null
  }
  const at = Date.parse(raw)
  if (Number.isNaN(at)) return null
  const seconds = Math.ceil((at - now) / 1000)
  return seconds > 0 ? seconds : null
}

/** The request never reached the backend (network failure). */
export class ApiNetworkError extends Error {
  constructor() {
    super('Network error -- check your connection')
    this.name = 'ApiNetworkError'
  }
}

/** The request, its body included, exceeded the client timeout and was aborted. */
export class ApiTimeoutError extends Error {
  constructor(timeoutMs: number = REQUEST_TIMEOUT_MS) {
    super(`Request timed out after ${timeoutMs / 1000}s`)
    this.name = 'ApiTimeoutError'
  }
}

/**
 * The server says the thing is gone for this viewer (404) or not theirs (403):
 * a retry cannot help, so a screen shows "not found" rather than a load error.
 * Any other failure (network, timeout, 5xx) is retryable.
 */
export function isGoneError(error: unknown): boolean {
  return error instanceof ApiResponseError && (error.status === 404 || error.status === 403)
}

/** HTTP methods the client sends. */
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

/** Per-request options for `api.request`. */
export interface RequestOptions {
  /**
   * JSON body; omitted means no body and no Content-Type. A FormData goes as
   * it is (an upload): the browser writes its Content-Type, boundary included.
   */
  body?: unknown
  /** Extra headers (e.g. `Idempotency-Key`); Authorization is the client's own. */
  headers?: Record<string, string>
  /**
   * The time for the whole request, its body included: past it the request is
   * aborted and rejects with ApiTimeoutError. The status may have arrived by
   * then, so a write that timed out may have been applied.
   *
   * @defaultValue 15000
   */
  timeoutMs?: number
  /**
   * The caller's cancellation. Aborting it rejects the request with the
   * signal's reason when that is an Error (an `AbortError` DOMException
   * otherwise), never with ApiTimeoutError.
   */
  signal?: AbortSignal
  /** The answer is a file: resolve with its Blob. A refusal is still read as JSON. */
  blob?: boolean
}

// -- Token management (separate from Pinia to avoid circular imports) --

let _token: string | null = null

/** Called by auth store to set/clear the token. */
export function setAuthToken(token: string | null): void {
  // A GET in flight for the previous token must not be joined under the new
  // one (dedupe is keyed by path alone): a new session starts with no shared
  // reads.
  if (token !== _token) _inFlight.clear()
  _token = token
}

/** Called by auth store to read current token. */
export function getAuthToken(): string | null {
  return _token
}

// -- 401 callback (FIX 10.2) --

let _onUnauthorized: (() => void) | null = null

/**
 * Register a callback invoked on 401 responses.
 * Auth store calls this once at init to wire up _clearSession().
 *
 * @remarks
 * Invoked only when the 401 answers a request that carried the token which
 * is still current: a request sent anonymously, or with a token that was
 * replaced or cleared while it was in flight, says nothing about the
 * session the page holds now.
 */
export function setOnUnauthorized(cb: () => void): void {
  _onUnauthorized = cb
}

// -- In-flight deduplication (F-09) --
//
// Concurrent identical GET requests (e.g. multiple components mounting at
// the same time) share a single in-flight Promise instead of hitting the
// network N times. The entry is removed as soon as the request settles,
// so subsequent calls always go to the network.
const _inFlight = new Map<string, Promise<unknown>>()

/**
 * Reset all module-level state (WARNING-13).
 * Call in test beforeEach to prevent state leaking between tests.
 */
export function resetClientState(): void {
  _token = null
  _onUnauthorized = null
  _inFlight.clear()
}

// -- Core request --

async function request<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  if (method === 'GET') return send<T>(method, path, options)
  // Any mutation may change what a GET returns, so the in-flight GETs are
  // dropped when it starts AND when it settles: a GET that left while the
  // mutation was in flight may carry the pre-mutation state, and a read
  // issued after the mutation must go to the network, not join it.
  _inFlight.clear()
  try {
    return await send<T>(method, path, options)
  } finally {
    _inFlight.clear()
  }
}

/**
 * The error an aborted caller signal rejects with: its own reason when that
 * is an Error, else an `AbortError` DOMException (older webviews carry no
 * reason at all).
 */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error
    ? reason
    : new DOMException('The request was aborted', 'AbortError')
}

/** What `send` holds around one exchange: the time limit and the caller's cancel. */
interface Deadline {
  /** Aborts on either of the two; the fetch and the body read listen to it. */
  signal: AbortSignal
  /** Whether it was the time that ran out. */
  expired: () => boolean
  /** The limit, named in the timeout error. */
  timeoutMs: number
}

async function send<T>(method: HttpMethod, path: string, options: RequestOptions): Promise<T> {
  const { signal, timeoutMs = REQUEST_TIMEOUT_MS } = options
  if (signal?.aborted) throw abortReason(signal)

  // One controller serves both the timeout and the caller's signal; the
  // flag tells them apart, so a caller's cancel never reads as a timeout.
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const forwardAbort = (): void => controller.abort()
  signal?.addEventListener('abort', forwardAbort)

  // Both are released only when the exchange is over, body included: a body
  // that never comes would otherwise leave the request pending for good.
  try {
    return await exchange<T>(method, path, options, {
      signal: controller.signal,
      expired: () => timedOut,
      timeoutMs,
    })
  } finally {
    clearTimeout(timeoutId)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

/** One fetch and the reading of its answer, under the deadline `send` holds. */
async function exchange<T>(
  method: HttpMethod,
  path: string,
  options: RequestOptions,
  deadline: Deadline,
): Promise<T> {
  const { body, signal } = options
  const headers: Record<string, string> = { ...options.headers }

  // The token this request leaves with: a 401 tears down the session only
  // when it answers THIS token and the token is still the current one.
  const sentToken = _token
  if (sentToken) {
    headers['Authorization'] = `Bearer ${sentToken}`
  }

  const form = body instanceof FormData ? body : null
  if (body !== undefined && !form) {
    headers['Content-Type'] = 'application/json'
  }

  let response: Response

  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      // null, not undefined: exactOptionalPropertyTypes forbids an explicit
      // undefined, and a null body sends no body (same as an absent one).
      body: form ?? (body !== undefined ? JSON.stringify(body) : null),
      signal: deadline.signal,
    })
  } catch {
    if (signal?.aborted) throw abortReason(signal)
    if (deadline.expired()) throw new ApiTimeoutError(deadline.timeoutMs)
    throw new ApiNetworkError()
  }

  // A cancel that lands after the headers still means the caller does not
  // want the answer.
  if (signal?.aborted) throw abortReason(signal)

  // W29-trimmed: read once, right after the fetch, so every ApiResponseError
  // construction below can use it. Absent for ApiNetworkError/ApiTimeoutError
  // above -- those throw before a response exists, so there is honestly no
  // request id to show for them. suffixWithRequestId is called exactly once per
  // throw site below, always on the raw backend-provided message -- never on
  // an already-suffixed string -- so the suffix can never be appended twice.
  const requestId = response.headers.get('X-Request-ID')

  // 204 No Content (e.g. logout).
  if (response.status === 204) {
    return undefined as T
  }

  // 401 Unauthorized -- notify auth store, then throw.
  // FIX 10.2: no direct token/sessionStorage mutation here.
  // FE-157: only a 401 for the token that is still current ends the session.
  if (response.status === 401) {
    if (sentToken !== null && sentToken === _token) _onUnauthorized?.()
    throw withRequestId(
      requestId,
      new ApiResponseError(401, suffixWithRequestId('Session expired', requestId), 'unauthorized'),
    )
  }

  let data: unknown
  try {
    data = await (options.blob === true && response.ok ? response.blob() : response.json())
  } catch {
    if (signal?.aborted) throw abortReason(signal)
    if (deadline.expired()) throw new ApiTimeoutError(deadline.timeoutMs)
    throw withRequestId(
      requestId,
      new ApiResponseError(
        response.status,
        suffixWithRequestId('Invalid response from server', requestId),
      ),
    )
  }

  // A cancel that lands while the body is read: the caller still gets the
  // rejection RequestOptions.signal promises, not the late data.
  if (signal?.aborted) throw abortReason(signal)

  if (response.ok) {
    return data as T
  }

  // F-03: Backend has two error formats:
  //   VeloError (4xx):  { error: "bad_request", message: "Insufficient balance" }
  //   Pydantic 422:     { detail: [{ loc, msg, type }, ...] }
  //   HTTPException:    { detail: "..." } (any status, 5xx included; FE-192)
  //
  // Normalise both to ApiResponseError with:
  //   .detail = human-readable string (for toast)
  //   .code   = machine-readable string (for switch/if logic)
  const errorData = data as ApiError

  // VeloError format: { error, message, ...extra }
  if (typeof errorData?.message === 'string') {
    const { error: _code, message: _message, ...extra } = errorData as Record<string, unknown>
    const refusal = withRequestId(
      requestId,
      new ApiResponseError(
        response.status,
        suffixWithRequestId(errorData.message, requestId),
        errorData.error ?? 'unknown',
      ),
    )
    refusal.extra = extra
    refusal.retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'))
    throw refusal
  }

  // Pydantic 422 format: { detail: string | Array<...> }
  const rawDetail = errorData?.detail
  const detail =
    typeof rawDetail === 'string'
      ? rawDetail
      : Array.isArray(rawDetail)
        ? rawDetail.map((e) => e.msg).join('; ')
        : `Request failed (${response.status})`

  throw withRequestId(
    requestId,
    new ApiResponseError(
      response.status,
      suffixWithRequestId(detail, requestId),
      detailErrorCode(response.status),
      Array.isArray(rawDetail) ? rawDetail : undefined,
    ),
  )
}

/**
 * The code of a `{detail}` refusal (FastAPI's own shape), by its HTTP status.
 *
 * @remarks
 * FE-192: only a 422 is a refusal of what was typed. A 5xx with `detail`
 * (an HTTPException such as core/comms.py's 502) means a service did not
 * answer, so it takes `service_unavailable` (the code the backend's own
 * VeloErrors use for the same case). Any other status keeps the default
 * `unknown`: the caller's own fallback text is closer than either phrase.
 */
function detailErrorCode(status: number): string {
  if (status === 422) return 'validation_error'
  if (status >= 500) return 'service_unavailable'
  return 'unknown'
}

/** Attach the response's request id to an error built from it (ApiResponseError.traceId). */
function withRequestId(requestId: string | null, error: ApiResponseError): ApiResponseError {
  error.traceId = requestId
  return error
}

// W29-trimmed: append a greppable diagnostic key to a user-facing error
// message, so a tester's bug report carries the same key as the backend log
// line (request_id, backend/app/core/middleware.py). FIRST six chars
// -- the log line carries the full id, so a prefix match finds it with one
// grep. No header (network/timeout failures, which never reach this
// function) -> no suffix; never render an empty or placeholder code.
// tz-i18n 1.2: the "code" word in the rendered suffix is catalog copy
// (i18n:common.traceSuffix).
function suffixWithRequestId(message: string, requestId: string | null): string {
  return requestId
    ? i18n.global.t('common.traceSuffix', { message, code: requestId.slice(0, 6) })
    : message
}

// -- Public API --

/** The app's typed REST surface: token header, timeout, in-flight GET dedupe, error mapping. */
export const api = {
  /**
   * Send one request with per-call options (timeout, caller signal, body,
   * headers).
   *
   * @remarks
   * The general form behind the shorthands below. A GET sent here is never
   * joined with, or offered to, another in-flight GET: dedupe belongs to
   * `api.get` only, because a shared promise cannot honour one caller's
   * signal or timeout. Any non-GET still drops the in-flight GETs.
   *
   * @example
   * ```ts
   * api.request<Out>('POST', '/api/v1/ai/transcribe', { body, timeoutMs: 30_000 })
   * ```
   */
  request<T>(method: HttpMethod, path: string, options?: RequestOptions): Promise<T> {
    return request<T>(method, path, options)
  },

  get<T>(path: string): Promise<T> {
    // F-09: deduplicate simultaneous identical GET requests.
    const existing = _inFlight.get(path)
    if (existing) return existing as Promise<T>
    const promise = request<T>('GET', path).finally(() => {
      // Only our own entry: a mutation may have cleared the map and a newer
      // GET for the same path may already be registered.
      if (_inFlight.get(path) === promise) _inFlight.delete(path)
    })
    _inFlight.set(path, promise)
    return promise
  },

  post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return request<T>('POST', path, { body, ...(headers ? { headers } : {}) })
  },

  patch<T>(path: string, body?: unknown): Promise<T> {
    return request<T>('PATCH', path, { body })
  },

  put<T>(path: string, body?: unknown): Promise<T> {
    return request<T>('PUT', path, { body })
  },

  delete(path: string): Promise<void> {
    return request<void>('DELETE', path)
  },
}
