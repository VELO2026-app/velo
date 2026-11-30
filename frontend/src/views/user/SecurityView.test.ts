// =============================================================================
// VELO Frontend -- SecurityView (FE-281): the sign-in and security screen
// =============================================================================
//
// The screen is a header and a column of blocks; each block's behaviour is
// tested with the block (views/user/security/). Here: what the screen holds,
// that it fetches nothing on open, and that back goes back.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SecurityView from './SecurityView.vue'
import { accountUser } from './security/security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { api } from '@/api/client'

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

const back = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ back }),
  useRoute: () => ({ fullPath: '/user/profile/security' }),
}))

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }),
}))

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  back.mockReset()
  useAuthStore().user = accountUser({ email: 'anna@example.test', has_password: true })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.clearAllMocks()
})

describe('SecurityView', () => {
  it('holds the email, password and Telegram blocks, in that order, under its title', () => {
    wrapper = mount(SecurityView, { attachTo: document.body })
    expect(wrapper.text()).toContain('Вход и безопасность')
    const headings = wrapper.findAll('.security-block__title').map((h) => h.text())
    expect(headings).toEqual(['Почта', 'Пароль', 'Telegram'])
  })

  it('fetches nothing on open: it reads the account from the store', () => {
    wrapper = mount(SecurityView, { attachTo: document.body })
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('the header back button goes back', async () => {
    wrapper = mount(SecurityView, { attachTo: document.body })
    await wrapper.get('button[aria-label="Назад"]').trigger('click')
    expect(back).toHaveBeenCalledTimes(1)
  })
})
