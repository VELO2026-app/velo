// =============================================================================
// VELO Frontend -- the values of the instance the admin changes (FE-436)
// =============================================================================
//
// The fields of `GET/PATCH /api/v1/admin/settings` (BE-360, BE-307, BE-397) as the
// settings screen shows them: how they are grouped, how a value is written
// into its field and read back, and where the server's refusal belongs.
//
// The bounds are the server's: nothing here repeats them. A field only checks
// that what is typed can be sent at all (a whole number, an amount, a list of
// percents); the answer of a 422 names the field and the bound.
// =============================================================================

import type { ApiResponseError } from '@/api/client'
import type { AdminSettings, SettingsChange } from '@/api/types'
import { t } from '@/locales'
import { INSTANCE } from '@/platform/instance'
import { currencySign } from '@/utils/currency'
import { amountText, parseAmount } from '@/utils/priceInput'

export type SettingName = keyof AdminSettings

/** How a value is typed and sent; a flag is a switch (BE-397). */
export type SettingKind = 'int' | 'money' | 'discounts' | 'language' | 'flag'

/** The unit written after a field. */
export type SettingUnit = 'percent' | 'hours' | 'minutes' | 'seconds' | 'days'

export interface SettingField {
  name: SettingName
  kind: SettingKind
  unit?: SettingUnit
  /** Acts only while the instance takes payments: the server closes what reads it otherwise. */
  payments?: boolean
  /** Has a line of explanation under the field. */
  hint?: boolean
}

export type SettingGroupKey =
  'money' | 'practices' | 'dayParts' | 'diary' | 'access' | 'assistants' | 'support'

export interface SettingGroup {
  key: SettingGroupKey
  fields: readonly SettingField[]
}

export const SETTING_GROUPS: readonly SettingGroup[] = [
  {
    key: 'money',
    fields: [
      { name: 'platform_share_percent', kind: 'int', unit: 'percent', payments: true },
      { name: 'cancellation_deadline_hours', kind: 'int', unit: 'hours', hint: true },
      { name: 'min_withdrawal_cents', kind: 'money', payments: true },
      { name: 'withdrawal_fee_cents', kind: 'money', payments: true },
      { name: 'promo_allowed_discounts', kind: 'discounts', payments: true, hint: true },
      { name: 'package_max_sessions', kind: 'int', payments: true },
    ],
  },
  {
    key: 'practices',
    fields: [
      { name: 'practice_min_duration_minutes', kind: 'int', unit: 'minutes' },
      { name: 'practice_max_duration_minutes', kind: 'int', unit: 'minutes' },
      { name: 'practice_max_participants_limit', kind: 'int' },
      { name: 'practice_series_max_occurrences', kind: 'int' },
      { name: 'practice_duration_long_min_minutes', kind: 'int', unit: 'minutes', hint: true },
      { name: 'practice_autofinalize_buffer_minutes', kind: 'int', unit: 'minutes', hint: true },
      { name: 'master_sees_client_email', kind: 'flag', hint: true },
      { name: 'master_topics_enabled', kind: 'flag', hint: true },
      { name: 'master_gender_enabled', kind: 'flag', hint: true },
      { name: 'master_sees_client_request', kind: 'flag', hint: true },
      // BE-338: their labels are the brand packages' own (texts/ui).
      { name: 'education_document_required', kind: 'flag' },
      { name: 'education_documents_public', kind: 'flag' },
      // BE-319, BE-374: the brand packages' own labels too.
      { name: 'late_master_change_requires_reason', kind: 'flag' },
      { name: 'closed_practice_reveals_master', kind: 'flag' },
    ],
  },
  {
    key: 'dayParts',
    fields: [
      { name: 'practice_time_night_start_hour', kind: 'int' },
      { name: 'practice_time_morning_start_hour', kind: 'int' },
      { name: 'practice_time_day_start_hour', kind: 'int' },
      { name: 'practice_time_evening_start_hour', kind: 'int' },
    ],
  },
  {
    key: 'diary',
    fields: [
      { name: 'checkin_window_hours', kind: 'int', unit: 'hours', hint: true },
      { name: 'feedback_window_hours', kind: 'int', unit: 'hours' },
      { name: 'prompt_feedback_delay_seconds', kind: 'int', unit: 'seconds' },
      { name: 'prompt_feedback_expiry_seconds', kind: 'int', unit: 'seconds' },
    ],
  },
  {
    key: 'access',
    fields: [
      { name: 'session_ttl_days', kind: 'int', unit: 'days' },
      { name: 'master_invite_ttl_seconds', kind: 'int', unit: 'seconds' },
      { name: 'mcp_tokens_max_active_per_user', kind: 'int' },
    ],
  },
  {
    key: 'assistants',
    fields: [
      { name: 'mcp_read_calls_per_minute', kind: 'int' },
      { name: 'mcp_action_calls_per_hour', kind: 'int' },
      { name: 'mcp_diary_writes_per_hour', kind: 'int' },
      { name: 'transcription_daily_limit', kind: 'int' },
      { name: 'support_translation_daily_limit', kind: 'int' },
      { name: 'bio_translation_daily_versions', kind: 'int' },
    ],
  },
  { key: 'support', fields: [{ name: 'support_language', kind: 'language', hint: true }] },
]

