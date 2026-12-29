// =============================================================================
// VELO Frontend -- InstanceValues: the values the admin changes (FE-436)
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import InstanceValues from '@/components/console/settings/InstanceValues.vue'
import { ADMIN_SETTINGS } from '@/components/console/settings/settingFields.testing'
import { ApiResponseError } from '@/api/client'
import { changeAdminSettings, getAdminSettings } from '@/api/adminSettings'
import type { AdminSettings, SettingsChange } from '@/api/types'
import { applyInstanceConfig } from '@/platform/instance'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/api/adminSettings', () => ({
  getAdminSettings: vi.fn(),
  changeAdminSettings: vi.fn(),
}))

let app: App | null = null
let host: HTMLElement | null = null
/** What the server holds: a PATCH writes into it, a GET answers it. */
let stored: AdminSettings

function mount(canManage = true): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(InstanceValues, { canManage })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

function by(testid: string): HTMLElement | null {
  return host?.querySelector<HTMLElement>(`[data-testid="${testid}"]`) ?? null
}

function input(name: string): HTMLInputElement {
  const found = by(`value-${name}`)?.querySelector('input') ?? by(`value-${name}`)
  if (!(found instanceof HTMLInputElement)) throw new Error(`no field ${name}`)
  return found
}

function errorAt(name: string): string {
  const wrapper = input(name).closest('.values__field')
  return wrapper?.querySelector('.v-field-error--open')?.textContent?.trim() ?? ''
}

async function type(name: string, value: string): Promise<void> {
  const el = input(name)
  el.value = value
  el.dispatchEvent(new Event('input'))
  await nextTick()
}

function saveButton(group: string): HTMLButtonElement {
  const found = by(`save-${group}`)
  if (!(found instanceof HTMLButtonElement)) throw new Error(`no save of ${group}`)
  return found
}

async function save(group: string): Promise<void> {
  saveButton(group).click()
  await vi.advanceTimersByTimeAsync(0)
}

async function loaded(): Promise<void> {
  await vi.waitFor(() => expect(by('values-money')).not.toBeNull())
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  applyInstanceConfig({ currency: 'eur', options: { payments: 'true' } })
  stored = structuredClone(ADMIN_SETTINGS)
  toast.error.mockClear()
  toast.success.mockClear()
  vi.mocked(getAdminSettings)
    .mockReset()
    .mockImplementation(() => Promise.resolve(structuredClone(stored)))
  vi.mocked(changeAdminSettings)
    .mockReset()
    .mockImplementation((change: SettingsChange) => {
      stored = { ...stored, ...change } as AdminSettings
      return Promise.resolve(structuredClone(stored))
    })
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  applyInstanceConfig(null)
  vi.useRealTimers()
})

