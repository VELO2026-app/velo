// =============================================================================
// VELO Frontend -- SecurityPasswordBlock (FE-281): set and change the password
// =============================================================================
//
// The password belongs to a confirmed address: no address, no button. The
// first password is PUT; a change sends the current one with the new one, and
// the backend closes every other session. The real auth store and the real
// api/users wrappers; only the client is a stand-in.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { defineComponent, h } from 'vue'
import SecurityPasswordBlock from './SecurityPasswordBlock.vue'
import { accountUser } from './security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { api, ApiResponseError } from '@/api/client'
import * as sessionsApi from '@/api/sessions'
import { coladaOptions } from '@/composables/queries/setup'
import { useSessions } from '@/composables/queries/sessions'
import type { SessionItem } from '@/api/types'

vi.mock('@/api/sessions')

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    },
  }
})

const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: toastInfo, error: vi.fn(), success: vi.fn() }),
}))

const SET = '/api/v1/users/me/password'
const CHANGE = '/api/v1/users/me/password/change'
const ME = '/api/v1/users/me'
const ADDRESS = 'anna@example.test'
const OLD = 'old long secret'
const NEW = 'new long secret'

let wrapper: VueWrapper | null = null
let pinia: Pinia

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.put).mockReset()
  vi.mocked(sessionsApi.listSessions).mockReset().mockResolvedValue([])
  toastInfo.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

function mountBlock(
  user = accountUser({ email: ADDRESS }),
  component: typeof SecurityPasswordBlock | typeof WithSessions = SecurityPasswordBlock,
): VueWrapper {
  const auth = useAuthStore()
  auth.token = 'token'
  auth.user = user
  wrapper = mount(component, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
  return wrapper
}

/** The block with a reader of the sessions list beside it, as the security screen has it. */
const WithSessions = defineComponent({
  setup() {
    const { sessions } = useSessions()
    return () =>
      h('div', [
        h(SecurityPasswordBlock),
        h('p', { 'data-testid': 'session-count' }, sessions.value.length),
      ])
  },
})
const HERE: SessionItem = {
  id: 'here',
  method: 'password',
  client: null,
  created_at: '2026-11-30T09:00:00Z',
  last_seen_at: '2026-11-30T12:30:00Z',
  current: true,
}
const PHONE: SessionItem = { ...HERE, id: 'phone', current: false }

function refusal(status: number, code: string) {
  return new ApiResponseError(status, 'detail', code)
}

const buttons = (w: VueWrapper) => w.findAll('button')
function buttonNamed(w: VueWrapper, text: string) {
  const found = buttons(w).find((b) => b.text() === text)
  if (!found)
    throw new Error(
      `no button "${text}" among: ${buttons(w)
        .map((b) => b.text())
        .join(', ')}`,
    )
  return found
}
const passwordFields = (w: VueWrapper) => w.findAll('input[type="password"]')
/** The `index`-th password field of the open form. */
function passwordAt(w: VueWrapper, index: number) {
  const found = passwordFields(w)[index]
  if (!found) throw new Error(`no password field ${index}`)
  return found
}
const alertLine = (w: VueWrapper) => w.get('.security-password__text[role="alert"]')
const statusLine = (w: VueWrapper) => w.get('.security-password__text[role="status"]')
const submit = (w: VueWrapper) => w.get('button[type="submit"]')

/** The text of the error row a field is described by, or ''. */
function fieldError(w: VueWrapper, field: ReturnType<VueWrapper['find']>): string {
  const id = field.attributes('aria-describedby')
  return id ? w.find(`[id="${id}"]`).text() : ''
}

describe('SecurityPasswordBlock -- without an address', () => {
  it('says the password waits for a confirmed address and offers nothing', () => {
    const w = mountBlock(accountUser())
    expect(w.text()).toContain('Пароль можно задать после подтверждения почты.')
    expect(buttons(w)).toHaveLength(0)
  })
})

describe('SecurityPasswordBlock -- set the first password', () => {
  it('offers to set one beside a confirmed address', () => {
    const w = mountBlock()
    expect(w.text()).toContain('Пароль не задан.')
    expect(buttons(w).map((b) => b.text())).toEqual(['Задать пароль'])
  })

  it('opens a form with one new-password field and the rule on screen', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')

    expect(passwordFields(w)).toHaveLength(1)
    expect(passwordAt(w, 0).attributes('autocomplete')).toBe('new-password')
    expect(fieldError(w, passwordAt(w, 0))).toBe(
      'От 10 до 256 знаков. Слишком простой пароль не подойдёт.',
    )
    expect(document.activeElement).toBe(passwordAt(w, 0).element)
  })

  it('waits for a password within the rule, then sends it and reloads the account', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    await passwordAt(w, 0).setValue('short')
    expect(submit(w).attributes('disabled')).toBeDefined()

    vi.mocked(api.put).mockResolvedValueOnce(undefined)
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS, has_password: true }))
    await passwordAt(w, 0).setValue(NEW)
    expect(submit(w).attributes('disabled')).toBeUndefined()
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.put).toHaveBeenCalledWith(SET, { password: NEW })
    expect(api.get).toHaveBeenCalledWith(ME)
    expect(statusLine(w).text()).toBe('Пароль задан. Теперь можно входить по почте и паролю.')
    // Now the account has one: the button changes it.
    expect(buttons(w).map((b) => b.text())).toEqual(['Сменить пароль'])
  })

  it('does not ask for the list of sessions again: the first password closes none', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS }), WithSessions)
    await flushPromises()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockResolvedValueOnce(undefined)
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS, has_password: true }))
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('the password is in the request body only, and gone from the block after', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockResolvedValueOnce(undefined)
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS, has_password: true }))
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    await buttonNamed(w, 'Сменить пароль').trigger('click')
    expect(passwordFields(w).map((f) => (f.element as HTMLInputElement).value)).toEqual(['', ''])
  })

  it('a password too common is said under the field, with nothing reloaded', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockRejectedValueOnce(refusal(422, 'password_too_common'))
    await passwordAt(w, 0).setValue('password123')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, passwordAt(w, 0))).toBe('Это слишком частый пароль. Придумайте другой.')
    expect(api.get).not.toHaveBeenCalled()
  })

  it('a second submit while the request is out sends nothing more', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockImplementation(() => new Promise(() => {}))
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(api.put).toHaveBeenCalledTimes(1)
  })

  it('a password already set elsewhere leaves the form, says so, and shows "change"', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockRejectedValueOnce(refusal(409, 'password_set'))
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS, has_password: true }))
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Пароль уже задан. Нажмите «Сменить пароль».')
    expect(buttons(w).map((b) => b.text())).toEqual(['Сменить пароль'])
  })

  it('an address removed elsewhere is said and the password offer goes', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockRejectedValueOnce(refusal(409, 'email_required'))
    vi.mocked(api.get).mockResolvedValueOnce(accountUser())
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Сначала добавьте и подтвердите почту.')
    expect(buttons(w)).toHaveLength(0)
  })

  it('cancel leaves the form without a request', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    await passwordAt(w, 0).setValue(NEW)
    await buttonNamed(w, 'Отмена').trigger('click')
    expect(api.put).not.toHaveBeenCalled()
    expect(buttons(w).map((b) => b.text())).toEqual(['Задать пароль'])
  })
})

