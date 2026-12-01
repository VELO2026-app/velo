// =============================================================================
// VELO Frontend -- Sign-in and security: how a session is named (FE-286)
// =============================================================================
//
// A session of GET /auth/sessions (BE-275) carries two facts about where it
// came from, both optional: `method` -- how it was opened -- and `client` --
// the User-Agent it was opened from, cut to 200 characters by the server. A
// session opened before BE-275 has neither until it dies by its own TTL.
//
// The screen shows a person a device, not a header: "Chrome · macOS". The
// reading below is deliberately small -- the few browsers and systems people
// use here, in the order that tells them apart (Edge and Opera carry
// "Chrome", every iOS browser carries "Safari" and "Mac OS X"). A User-Agent
// it cannot read is "device not recognized", never a guess. The names are
// brand names and stay as they are in every language.
// =============================================================================

import { t } from '@/locales'

/** How a session was opened, as the server names it (auth/service.py, SESSION_METHODS). */
const KNOWN_METHODS: ReadonlySet<string> = new Set([
  'telegram_mini_app',
  'telegram_browser',
  'password',
  'registration',
])

/** The application of a User-Agent, first match wins (see the header for the order). */
const APPS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  ['Telegram', /telegram/i],
  ['Edge', /\bEdg(?:e|A|iOS)?\//],
  ['Opera', /\bOPR\/|\bOpera\b/],
  ['Firefox', /\bFirefox\/|\bFxiOS\//],
  ['Chrome', /\bChrome\/|\bCriOS\//],
  ['Safari', /\bVersion\/[\d.]+.*\bSafari\//],
]

/** The system of a User-Agent, first match wins. */
const SYSTEMS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  ['iOS', /\b(?:iPhone|iPad|iPod)\b/],
  ['Android', /\bAndroid\b/],
  ['Windows', /\bWindows\b/],
  ['macOS', /\bMacintosh\b|\bMac OS X\b/],
  ['ChromeOS', /\bCrOS\b/],
  ['Linux', /\bLinux\b/],
]

function firstMatch(
  rules: ReadonlyArray<readonly [name: string, pattern: RegExp]>,
  userAgent: string,
): string | null {
  return rules.find(([, pattern]) => pattern.test(userAgent))?.[0] ?? null
}

/**
 * The device of a session as a person reads it: `Chrome · macOS`, or just the
 * part that was recognized; `device not recognized` when neither was, and for
 * a session that has no User-Agent at all.
 */
export function deviceLabel(client: string | null): string {
  const parts =
    client === null ? [] : [firstMatch(APPS, client), firstMatch(SYSTEMS, client)].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : t('user.screens.security.sessions.deviceUnknown')
}

/**
 * How the session was opened, in words (i18n:user.screens.security.sessions.method.*),
 * or null for a session that does not say -- opened before BE-275 -- or a
 * method this build does not know: the row then shows no line rather than a
 * wrong one.
 */
export function methodLabel(method: string | null): string | null {
  return method !== null && KNOWN_METHODS.has(method)
    ? t(`user.screens.security.sessions.method.${method}`)
    : null
}
