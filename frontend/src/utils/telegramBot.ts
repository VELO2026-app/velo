// =============================================================================
// VELO Frontend -- the bot's name from its link (FE-293)
// =============================================================================
//
// The instance knows its bot only as a link (TELEGRAM_BOT_URL, /config.json):
// https://t.me/<name> or https://telegram.me/<name>, possibly with a path or
// a query after the name. The web stub shows the name as @name.
// =============================================================================

/** Telegram's own hosts of a bot link. */
const TELEGRAM_HOSTS = new Set(['t.me', 'www.t.me', 'telegram.me', 'www.telegram.me'])

/** A Telegram username: 5-32 characters, Latin letters, digits and `_`, a letter first. */
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{4,31}$/

/**
 * The bot's username from its t.me link, without the `@`.
 *
 * @param url - the instance's TELEGRAM_BOT_URL
 * @returns the username, or null when the link names no bot
 */
export function telegramBotName(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!TELEGRAM_HOSTS.has(parsed.hostname.toLowerCase())) return null
  const name = parsed.pathname.split('/')[1] ?? ''
  return USERNAME.test(name) ? name : null
}

/**
 * The name cut after each `_`: where a long name may wrap (the stub puts a
 * `<wbr>` between the pieces), never inside a word.
 *
 * @param name - a username
 * @returns pieces that join back into the name
 */
export function botNameBreaks(name: string): string[] {
  return name.split(/(?<=_)/)
}
