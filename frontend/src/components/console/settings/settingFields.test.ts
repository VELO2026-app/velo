// =============================================================================
// VELO Frontend -- the instance's values: fields, the PATCH body, 422 (FE-436)
// =============================================================================

import { afterEach, describe, expect, it } from 'vitest'
import { ApiResponseError } from '@/api/client'
import {
  SETTING_GROUPS,
  serverErrors,
  settingChanged,
  settingGroups,
  settingsChange,
  settingText,
  spanText,
  type SettingField,
  type SettingName,
} from '@/components/console/settings/settingFields'
import { ADMIN_SETTINGS } from '@/components/console/settings/settingFields.testing'
import { applyInstanceConfig } from '@/platform/instance'

afterEach(() => applyInstanceConfig(null))

const ALL = SETTING_GROUPS.flatMap((group) => group.fields)

function field(name: SettingName): SettingField {
  const found = ALL.find((f) => f.name === name)
  if (!found) throw new Error(`no field ${name}`)
  return found
}

/** The form as it stands on the stored values, with what was typed over it. */
function typed(over: Partial<Record<SettingName, string>>) {
  return (name: SettingName): string => over[name] ?? settingText(field(name), ADMIN_SETTINGS)
}

describe('settingGroups', () => {
  it('has a field for every value of the settings, once', () => {
    // Every value had a field here until BE-372 added meeting_platform_start:
    // the GET shows it, its change has a route of its own (PUT
    // /admin/settings/meeting-platform, which can move the scheduled
    // practices too), and its row is FE-448's -- not a field of this form.
    const ownRoute = ['meeting_platform_start']
    expect(ALL.map((f) => f.name).sort()).toEqual(
      Object.keys(ADMIN_SETTINGS)
        .filter((name) => !ownRoute.includes(name))
        .sort(),
    )
    expect(Object.keys(ADMIN_SETTINGS)).toEqual(expect.arrayContaining(ownRoute))
  })

  it('leaves out the money rules of an instance without payments', () => {
    const names = settingGroups(false).flatMap((group) => group.fields.map((f) => f.name))
    expect(ALL.map((f) => f.name).filter((name) => !names.includes(name))).toEqual([
      'platform_share_percent',
      'min_withdrawal_cents',
      'withdrawal_fee_cents',
      'promo_allowed_discounts',
      'package_max_sessions',
    ])
    // The deadline of a free cancellation judges bookings without money too.
    expect(names).toContain('cancellation_deadline_hours')
  })
})

describe('the text of a field', () => {
  it('writes money in the currency units and a list with commas', () => {
    expect(settingText(field('min_withdrawal_cents'), ADMIN_SETTINGS)).toBe('50')
    expect(settingText(field('withdrawal_fee_cents'), ADMIN_SETTINGS)).toBe('2')
    expect(settingText(field('promo_allowed_discounts'), ADMIN_SETTINGS)).toBe('5, 25, 50, 75, 100')
  })

  it('counts another way of writing the stored value as no change', () => {
    expect(settingChanged(field('min_withdrawal_cents'), '50,00', ADMIN_SETTINGS)).toBe(false)
    expect(settingChanged(field('session_ttl_days'), ' 30 ', ADMIN_SETTINGS)).toBe(false)
    const discounts = field('promo_allowed_discounts')
    expect(settingChanged(discounts, '100 75 50 25 5', ADMIN_SETTINGS)).toBe(false)
    expect(settingChanged(discounts, '5, 25', ADMIN_SETTINGS)).toBe(true)
    // What cannot be sent is a change too: the save says what is wrong with it.
    expect(settingChanged(field('session_ttl_days'), '', ADMIN_SETTINGS)).toBe(true)
  })

  it('reads seconds in words', () => {
    expect(spanText('259200')).toBe('3 дн')
    expect(spanText('5400')).toBe('1 ч 30 мин')
    expect(spanText('59')).toBe('')
    expect(spanText('1.5')).toBe('')
  })
})