describe('SecurityPasswordBlock -- the reload after a change', () => {
  it('says so when the password is set but the reload got no answer, and the block is usable again', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    vi.mocked(api.put).mockResolvedValueOnce(undefined)
    vi.mocked(api.get).mockRejectedValueOnce(new Error('offline'))
    await passwordAt(w, 0).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(toastInfo).toHaveBeenCalledWith('Готово. Данные на экране обновятся позже.')
    expect(buttonNamed(w, 'Задать пароль').attributes('disabled')).toBeUndefined()
  })
})

describe('SecurityPasswordBlock -- change the password', () => {
  const withPassword = () => accountUser({ email: ADDRESS, has_password: true })

  async function openChange(w: VueWrapper): Promise<void> {
    await buttonNamed(w, 'Сменить пароль').trigger('click')
  }

  it('asks for the current password and a new one, each as a browser expects it', async () => {
    const w = mountBlock(withPassword())
    expect(w.text()).toContain('Пароль задан.')
    await openChange(w)

    expect(passwordFields(w).map((f) => f.attributes('autocomplete'))).toEqual([
      'current-password',
      'new-password',
    ])
    expect(document.activeElement).toBe(passwordAt(w, 0).element)
  })

  it('waits for both, then sends them and says the other devices were logged out', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    await passwordAt(w, 1).setValue(NEW)
    // The new password alone is not enough: the change proves the old one.
    expect(submit(w).attributes('disabled')).toBeDefined()

    vi.mocked(api.post).mockResolvedValueOnce({ closed: 2 })
    vi.mocked(api.get).mockResolvedValueOnce(withPassword())
    await passwordAt(w, 0).setValue(OLD)
    expect(submit(w).attributes('disabled')).toBeUndefined()
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.post).toHaveBeenCalledWith(CHANGE, { current: OLD, new: NEW })
    expect(statusLine(w).text()).toBe('Пароль изменён. На других устройствах вы вышли из аккаунта.')
  })

  it('when no other session was open it says only that the password is changed', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    vi.mocked(api.post).mockResolvedValueOnce({ closed: 0 })
    vi.mocked(api.get).mockResolvedValueOnce(withPassword())
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(statusLine(w).text()).toBe('Пароль изменён.')
  })

  it('reads the list of sessions again: the backend closed the other ones', async () => {
    vi.mocked(sessionsApi.listSessions)
      .mockResolvedValueOnce([HERE, PHONE])
      .mockResolvedValue([HERE])
    const w = mountBlock(withPassword(), WithSessions)
    await flushPromises()
    expect(w.get('[data-testid="session-count"]').text()).toBe('2')

    await openChange(w)
    vi.mocked(api.post).mockResolvedValueOnce({ closed: 1 })
    vi.mocked(api.get).mockResolvedValueOnce(withPassword())
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(2)
    expect(w.get('[data-testid="session-count"]').text()).toBe('1')
  })

  it('leaves the list of sessions alone when the change is refused', async () => {
    const w = mountBlock(withPassword(), WithSessions)
    await flushPromises()
    await openChange(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'current_password_wrong'))
    await passwordAt(w, 0).setValue('wrong password')
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('a wrong current password is said under its field and the form stays', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'current_password_wrong'))
    await passwordAt(w, 0).setValue('wrong password')
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, passwordAt(w, 0))).toBe('Текущий пароль неверный.')
    expect(passwordFields(w)).toHaveLength(2)
    expect(api.get).not.toHaveBeenCalled()
  })

  it('too many tries of the current password is said with the wait the server named', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    const limited = refusal(429, 'too_many_requests')
    limited.retryAfterSeconds = 900
    vi.mocked(api.post).mockRejectedValueOnce(limited)
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте через 15 мин.')
  })

  it('the current password field takes at most what the backend takes', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    expect(passwordAt(w, 0).attributes('maxlength')).toBe('1024')
  })

  it('a new password too short for the server is said under the new field', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'password_too_short'))
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, passwordAt(w, 1))).toBe('Пароль короче 10 знаков.')
  })

  it('a password removed elsewhere leaves the form and offers "set" after the reload', async () => {
    const w = mountBlock(withPassword())
    await openChange(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(409, 'no_password'))
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS }))
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Пароль ещё не задан. Нажмите «Задать пароль».')
    expect(buttons(w).map((b) => b.text())).toEqual(['Задать пароль'])
  })
})