/** The groups of an instance: without payments their money rules are left out. */
export function settingGroups(payments: boolean): readonly SettingGroup[] {
  if (payments) return SETTING_GROUPS
  return SETTING_GROUPS.map((group) => ({
    key: group.key,
    fields: group.fields.filter((field) => !field.payments),
  })).filter((group) => group.fields.length > 0)
}

/** A value as its field writes it. */
export function settingText(field: SettingField, values: AdminSettings): string {
  const value = values[field.name]
  if (Array.isArray(value)) return value.join(', ')
  if (field.kind === 'money') return amountText(Number(value))
  return String(value)
}

type SettingValue = number | number[] | string | boolean

/** What a field sends for what is typed, or null when it cannot be sent. */
function parseSetting(kind: SettingKind, text: string): SettingValue | null {
  const value = text.trim()
  if (kind === 'language') return value || null
  if (kind === 'flag') return value === 'true' ? true : value === 'false' ? false : null
  if (kind === 'money') return parseAmount(value)
  if (kind === 'int') return /^\d{1,10}$/.test(value) ? Number(value) : null
  const parts = value.split(/[,;\s]+/).filter(Boolean)
  if (parts.length === 0 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null
  return parts.map(Number)
}

/** Whether a parsed value is the stored one (the server keeps discounts sorted). */
function isStored(value: SettingValue, stored: SettingValue): boolean {
  if (!Array.isArray(value)) return value === stored
  const sorted = [...value].sort((a, b) => a - b)
  return (
    Array.isArray(stored) &&
    sorted.length === stored.length &&
    sorted.every((n, i) => n === stored[i])
  )
}

/** Whether two texts of a field say the same value ("5,00" and "5" do). */
export function sameSetting(kind: SettingKind, a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true
  const first = parseSetting(kind, a)
  const second = parseSetting(kind, b)
  return first !== null && second !== null && isStored(first, second)
}

/** Whether the field holds something else than the stored value. */
export function settingChanged(field: SettingField, text: string, values: AdminSettings): boolean {
  if (text.trim() === settingText(field, values)) return false
  const value = parseSetting(field.kind, text)
  return value === null || !isStored(value, values[field.name])
}

export type SettingErrors = Partial<Record<SettingName, string>>

function badText(kind: SettingKind): string {
  if (kind === 'money') return t('console.settings.values.error.amount')
  if (kind === 'discounts') return t('console.settings.values.error.discounts')
  return t('console.settings.values.error.number')
}

/**
 * The PATCH body for the fields of a form, and what keeps it from being sent.
 * A field with the stored value is left out.
 */
export function settingsChange(
  fields: readonly SettingField[],
  textOf: (name: SettingName) => string,
  values: AdminSettings,
): { change: SettingsChange; errors: SettingErrors } {
  const change: Partial<Record<SettingName, SettingValue>> = {}
  const errors: SettingErrors = {}
  for (const field of fields) {
    const value = parseSetting(field.kind, textOf(field.name))
    if (value === null) errors[field.name] = badText(field.kind)
    else if (!isStored(value, values[field.name])) change[field.name] = value
  }
  return { change: change as SettingsChange, errors }
}

/** The unit written after a field: the money's sign, a word, or nothing. */
export function settingSuffix(field: SettingField): string {
  if (field.kind === 'money') return currencySign(INSTANCE.currency)
  return field.unit ? t(`console.settings.values.unit.${field.unit}`) : ''
}

const SPAN_UNITS: readonly (readonly [SettingUnit, number])[] = [
  ['days', 86_400],
  ['hours', 3_600],
  ['minutes', 60],
  ['seconds', 1],
]

/**
 * A number of seconds in words ("3 d", "1 h 30 min"), for a field typed in
 * seconds; '' under a minute or for text that is no whole number.
 */
export function spanText(text: string): string {
  const value = parseSetting('int', text)
  if (typeof value !== 'number' || value < 60) return ''
  const parts: string[] = []
  let rest = value
  for (const [unit, size] of SPAN_UNITS) {
    const n = Math.floor(rest / size)
    rest -= n * size
    if (n > 0) parts.push(`${n} ${t(`console.settings.values.unit.${unit}`)}`)
  }
  return parts.join(' ')
}

/** The label of a field (the currency sign stands after a money field, not in it). */
export function settingLabel(name: SettingName): string {
  return t(`console.settings.values.field.${name}.label`)
}

function fieldOf(name: unknown): SettingField | undefined {
  return SETTING_GROUPS.flatMap((group) => group.fields).find((field) => field.name === name)
}

/** A bound of a 422 as the admin reads it: money in the instance's currency, not in cents. */
function bound(field: SettingField, n: number): string {
  if (field.kind !== 'money') return String(n)
  return `${amountText(n)} ${currencySign(INSTANCE.currency)}`
}

/** One pydantic entry of a 422 (`ctx` carries the bound it broke). */
interface Entry {
  loc: (string | number)[]
  type: string
  ctx?: Record<string, unknown>
}

function entryText(field: SettingField, entry: Entry): string {
  const ctx = entry.ctx ?? {}
  if (entry.type === 'greater_than_equal') {
    return t('console.settings.values.error.atLeast', { n: bound(field, Number(ctx.ge)) })
  }
  if (entry.type === 'less_than_equal') {
    return t('console.settings.values.error.atMost', { n: bound(field, Number(ctx.le)) })
  }
  if (entry.type === 'too_short' || entry.type === 'too_long') {
    return t('console.settings.values.error.discountCount')
  }
  return t('console.settings.values.error.refused')
}

/** A pair of values out of order: the reason at both, each naming the other. */
function pairErrors(lower: SettingName, higher: SettingName, orEqual: boolean): SettingErrors {
  const key = orEqual ? 'OrEqual' : ''
  return {
    [lower]: t(`console.settings.values.error.below${key}`, { other: settingLabel(higher) }),
    [higher]: t(`console.settings.values.error.above${key}`, { other: settingLabel(lower) }),
  }
}

/** A refusal that names one value: what the server checks of it beyond its bounds. */
function oneNameText(field: SettingField): string {
  if (field.kind === 'language') return t('console.settings.values.error.language')
  if (field.name === 'promo_allowed_discounts') {
    return t('console.settings.values.error.duplicate')
  }
  return t('console.settings.values.error.refused')
}

interface SchoolOver {
  name: string
  share_percent: number
}

/**
 * Where a refusal of the PATCH belongs: the reason by field, empty when the
 * refusal names none (the screen tells it as a whole).
 */
export function serverErrors(error: ApiResponseError): SettingErrors {
  if (error.status !== 422) return {}

  if (error.code === 'share_over_100') {
    const schools = (error.extra.schools ?? []) as SchoolOver[]
    const list = schools.map((s) => `${s.name} (${s.share_percent} %)`).join(', ')
    return {
      platform_share_percent: t('console.settings.values.error.shareOver', { schools: list }),
    }
  }

  const names = Array.isArray(error.extra.names)
    ? (error.extra.names as unknown[]).map(fieldOf).filter((f) => f !== undefined)
    : []
  const [first, second] = names
  if (first && second) {
    // The server's message is "a (1) <= b (2) ...": the sign says whether equal is allowed.
    return pairErrors(first.name, second.name, error.detail.includes(' <= '))
  }
  if (first) return { [first.name]: oneNameText(first) }

  const errors: SettingErrors = {}
  for (const entry of (error.validation ?? []) as Entry[]) {
    const field = fieldOf(entry.loc[1])
    if (field) errors[field.name] ??= entryText(field, entry)
  }
  return errors
}
