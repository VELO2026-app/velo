// =============================================================================
// VELO Frontend -- useLateChange Tests (FE-385)
// =============================================================================
//
// When the word "agreed with the client" is asked for, and what the request
// then carries. The rule itself is the server's (practices/late_changes.py);
// here is the forecast by the settings, and the server's refusal that outvotes it.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { ApiResponseError } from '@/api/client'
import { useLateChange } from '@/composables/useLateChange'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'

vi.mock('@/composables/queries/appSettings', async () => {
  const { computed } = await import('vue')
  const { appSettings } = await import('@/utils/appSettings')
  return { useAppSettings: () => computed(() => appSettings()) }
})

const IN_10_HOURS = '2026-07-20T22:00:00Z'
const IN_24_HOURS = '2026-07-21T12:00:00Z'
const IN_24_HOURS_AND_A_SECOND = '2026-07-21T12:00:01Z'
const IN_2_DAYS = '2026-07-22T12:00:00Z'

function rule(on: boolean, hours = 24): void {
  applyAppSettings({
    ...APP_SETTINGS_START,
    late_master_change_requires_reason: on,
    cancellation_deadline_hours: hours,
  })
}

function refusal(code: string, extra: Record<string, unknown> = {}): ApiResponseError {
  const e = new ApiResponseError(409, 'refused', code)
  e.extra = extra
  return e
}

beforeEach(() => {
  vi.setSystemTime(new Date('2026-07-20T12:00:00Z'))
  rule(true)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useLateChange', () => {
  it.each([
    ['10 hours before the start', 1, [IN_10_HOURS], true],
    ['at the deadline to the second', 1, [IN_24_HOURS], true],
    ['a second before the deadline', 1, [IN_24_HOURS_AND_A_SECOND], false],
    ['a practice that is on', 1, ['2026-07-20T11:30:00Z'], true],
    ['nobody booked', 0, [IN_10_HOURS], false],
    ['a far start moved near', 1, [IN_2_DAYS, IN_10_HOURS], true],
    ['a near start moved far', 1, [IN_10_HOURS, IN_2_DAYS], true],
    ['a far start moved far', 1, [IN_2_DAYS, '2026-07-25T12:00:00Z'], false],
  ] as const)('%s', (_name, participants, starts, asked) => {
    const late = useLateChange()
    expect(late.ask(participants, starts)).toBe(asked)
    expect(late.hours.value).toBe(asked ? 24 : null)
    expect(late.ready.value).toBe(!asked)
  })

  it('takes the deadline from the settings, not 24', () => {
    rule(true, 48)
    const late = useLateChange()
    expect(late.ask(1, [IN_2_DAYS])).toBe(true)
    expect(late.hours.value).toBe(48)
  })

  it('asks nothing where the rule is off', () => {
    rule(false)
    const late = useLateChange()
    expect(late.ask(3, [IN_10_HOURS])).toBe(false)
    expect(late.ready.value).toBe(true)
    expect(late.confirmation.value).toBeUndefined()
  })

  it('is ready only with both answers, and sends the reason trimmed', () => {
    const late = useLateChange()
    late.ask(1, [IN_10_HOURS])

    late.setReason('  Заболел  ')
    expect(late.ready.value).toBe(false)
    late.setAgreed(true)
    expect(late.ready.value).toBe(true)
    expect(late.confirmation.value).toEqual({ agreed_with_client: true, reason: 'Заболел' })

    late.setReason('   ')
    expect(late.ready.value).toBe(false)
    expect(late.confirmation.value).toBeUndefined()
  })

  it('forgets the answers of the action before', () => {
    const late = useLateChange()
    late.ask(1, [IN_10_HOURS])
    late.setAgreed(true)
    late.setReason('Заболел')

    late.ask(1, [IN_10_HOURS])
    expect(late.agreed.value).toBe(false)
    expect(late.reason.value).toBe('')
  })

  it("the server's refusal asks what the screen did not foresee, by the server's deadline", () => {
    const late = useLateChange()
    late.ask(0, [IN_10_HOURS])

    expect(late.demanded(refusal('late_change_needs_reason', { deadline_hours: 36 }))).toBe(true)
    expect(late.hours.value).toBe(36)
    expect(late.ready.value).toBe(false)
  })

  it("a refusal that names no deadline is asked by the settings' one", () => {
    rule(true, 48)
    const late = useLateChange()

    expect(late.demanded(refusal('late_change_needs_reason'))).toBe(true)
    expect(late.hours.value).toBe(48)
  })

  it('asks nobody once the screen is left: the refusal is a failure like any other', () => {
    const screen = effectScope()
    const late = screen.run(() => useLateChange())
    if (!late) throw new Error('the scope did not run')
    screen.stop()

    expect(late.demanded(refusal('late_change_needs_reason', { deadline_hours: 36 }))).toBe(false)
  })

  it('leaves any other failure to the screen', () => {
    const late = useLateChange()
    expect(late.demanded(refusal('conflict'))).toBe(false)
    expect(late.demanded(new TypeError('offline'))).toBe(false)
    expect(late.hours.value).toBeNull()
  })
})