describe('InstanceValues', () => {
  it('shows every value, money in currency units and seconds in words', async () => {
    mount()
    await loaded()

    expect(input('min_withdrawal_cents').value).toBe('50')
    expect(input('promo_allowed_discounts').value).toBe('5, 25, 50, 75, 100')
    expect(by('span-prompt_feedback_expiry_seconds')?.textContent).toContain('3 дн')
    expect(by('value-support_language')?.querySelector('select')?.value).toBe('ru')
    // Nothing typed yet: nothing to save.
    expect(saveButton('money').disabled).toBe(true)
  })

  it('sends only what changed, once, and shows the answer', async () => {
    mount()
    await loaded()

    await type('min_withdrawal_cents', '75,50')
    await type('cancellation_deadline_hours', '12')
    saveButton('money').click()
    await save('money')

    expect(changeAdminSettings).toHaveBeenCalledTimes(1)
    expect(changeAdminSettings).toHaveBeenCalledWith({
      min_withdrawal_cents: 7550,
      cancellation_deadline_hours: 12,
    })
    expect(input('min_withdrawal_cents').value).toBe('75.50')
    expect(toast.success).toHaveBeenCalledWith('Значения сохранены')
    expect(saveButton('money').disabled).toBe(true)
  })

  it('writes the bound of a 422 at the field it names and keeps what was typed', async () => {
    const refusal = new ApiResponseError(422, 'x', 'validation_error', [
      {
        loc: ['body', 'session_ttl_days'],
        msg: 'x',
        type: 'less_than_equal',
        ctx: { le: 365 },
      } as never,
    ])
    vi.mocked(changeAdminSettings).mockRejectedValue(refusal)
    mount()
    await loaded()

    await type('session_ttl_days', '900')
    await save('access')

    await vi.waitFor(() => expect(errorAt('session_ttl_days')).toBe('Не больше 365'))
    expect(input('session_ttl_days').value).toBe('900')
    expect(toast.error).not.toHaveBeenCalled()

    await type('session_ttl_days', '90')
    expect(errorAt('session_ttl_days')).toBe('')
  })

  it('writes a pair out of order at both fields', async () => {
    const refusal = new ApiResponseError(422, 'min (600) must be <= max (480)', 'validation_error')
    refusal.extra = { names: ['practice_min_duration_minutes', 'practice_max_duration_minutes'] }
    vi.mocked(changeAdminSettings).mockRejectedValue(refusal)
    mount()
    await loaded()

    await type('practice_min_duration_minutes', '600')
    await save('practices')

    await vi.waitFor(() =>
      expect(errorAt('practice_min_duration_minutes')).toContain('Практика не длиннее'),
    )
    expect(errorAt('practice_max_duration_minutes')).toContain('Практика не короче')
  })

  it('refuses what cannot be sent without asking the server', async () => {
    mount()
    await loaded()

    await type('checkin_window_hours', '')
    await save('diary')

    expect(errorAt('checkin_window_hours')).toBe('Введите целое число')
    expect(changeAdminSettings).not.toHaveBeenCalled()
  })

  // FE-550: what a number or an amount cannot hold does not get into it.
  it('keeps everything but digits out of a whole number', async () => {
    mount()
    await loaded()
    const held = input('checkin_window_hours').value

    for (const refused of ['1.5', '1e3', '-2', 'ten']) {
      await type('checkin_window_hours', refused)
      expect(input('checkin_window_hours').value).toBe(held)
    }
    expect(saveButton('diary').disabled).toBe(true)
  })

  it('keeps a minus and letters out of an amount, and leaves a comma', async () => {
    mount()
    await loaded()

    for (const refused of ['-5', '1e3', 'ten']) {
      await type('min_withdrawal_cents', refused)
      expect(input('min_withdrawal_cents').value).toBe('50')
    }
    await type('min_withdrawal_cents', '60,5')
    expect(input('min_withdrawal_cents').value).toBe('60,5')
  })

  it('leaves a list of percents as typed', async () => {
    mount()
    await loaded()

    await type('promo_allowed_discounts', '5; 10')

    expect(input('promo_allowed_discounts').value).toBe('5; 10')
  })

  it('keeps the reason of the server through a refused key', async () => {
    vi.mocked(changeAdminSettings).mockRejectedValue(
      new ApiResponseError(422, 'x', 'validation_error', [
        {
          loc: ['body', 'session_ttl_days'],
          msg: 'x',
          type: 'less_than_equal',
          ctx: { le: 365 },
        } as never,
      ]),
    )
    mount()
    await loaded()
    await type('session_ttl_days', '900')
    await save('access')
    await vi.waitFor(() => expect(errorAt('session_ttl_days')).toBe('Не больше 365'))

    await type('session_ttl_days', '900-')

    expect(errorAt('session_ttl_days')).toBe('Не больше 365')
  })

  it('says as a whole a failure that names no field', async () => {
    vi.mocked(changeAdminSettings).mockRejectedValue(new ApiResponseError(500, 'x', 'boom'))
    mount()
    await loaded()

    await type('checkin_window_hours', '12')
    await save('diary')

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не получилось сохранить'))
    expect(input('checkin_window_hours').value).toBe('12')
  })

  it('follows a background refetch in the fields nobody typed in', async () => {
    mount()
    await loaded()
    await type('feedback_window_hours', '10')

    stored = { ...stored, feedback_window_hours: 48, checkin_window_hours: 6 }
    vi.setSystemTime(Date.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.waitFor(() => expect(input('checkin_window_hours').value).toBe('6'))
    expect(input('feedback_window_hours').value).toBe('10')
  })

  it("does not send a field put back to what it was, so another admin's edit stays", async () => {
    mount()
    await loaded()
    // Put back before the other admin's change arrives.
    await type('checkin_window_hours', '12')
    await type('checkin_window_hours', '24')
    // Put back after it.
    await type('feedback_window_hours', '10')

    stored = { ...stored, checkin_window_hours: 6, feedback_window_hours: 48 }
    vi.setSystemTime(Date.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(input('checkin_window_hours').value).toBe('6'))

    await type('feedback_window_hours', '72')
    expect(saveButton('diary').disabled).toBe(true)

    await type('prompt_feedback_delay_seconds', '7200')
    await save('diary')

    expect(changeAdminSettings).toHaveBeenCalledWith({ prompt_feedback_delay_seconds: 7200 })
    expect(input('feedback_window_hours').value).toBe('48')
  })

  it("shows today's value in a field put back and left", async () => {
    mount()
    await loaded()
    await type('feedback_window_hours', '10')
    stored = { ...stored, feedback_window_hours: 48, checkin_window_hours: 6 }
    vi.setSystemTime(Date.now() + 10_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(input('checkin_window_hours').value).toBe('6'))

    await type('feedback_window_hours', '72')
    expect(input('feedback_window_hours').value).toBe('72')
    input('feedback_window_hours').dispatchEvent(new Event('blur'))
    await nextTick()

    expect(input('feedback_window_hours').value).toBe('48')
  })

  it('offers a retry when the values did not load', async () => {
    vi.mocked(getAdminSettings).mockRejectedValueOnce(new Error('offline'))
    mount()

    await vi.waitFor(() => expect(by('values-error')).not.toBeNull())
    by('values-error')?.querySelector('button')?.click()

    await loaded()
  })

  it('gives a role that only views the values, with no controls', async () => {
    mount(false)
    await loaded()

    expect(host?.querySelector('input, select, button')).toBeNull()
    expect(by('value-min_withdrawal_cents')?.textContent).toContain('50 €')
    expect(by('value-support_language')?.textContent).toContain('Русский')
  })

  it('turns a yes/no value on and off with a switch, saved with its card (BE-397)', async () => {
    mount()
    await loaded()
    const flag = (): HTMLElement => {
      const found = by('value-master_sees_client_email')
      if (!found) throw new Error('no switch')
      return found
    }

    expect(flag().getAttribute('role')).toBe('switch')
    expect(flag().getAttribute('aria-checked')).toBe('false')
    // On and back off before a save: nothing to send.
    flag().click()
    await nextTick()
    flag().click()
    await nextTick()
    expect(saveButton('practices').disabled).toBe(true)

    flag().click()
    await nextTick()
    expect(flag().getAttribute('aria-checked')).toBe('true')
    await save('practices')
    expect(changeAdminSettings).toHaveBeenLastCalledWith({ master_sees_client_email: true })
    expect(stored.master_sees_client_email).toBe(true)

    flag().click()
    await nextTick()
    await save('practices')
    expect(changeAdminSettings).toHaveBeenLastCalledWith({ master_sees_client_email: false })
    expect(changeAdminSettings).toHaveBeenCalledTimes(2)
    expect(flag().getAttribute('aria-checked')).toBe('false')
  })

  it('shows a yes/no value to a role that only views it in words', async () => {
    stored = { ...stored, master_sees_client_email: true }
    mount(false)
    await loaded()

    expect(by('value-master_sees_client_email')?.textContent).toContain('Включена')
  })

  it('leaves out the money rules of an instance without payments', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    mount()
    await loaded()

    expect(by('value-cancellation_deadline_hours')).not.toBeNull()
    expect(by('value-min_withdrawal_cents')).toBeNull()
    expect(by('value-package_max_sessions')).toBeNull()
  })
})
