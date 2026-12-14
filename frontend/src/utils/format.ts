// =============================================================================
// VELO Frontend -- Format Utilities (Phase F3.1, updated F4.2, fixed F5 review)
// =============================================================================
//
// Pure formatting functions used across practice cards, detail views,
// and any future components that display money, dates, or durations.
//
// All functions are locale-aware where applicable (defaults to 'ru').
//
// F4.2: formatMoney gains allowZero param for balance display.
// F5 review: S-24 -- minimumFractionDigits: 2 for consistent money format.
// tz-i18n 1.1: labels come from the active locale's catalog; the Intl
// locale parameter defaults to it too (getLocale()). cleanPracticeTitle is
// NOT i18n scope -- the on-air title suffix it strips is a DATA suffix from
// the seed/backend.
// =============================================================================

import i18n, { getLocale } from '@/locales'
// The ru seed catalog carries the VELO short-month table -- RUSSIAN typography
// (see dates.json), not per-locale UI copy; same seed-import pattern as
// methodTaxonomy.ts's display seed.
// ?raw + JSON.parse: VueI18nPlugin precompiles every plain locales/**/*.json
// import into message ASTs; this seed is DATA (ru typography tables), so its
// leaves must stay plain strings.
import datesSeedRaw from '@/locales/ru/dates.json?raw'
import type { PracticeResponse } from '@/api/types'

const { t } = i18n.global

/**
 * Memoised Intl.DateTimeFormat. Constructing a formatter is the expensive part
 * of date formatting (hot in the diary feed: one per card and per day group),
 * so one instance is kept per (locale, options) -- options carry the timeZone.
 * Option objects here are small flat literals, so JSON is a stable cache key.
 */
const dtfCache = new Map<string, Intl.DateTimeFormat>()
function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`
  let fmt = dtfCache.get(key)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, options)
    dtfCache.set(key, fmt)
  }
  return fmt
}

const datesSeed = JSON.parse(datesSeedRaw) as { dates?: { shortMonths?: string[] } }
const VELO_SHORT_MONTHS: readonly string[] = datesSeed.dates?.shortMonths ?? []

/**
 * Format cents into a currency string using Intl.NumberFormat.
 *
 * By default, 0 cents returns the free label (i18n:common.free; for practice
 * prices).
 *
 * @param allowZero - Pass `true` to format 0 as "0,00 €" (eur; for balance display).
 *
 * S-24: Always uses 2 decimal places for consistency in payment context.
 *
 * The hryvnia is written with its sign in every language (FE-359): the default
 * 'symbol' display writes the code in en ("UAH 15.00"). Any other currency
 * keeps 'symbol', so an instance on it reads as before.
 *
 * Examples:
 * The app passes INSTANCE.currency (BE-295); the examples are an eur instance.
 *   `formatMoney(1500, 'eur')              -> "15,00 €"`  (in ru locale)
 *   `formatMoney(0, 'eur')                 -> i18n:common.free`
 *   `formatMoney(0, 'eur', getLocale(), true)     -> "0,00 €"`
 */
export function formatMoney(
  cents: number,
  currency: string,
  locale: string = getLocale(),
  allowZero = false,
): string {
  if (cents === 0 && !allowZero) return t('common.free')
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: currency.toLowerCase() === 'uah' ? 'narrowSymbol' : 'symbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100)
}

/**
 * Format an ISO datetime string into a human-readable date + time.
 *
 * Examples:
 *   `formatDate('2026-02-28T07:00:00Z') -> "28 <month>, 10:00"` (in Europe/Moscow)
 *   `formatDate('2026-02-28T07:00:00Z', 'UTC') -> "28 <month>, 07:00"`
 */
export function formatDate(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  const date = new Date(isoString)
  return dateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(date)
}

/**
 * A calendar date ('YYYY-MM-DD', no time, no zone) in the long form with its
 * year, e.g. "14 October 2001": a birth date. Read and written in UTC, so the
 * day never slides with the device's zone.
 */
export function formatLongDate(isoDate: string, locale: string = getLocale()): string {
  return dateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T12:00:00Z`))
}

