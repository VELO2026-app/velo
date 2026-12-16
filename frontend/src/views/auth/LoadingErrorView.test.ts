// =============================================================================
// VELO Frontend -- LoadingErrorView: what Retry does (FE-474)
// =============================================================================
//
// Retry is a new page. Two things can make a new page worse than none: no
// server to load it from, and the address /auth-error, which would open this
// very screen again however well the start goes.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import LoadingErrorView from '@/views/auth/LoadingErrorView.vue'
import { t } from '@/locales'

const page = vi.hoisted(() => ({
  answers: vi.fn<(href: string) => Promise<boolean>>(),
  reload: vi.fn<() => Promise<void>>(),
}))
vi.mock('@/platform/chunk-reload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/chunk-reload')>()),
  serverAnswersWithin: page.answers,
  reloadFresh: page.reload,
}))

const toastError = vi.hoisted(() => vi.fn<(message: string) => void>())
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ error: toastError }) }))

let wrapper: VueWrapper | null = null

async function retry(): Promise<VueWrapper> {
  wrapper = mount(LoadingErrorView)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  page.answers.mockReset().mockResolvedValue(true)
  page.reload.mockReset().mockResolvedValue()
  toastError.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  window.history.replaceState(null, '', '/')
})

describe('LoadingErrorView -- Retry', () => {
  it('the server answers: the page is loaded anew, at the same address', async () => {
    window.history.replaceState(null, '', '/user/diary?tab=2')

    const w = await retry()

    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(window.location.pathname + window.location.search).toBe('/user/diary?tab=2')
    expect(w.get('button').attributes('disabled')).toBeDefined()
  })

  it('no answer: no reload -- the screen stays, says why and can be tried again', async () => {
    page.answers.mockResolvedValue(false)

    const w = await retry()

    expect(page.reload).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith(t('common.connProblem'))
    expect(w.get('button').attributes('disabled')).toBeUndefined()
  })

  it('on /auth-error: the new page is the root, not this screen again', async () => {
    window.history.replaceState(null, '', '/auth-error')

    await retry()

    expect(window.location.pathname).toBe('/')
    expect(page.reload).toHaveBeenCalledTimes(1)
  })

  it('on /auth-error without an answer: the address is left alone', async () => {
    window.history.replaceState(null, '', '/auth-error')
    page.answers.mockResolvedValue(false)

    await retry()

    expect(window.location.pathname).toBe('/auth-error')
  })
})