describe('settingsChange', () => {
  it('sends only what differs, money in cents', () => {
    const { change, errors } = settingsChange(
      ALL,
      typed({
        min_withdrawal_cents: '60,50',
        promo_allowed_discounts: '30; 10',
        support_language: 'en',
        session_ttl_days: '30',
      }),
      ADMIN_SETTINGS,
    )
    expect(errors).toEqual({})
    expect(change).toEqual({
      min_withdrawal_cents: 6050,
      promo_allowed_discounts: [30, 10],
      support_language: 'en',
    })
  })

  it('says at the field what cannot be sent', () => {
    const { change, errors } = settingsChange(
      ALL,
      typed({
        session_ttl_days: '1.5',
        withdrawal_fee_cents: 'abc',
        promo_allowed_discounts: ' ',
      }),
      ADMIN_SETTINGS,
    )
    expect(change).toEqual({})
    expect(errors).toEqual({
      session_ttl_days: 'Введите целое число',
      withdrawal_fee_cents: 'Введите сумму, например 50 или 2,50',
      promo_allowed_discounts: 'Перечислите проценты через запятую, например 5, 25, 50',
    })
  })
})

// The shapes are the ones of backend admin/settings: a VeloError names the
// values in `extra.names`, a pydantic 422 carries the bound in `ctx`.
describe('serverErrors', () => {
  function refusal(
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
    validation?: unknown[],
  ): ApiResponseError {
    const error = new ApiResponseError(422, message, code, validation as never)
    error.extra = extra
    return error
  }

  it('writes a bound at its field, money in the currency of the instance', () => {
    applyInstanceConfig({ currency: 'eur' })
    const error = refusal('validation_error', 'x', {}, [
      { loc: ['body', 'session_ttl_days'], type: 'less_than_equal', ctx: { le: 365 } },
      { loc: ['body', 'min_withdrawal_cents'], type: 'greater_than_equal', ctx: { ge: 100 } },
      {
        loc: ['body', 'promo_allowed_discounts', 0],
        type: 'greater_than_equal',
        ctx: { ge: 1 },
      },
      { loc: ['body', 'mcp_read_calls_per_minute'], type: 'int_type' },
    ])
    expect(serverErrors(error)).toEqual({
      session_ttl_days: 'Не больше 365',
      min_withdrawal_cents: 'Не меньше 1 €',
      promo_allowed_discounts: 'Не меньше 1',
      mcp_read_calls_per_minute: 'Сервер не принял это значение',
    })
  })

  it('names the other value of a pair at both fields', () => {
    const strict = refusal('validation_error', 'withdrawal_fee_cents (9) must be < min (5)', {
      names: ['withdrawal_fee_cents', 'min_withdrawal_cents'],
    })
    expect(serverErrors(strict)).toEqual({
      withdrawal_fee_cents: 'Должно быть меньше, чем «Минимальная сумма вывода»',
      min_withdrawal_cents: 'Должно быть больше, чем «Комиссия за вывод»',
    })
    const orEqual = refusal('validation_error', 'min (90) must be <= max (60)', {
      names: ['practice_min_duration_minutes', 'practice_max_duration_minutes'],
    })
    expect(serverErrors(orEqual)).toEqual({
      practice_min_duration_minutes: 'Не может быть больше, чем «Практика не длиннее»',
      practice_max_duration_minutes: 'Не может быть меньше, чем «Практика не короче»',
    })
  })

  it('tells a discount named twice and an unknown language', () => {
    expect(
      serverErrors(refusal('validation_error', 'x', { names: ['promo_allowed_discounts'] })),
    ).toEqual({ promo_allowed_discounts: 'Скидка названа дважды' })
    expect(serverErrors(refusal('validation_error', 'x', { names: ['support_language'] }))).toEqual(
      {
        support_language: 'Этот язык не поддерживается',
      },
    )
  })

  it('tells a single named value of another kind as refused, not as a repeat', () => {
    expect(serverErrors(refusal('validation_error', 'x', { names: ['session_ttl_days'] }))).toEqual(
      { session_ttl_days: 'Сервер не принял это значение' },
    )
  })

  it("names the schools that a platform's share does not leave room for", () => {
    const error = refusal('share_over_100', 'x', {
      schools: [
        { school_id: 's1', name: 'Север', share_percent: 80 },
        { school_id: 's2', name: 'Юг', share_percent: 75 },
      ],
    })
    expect(serverErrors(error)).toEqual({
      platform_share_percent:
        'Вместе с долей школы получается больше 100 %: Север (80 %), Юг (75 %)',
    })
  })

  it('names no field for another failure', () => {
    expect(serverErrors(new ApiResponseError(500, 'boom', 'internal_error'))).toEqual({})
    expect(serverErrors(refusal('validation_error', 'Nothing to change'))).toEqual({})
  })
})