/**
 * Format an ISO datetime string into a short date for section headers.
 *
 * @returns Relative labels for today/tomorrow, otherwise "28 <month>".
 */
export function formatDateShort(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  const code = relativeDayCode(isoString, timezone)
  if (code === 'today') return t('common.today')
  if (code === 'tomorrow') return t('common.tomorrow')

  return formatCalendarDay(isoString, timezone, locale)
}

/**
 * The day and the month written out, "28 <month>", never "today" or
 * "tomorrow": for a text that is read later than it is written (the share
 * message, utils/shareMessage.ts).
 */
export function formatCalendarDay(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  return dateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    timeZone: timezone,
  }).format(new Date(isoString))
}

/**
 * Calendar-day code for an ISO datetime against now, in the target timezone:
 * 'today' | 'tomorrow' | null. tz-i18n §3.1 item 2 — callers branch on this
 * CODE, never by comparing rendered labels (formatDateShort's today label,
 * i18n:common.today, is locale output, not an operand).
 *
 * "Tomorrow" is the next CALENDAR day in the target timezone (FE-332): one day
 * is added to today's date there, never to the instant. +24h on the instant
 * lands on the wrong day for an hour around that timezone's own DST
 * transition, and Date.setDate() on the DEVICE's clock skews it the same way
 * (SW9). The arithmetic is done in UTC, which has no transitions.
 */
export function relativeDayCode(isoString: string, timezone = 'UTC'): 'today' | 'tomorrow' | null {
  // Compare calendar dates in the target timezone
  const fmt = (d: Date) =>
    dateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: timezone,
    }).format(d)

  const dateStr = fmt(new Date(isoString))
  const todayStr = fmt(new Date())
  const [year = 0, month = 1, day = 1] = todayStr.split('-').map(Number)
  const tomorrowStr = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)

  if (dateStr === todayStr) return 'today'
  if (dateStr === tomorrowStr) return 'tomorrow'
  return null
}

/**
 * Format an ISO datetime into a compact card date: "9 June" / "12 Sept." style.
 *
 * Months follow the agreed VELO short-date table (ru genitive months, seeded
 * in locales/ru/dates.json): a month whose genitive form is `<= 4` letters is
 * written in full with NO period (May / June / July); longer ones are
 * abbreviated to `<= 4` letters + a period (Jan. / Feb. / Mar. / Apr. / Aug. /
 * Sept. / Oct. / Nov. / Dec.). Day + month only (no year, no time).
 * Timezone-safe (Intl with timeZone, no Date mutation).
 */

export function formatShortDate(isoString: string, timezone = 'UTC'): string {
  const date = new Date(isoString)
  const locale = getLocale()
  const parts = dateTimeFormat('en-CA', {
    day: 'numeric',
    month: 'numeric',
    timeZone: timezone,
  }).formatToParts(date)
  // Parse the day rather than rendering ICU's string: en-CA's format matcher
  // resolves this day+month skeleton to MM-dd and pads both to two digits no
  // matter that we asked for `numeric` (resolvedOptions().day === '2-digit').
  // Number() normalises whatever padding any locale/ICU build hands back, so
  // this cannot silently drift back to a zero-padded "09 <month>" day. The
  // month below was always immune for exactly this reason.
  const dayRaw = parts.find((p) => p.type === 'day')?.value ?? ''
  const day = dayRaw === '' ? '' : String(Number(dayRaw))
  const monthNum = Number(parts.find((p) => p.type === 'month')?.value ?? '1')
  // The agreed VELO short-month table is a RUSSIAN typographic rule (a
  // genitive <= 4 letters in full, otherwise abbreviated + dot); other
  // locales render ICU's own short month.
  const month =
    locale === 'ru'
      ? (VELO_SHORT_MONTHS[monthNum - 1] ?? '')
      : dateTimeFormat(locale, { month: 'short', timeZone: timezone }).format(date)
  return `${day} ${month}`.trim()
}

