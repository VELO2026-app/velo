// =============================================================================
// VELO Frontend -- velpay window signals (FE-379; velpay contract 3.5)
// =============================================================================
//
// The payment page sits in an iframe on its own origin and talks to the app
// with `postMessage`. Pure helpers here: what a signal looks like, which
// origin it must come from, which external address the app may open.
// Nothing in a signal is money: a result is only ever read from the backend.
// =============================================================================

/** The page asks the app to close the window; says nothing about the money. */
export interface VelpayCloseSignal {
  type: 'velpay.close'
  /** The invoice's key at velpay. */
  key: string
}

/** The page asks the app to open an agent's address outside the window, by the platform's means. */
export interface VelpayOpenExternalSignal {
  type: 'velpay.open_external'
  key: string
  url: string
}

/** A signal of the payment page. */
export type VelpaySignal = VelpayCloseSignal | VelpayOpenExternalSignal

/**
 * Read a `postMessage` payload as a velpay signal.
 *
 * @remarks
 * Anything else -- another `type`, a missing or non-string field -- is null:
 * the contract lets the page grow new signals within /v1, and the app
 * ignores the ones it does not know. The payload says nothing about who
 * sent it; the caller checks `event.origin` and `event.source` first.
 */
export function parseVelpaySignal(data: unknown): VelpaySignal | null {
  if (typeof data !== 'object' || data === null) return null
  const record = data as Record<string, unknown>
  const { type, key } = record
  if (typeof key !== 'string') return null
  if (type === 'velpay.close') return { type, key }
  if (type === 'velpay.open_external') {
    const { url } = record
    return typeof url === 'string' ? { type, key, url } : null
  }
  return null
}

/**
 * The origin of the payment page, which `event.origin` of its signals must
 * equal exactly. Null for an address that is not an absolute https URL (a
 * page that is not https is never shown).
 */
export function pageOrigin(pageUrl: string): string | null {
  try {
    const parsed = new URL(pageUrl)
    return parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

/**
 * Whether the app may open this address outside the window: an absolute
 * https URL with no credentials whose host (with a port, if any) is exactly
 * one of `hosts` -- the list velpay gives with the top-up options.
 *
 * @remarks
 * The list comes from the server, never from the signal. An empty list
 * trusts nothing.
 */
export function isTrustedExternalUrl(url: string, hosts: readonly string[]): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return false
  return hosts.some((host) => host.trim().toLowerCase() === parsed.host)
}