// A password is held only while its form is open: the state of the block is
// read through the component instance (`<script setup>` bindings), because
// the DOM no longer shows it once the form is gone.
describe('SecurityPasswordBlock -- the passwords do not outlive the form', () => {
  const withPassword = () => accountUser({ email: ADDRESS, has_password: true })

  /** The two password refs of the block's state. */
  const held = (w: VueWrapper) => {
    const { current, password } = w.vm as unknown as { current: string; password: string }
    return { current, password }
  }

  async function typeBoth(w: VueWrapper): Promise<void> {
    await buttonNamed(w, 'Сменить пароль').trigger('click')
    await passwordAt(w, 0).setValue(OLD)
    await passwordAt(w, 1).setValue(NEW)
    expect(held(w)).toEqual({ current: OLD, password: NEW })
  }

  it('cancel forgets both', async () => {
    const w = mountBlock(withPassword())
    await typeBoth(w)
    await buttonNamed(w, 'Отмена').trigger('click')
    expect(held(w)).toEqual({ current: '', password: '' })
  })

  it('a change that went through forgets both', async () => {
    const w = mountBlock(withPassword())
    await typeBoth(w)
    vi.mocked(api.post).mockResolvedValueOnce({ closed: 0 })
    vi.mocked(api.get).mockResolvedValueOnce(withPassword())
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(held(w)).toEqual({ current: '', password: '' })
  })

  it('the first password that went through is forgotten too', async () => {
    const w = mountBlock()
    await buttonNamed(w, 'Задать пароль').trigger('click')
    await passwordAt(w, 0).setValue(NEW)
    vi.mocked(api.put).mockResolvedValueOnce(undefined)
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS, has_password: true }))
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(held(w)).toEqual({ current: '', password: '' })
  })

  it('a refusal that closes the form (the state was out of date) forgets both', async () => {
    const w = mountBlock(withPassword())
    await typeBoth(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(409, 'no_password'))
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ email: ADDRESS }))
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(held(w)).toEqual({ current: '', password: '' })
  })

  it('a refusal that keeps the form keeps what was typed, so it can be corrected', async () => {
    const w = mountBlock(withPassword())
    await typeBoth(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'current_password_wrong'))
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(held(w)).toEqual({ current: OLD, password: NEW })
  })

  it('leaving the screen mid-form forgets both', async () => {
    const w = mountBlock(withPassword())
    await typeBoth(w)
    const vm = w.vm as unknown as { current: string; password: string }
    w.unmount()
    wrapper = null
    expect({ current: vm.current, password: vm.password }).toEqual({ current: '', password: '' })
  })
})