/**
 * Calendar-day key 'YYYY-MM-DD' in the target timezone — the day boundary used
 * to tell whether two datetimes fall on the same calendar day. Single source of
 * truth for the diary day-grouping and the today/yesterday relative labels.
 */
export function dayKeyOf(isoString: string, timezone = 'UTC'): string {
  return dateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: timezone,
  }).format(new Date(isoString))
}

/**
 * Relative day label -- today (i18n:common.today), yesterday
 * (i18n:common.yesterday), or a "24 <month>" date -- for a datetime, computed
 * in the target timezone. Extracted verbatim from DiaryList/DiaryTimeline
 * (PROMPT №267) so the dashboard feedback banner and the diary share one
 * implementation instead of hardcoding the day.
 */
export function dayLabelOf(isoString: string, timezone = 'UTC'): string {
  const key = dayKeyOf(isoString, timezone)
  const now = new Date()
  const todayKey = dayKeyOf(now.toISOString(), timezone)
  // SW9: -24h on the epoch, NOT Date.setDate() -- see formatDateShort's
  // "tomorrow" for the same reasoning (device-local DST skew).
  const yesterdayKey = dayKeyOf(
    new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    timezone,
  )
  if (key === todayKey) return t('common.today')
  if (key === yesterdayKey) return t('common.yesterday')
  return dateTimeFormat(getLocale(), {
    day: 'numeric',
    month: 'long',
    timeZone: timezone,
  }).format(new Date(isoString))
}

/**
 * Today's calendar date as a LOCAL-time ISO string 'YYYY-MM-DD' (zero-padded).
 *
 * Unlike `new Date().toISOString().slice(0, 10)` (which is UTC), this reads the
 * browser's LOCAL date parts, so a date-floor `:min` computed from it doesn't
 * drift by a day for users east/west of UTC near midnight. Used as the
 * future-only floor for the in-app date pickers (the promocode valid-until
 * field, i18n:masterScreens.masterNewPromocode.fields.validUntil; practice
 * date). Zero-padded so the 'YYYY-MM-DD' string compare stays correct.
 */
export function todayLocalISO(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Format an ISO datetime string into time only: "07:00".
 */
export function formatTime(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  const date = new Date(isoString)
  return dateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(date)
}

/**
 * Format an ISO datetime string into the numeric day and month: "15.02" in
 * the uk locale (the order and the separator follow the locale). The alt
 * diary layout's activity card (FE-303) shows it next to the time.
 */
export function formatDayMonth(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  const date = new Date(isoString)
  return dateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    timeZone: timezone,
  }).format(date)
}

/**
 * Format an ISO datetime into the date line of a session card (FE-300):
 * "15.02 • 07:30" in the uk locale (numeric day and month, a bullet, the
 * time; the order, the separators and the clock follow the locale). The
 * design's `DD.MM • HH:MM` on the booking, dashboard and master cards.
 */
export function formatCardDateTime(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  return `${formatDayMonth(isoString, timezone, locale)} • ${formatTime(isoString, timezone, locale)}`
}

/**
 * Format an ISO datetime into the diary feed card date line:
 *   "23 <month> • <Weekday> • 14:35"
 * (day + month, weekday, time -- separated by bullets, matching the design).
 * Used by DiaryFeedCard. Defaults to the user's timezone (the diary is a
 * personal timeline -- "when it happened in my time").
 */
export function formatFeedDateTime(
  isoString: string,
  timezone = 'UTC',
  locale: string = getLocale(),
): string {
  const date = new Date(isoString)
  const dayMonth = dateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    timeZone: timezone,
  }).format(date)
  const weekday = dateTimeFormat(locale, {
    weekday: 'long',
    timeZone: timezone,
  }).format(date)
  const time = dateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(date)
  // Capitalize the weekday (Intl returns it lowercase in the ru locale).
  const weekdayCap = weekday.charAt(0).toUpperCase() + weekday.slice(1)
  return `${dayMonth} • ${weekdayCap} • ${time}`
}

