// =============================================================================
// VELO Frontend -- the lazy documents step of the onboarding (FE-195)
// =============================================================================
//
// The step's code is a chunk of its own. Here the chunk fails: the warm-up is
// silent, and the step in its place has a way back and a retry. The step
// itself is in OnboardingView.test.ts; a chunk's failure needs its own file,
// since the module is mocked for all of it.
// =============================================================================

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import OnboardingView from '@/views/auth/OnboardingView.vue'
import { coladaOptions } from '@/composables/queries/setup'

const chunk = vi.hoisted(() => ({ fails: true }))
const dropWarmupChunkError = vi.hoisted(() => vi.fn())

vi.mock('@/platform/chunk-reload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/chunk-reload')>()),
  dropWarmupChunkError,
}))
// vitest remembers a module that failed, a browser asks again: so the module
// itself loads, and it is the step inside that is missing until it "comes".
vi.mock('@/components/onboarding/LegalSignUpStep.vue', () => ({
  // How Vue tells a module from a component.
  __esModule: true,
  get default() {
    if (chunk.fails) throw new Error('Failed to fetch dynamically imported module')
    return { template: '<div data-testid="legal-step" />' }
  },
}))
vi.mock('@/api/topics', () => ({ getTopics: async () => ({ topics: [] }) }))
vi.mock('@/api/legal', () => ({ getLegalConsents: async () => ({ consents: [] }) }))
vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: async () => [],
}))

let wrapper: VueWrapper | null = null

beforeEach(() => {
  chunk.fails = true
  dropWarmupChunkError.mockClear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

/** The onboarding on its goals step: the way there is OnboardingView.test.ts's. */
async function openAtGoals(): Promise<VueWrapper> {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(OnboardingView, {
    attachTo: document.body,
    global: {
      plugins: [pinia, [PiniaColada, coladaOptions]],
      config: { errorHandler: () => {} },
      stubs: {
        OnboardingDateStep: {
          emits: ['update:modelValue'],
          template: `<button class="pick" @click="$emit('update:modelValue', '2000-01-01')" />`,
        },
      },
    },
  })
  await flushPromises()
  await wrapper.get('[role="slider"]').trigger('keydown', { key: 'End' })
  await wrapper.get('.pick').trigger('click')
  await wrapper.get('.onboarding__button').trigger('click')
  await flushPromises()
  return wrapper
}

it('the step whose code did not come has a way back and a retry', async () => {
  const w = await openAtGoals()
  await w.get('.onboarding__button').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="screen-error"]').exists()).toBe(true))

  await w.get('.legal-failed > button').trigger('click')
  expect(w.find('.legal-failed').exists()).toBe(false)
  expect(w.find('.onboarding__button').exists()).toBe(true)

  await w.get('.onboarding__button').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="screen-error"]').exists()).toBe(true))
  chunk.fails = false
  await w.get('[data-testid="screen-error"] button').trigger('click')
  await vi.waitFor(() => expect(w.find('[data-testid="legal-step"]').exists()).toBe(true))
})

it('the warm-up that failed is dropped as a warm-up: the page is not reloaded under the answers', async () => {
  vi.doMock('@/components/onboarding/LegalSignUpStep.vue', () => {
    throw new Error('Failed to fetch dynamically imported module')
  })
  await openAtGoals()
  await vi.waitFor(() => expect(dropWarmupChunkError).toHaveBeenCalledTimes(1))
})
