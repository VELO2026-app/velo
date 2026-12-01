// =============================================================================
// VELO Frontend -- SecurityView (FE-281): the sign-in and security screen
// =============================================================================
//
// The screen is a header and a column of blocks; each block's behaviour is
// tested with the block (views/user/security/). Here: what the screen holds,
// what it fetches on open (only the sessions list, FE-286), and that back
// goes back.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import SecurityView from './SecurityView.vue'
import { accountUser } from './security/security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { coladaOptions } from '@/composables/queries/setup'
import { api } from '@/api/client'
import * as sessionsApi from '@/api/sessions'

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

vi.mock('@/api/sessions')

const back = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ back }),
  useRoute: () => ({ fullPath: '/user/profile/security' }),
}))

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }),
}))

let wrapper: VueWrapper | null = null
let pinia: Pinia

/** Mount the screen with Colada installed, as the app has it. */
function mountView(): VueWrapper {
  return mount(SecurityView, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  back.mockReset()
  vi.mocked(sessionsApi.listSessions).mockReset().mockResolvedValue([])
  useAuthStore().user = accountUser({ email: 'anna@example.test', has_password: true })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.clearAllMocks()
})

describe('SecurityView', () => {
  it('holds the email, password, Telegram and sessions blocks, in that order, under its title', () => {
    wrapper = mountView()
    expect(wrapper.text()).toContain('Вход и безопасность')
    const headings = wrapper.findAll('.security-block__title').map((h) => h.text())
    expect(headings).toEqual(['Почта', 'Пароль', 'Telegram', 'Где вы вошли'])
  })

  it('reads the account from the store and asks only for the sessions on open', () => {
    wrapper = mountView()
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    expect(sessionsApi.listSessions).toHaveBeenCalledTimes(1)
  })

  it('the header back button goes back', async () => {
    wrapper = mountView()
    await wrapper.get('button[aria-label="Назад"]').trigger('click')
    expect(back).toHaveBeenCalledTimes(1)
  })
})
