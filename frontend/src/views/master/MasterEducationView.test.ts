// =============================================================================
// VELO Frontend -- MasterEducationView tests (FE-405)
// =============================================================================
//
// The master's documents over a real Colada cache; `@/api/masters` is the
// stand-in server. The viewer's own rules are DocumentViewer.test.ts's.
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import MasterEducationView from '@/views/master/MasterEducationView.vue'
import * as mastersApi from '@/api/masters'
import type { MasterDocumentResponse } from '@/api/types'
import { coladaOptions } from '@/composables/queries/setup'

vi.mock('@/api/masters')

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push, back: vi.fn() }) }))

function doc(
  id: string,
  status: MasterDocumentResponse['status'] = 'on_review',
): MasterDocumentResponse {
  return {
    id,
    title: `Diploma ${id}`,
    institution: 'KNU',
    year: 2019,
    content_type: 'image/jpeg',
    size_bytes: 10,
    status,
    created_at: '2026-12-22T10:00:00Z',
  }
}

let wrapper: VueWrapper | null = null

function serve(...documents: MasterDocumentResponse[]): void {
  vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents })
}

async function open(): Promise<VueWrapper> {
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(MasterEducationView, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
  await flushPromises()
  return wrapper
}

const titles = (w: VueWrapper) => w.findAll('.v-list-row__title').map((row) => row.text())

beforeEach(() => {
  vi.mocked(mastersApi.getMyDocuments).mockReset()
  vi.mocked(mastersApi.getMyDocumentFile)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  push.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('the list', () => {
  it('names each document with its status; a draft of an unsent application is not here', async () => {
    serve(doc('1', 'verified'), doc('2'), doc('3', 'draft'))
    const w = await open()
    expect(titles(w)).toEqual(['Diploma 1', 'Diploma 2'])
    expect(w.find('.v-list-row__sub').text()).toBe('KNU · 2019')
    expect(w.findAll('.v-badge').map((badge) => badge.text())).toEqual([
      'education.status.verified',
      'education.status.onReview',
    ])
  })

  it.each([
    ['nothing sent', [doc('1', 'draft')], 'none'],
    ['all on review', [doc('1'), doc('2')], 'review'],
    ['all checked', [doc('1', 'verified')], 'verified'],
    ['some checked', [doc('1', 'verified'), doc('2')], 'partial'],
  ])('%s: says what it means', async (_name, documents, key) => {
    serve(...documents)
    const w = await open()
    expect(w.find('.master-education__hint').text()).toBe(`education.mine.hint.${key}`)
    expect(w.text().includes('education.mine.none')).toBe(key === 'none')
  })

  it('a tap opens the scan of mine', async () => {
    serve(doc('1'), doc('2'))
    const w = await open()
    await w.findAll('.v-list-row')[1]?.trigger('click')
    await flushPromises()
    expect(mastersApi.getMyDocumentFile).toHaveBeenCalledExactlyOnceWith('2')
    expect(document.body.querySelector('.doc-viewer__count')?.textContent).toBe('2 / 2')
  })

  it('a change goes through support', async () => {
    serve()
    const w = await open()
    await w.find('.master-education__support').trigger('click')
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'master-support' })
  })
})

describe('the answer', () => {
  it('a failed first load is an error with a retry, not "no documents"', async () => {
    vi.mocked(mastersApi.getMyDocuments).mockRejectedValueOnce(new Error('offline'))
    serve(doc('1'))
    const w = await open()
    expect(w.find('[data-testid="screen-error"]').exists()).toBe(true)
    expect(w.find('.master-education__hint').exists()).toBe(false)

    await w.find('[data-testid="screen-error"] button').trigger('click')
    await flushPromises()
    expect(titles(w)).toEqual(['Diploma 1'])
  })

  it('a return to the app shows a new mark; a failed refresh keeps the list and says so', async () => {
    serve(doc('1'))
    const w = await open()
    serve(doc('1', 'verified'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(w.find('.v-badge').text()).toBe('education.status.verified'))

    vi.mocked(mastersApi.getMyDocuments).mockRejectedValue(new Error('offline'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(w.find('[data-testid="screen-error"]').exists()).toBe(true))
    expect(titles(w)).toEqual(['Diploma 1'])
  })
})