/**
 * Format duration in minutes into a SHORT readable string. Compact so booking
 * card lines like "12:30 · 1 h 30 m" stay on one line. Note the deliberate
 * asymmetry: minutes-only keeps the full minutes word
 * (i18n:common.duration.min), while the combined form uses the short unit
 * (i18n:common.duration.m) (operator spec, batch I).
 *
 * Examples (ru catalog units):
 *   `formatDuration(45)  -> "45 <min>"`      (minutes only, full word)
 *   `formatDuration(60)  -> "1 <hour>"`      (exactly one hour, spelled out)
 *   `formatDuration(90)  -> "1 <h> 30 <m>"`  (hours + minutes, short unit)
 *   `formatDuration(120) -> "2 <h>"`         (exact multi-hour, no plural declension)
 */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} ${t('common.duration.min')}`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (m === 0) return h === 1 ? `1 ${t('common.duration.hour')}` : `${h} ${t('common.duration.h')}`
  return `${h} ${t('common.duration.h')} ${m} ${t('common.duration.m')}`
}

/**
 * Format participants count: "5/20", or the abbreviated participants count
 * (i18n:common.participantsAbbr) when unlimited.
 */
export function formatParticipants(current: number, max: number | null): string {
  if (max === null) return t('common.participantsAbbr', { n: current })
  // No trailing spots word -- the group icon already conveys it; the design
  // shows a bare "N/M" (operator 2026-06-17).
  return `${current}/${max}`
}

/**
 * Check if a practice is full (has max_participants and no spots left).
 */
export function isFull(current: number, max: number | null): boolean {
  if (max === null) return false
  return current >= max
}

/**
 * Whether a one-person session is held by somebody else (FE-453): the lists of
 * sessions to book leave it out until the booking is cancelled. A group
 * practice stays listed when full -- its detail offers the waitlist.
 *
 * @param practice - A feed row.
 * @param viewerId - The signed-in user; a host keeps seeing their own session.
 */
export function isTakenByAnother(
  practice: PracticeResponse,
  viewerId: string | undefined,
): boolean {
  return (
    practice.max_participants === 1 &&
    isFull(practice.current_participants, practice.max_participants) &&
    !practice.is_booked &&
    practice.master_id !== viewerId
  )
}

/**
 * Strip the trailing on-air marker suffix from a practice title (the literal
 * lives in the regex below).
 *
 * Some seeded / manually created practices append the Russian on-air suffix
 * to the title (see seed.py). Live practices already show the live badge
 * (e.g. i18n:user.screens.practiceLive.liveBadge), so the suffix is redundant
 * noise in the title itself. Single source of truth for cleaning it
 * (FormShell check-in/feedback header; dashboard nearest-practice card).
 */
export function cleanPracticeTitle(title: string): string {
  return title.replace(/\s*\(эфир\)\s*$/i, '')
}

/**
 * Format a percentage share for the analytics distribution strips
 * (practice mood / school feedback). The TZ rule (tz-practice-analytics.md):
 * a share strictly between 0 and 1 reads «`<1%`», between 99 and 100 reads
 * «`>99%`», everything else rounds to a whole percent — so a real minority
 * share never renders as a flat 0% and an incomplete distribution never
 * reads as a full 100%.
 */
export function formatPercent(percent: number): string {
  if (percent > 0 && percent < 1) return '<1%'
  if (percent > 99 && percent < 100) return '>99%'
  return `${Math.round(percent)}%`
}

/**
 * A count with the locale's digit grouping, as in `1 208` for 1208 in ru.
 *
 * @param count - the number to show
 * @param locale - defaults to the current UI locale
 */
export function formatCount(count: number, locale: string = getLocale()): string {
  return new Intl.NumberFormat(locale).format(count)
}
