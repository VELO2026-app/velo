// =============================================================================
// VELO Frontend -- LegalDocumentViewer tests (FE-194)
// =============================================================================
//
// The viewer over the real queries and a stand-in for the brand's files: what
// is shown while a text is read, when it cannot be, when it is not there, and
// what a rollout under an open viewer does.
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import LegalDocumentViewer from '@/components/shared/LegalDocumentViewer.vue'
import * as legalFiles from '@/platform/legal'
import { ApiNetworkError } from '@/api/client'
import { coladaOptions } from '@/composables/queries/setup'
import i18n from '@/locales'
import { platform } from '@/platform'

vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: vi.fn(),
  getLegalText: vi.fn(),
}))

const getLegalDocuments = vi.mocked(legalFiles.getLegalDocuments)
const getLegalText = vi.mocked(legalFiles.getLegalText)

function terms(version = '1.0'): legalFiles.LegalDocument {
  return {
    id: 'terms',
    set: 'user',
    version,
    effective_from: '2026-12-01',
    title: { ru: 'Terms', uk: 'Terms', en: 'Terms' },
  }
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  getLegalDocuments.mockReset().mockResolvedValue([terms()])
  getLegalText.mockReset().mockImplementation(async (id, version) => `# Terms\n\n${id} ${version}`)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function open(id: string | null = 'terms', updated = false): Promise<VueWrapper> {
  const mounted: VueWrapper = mount(LegalDocumentViewer, {
    attachTo: document.body,
    global: { plugins: [createPinia(), [PiniaColada, coladaOptions]] },
    props: {
      modelValue: id,
      updated,
      'onUpdate:modelValue': (value: string | null) => mounted.setProps({ modelValue: value }),
    },
  })
  wrapper = mounted
  await flushPromises()
  return mounted
}

const $ = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
const body = () => $('.legal-viewer__text')?.textContent
const notice = () => $('.legal-viewer__notice-title')?.textContent?.trim()
const mark = () => $('.legal-viewer__mark')?.textContent
const shownId = () => (wrapper?.props() as { modelValue: string | null }).modelValue

async function retry(): Promise<void> {
  $('.legal-viewer__retry')?.click()
  await flushPromises()
}

/** A read that answers when told to. */
function held<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('LegalDocumentViewer', () => {
  it('shows the title once, the version with its date and the text', async () => {
    i18n.global.mergeLocaleMessage('ru', { legal: { viewer: { meta: '{version} / {date}' } } })
    await open()

    expect($('h1')?.textContent).toBe('Terms')
    expect($('.legal-viewer__meta')?.textContent?.trim()).toBe('1.0 / 01.12.2026')
    expect(body()).toBe('terms 1.0')
    expect(getLegalText).toHaveBeenCalledWith('terms', '1.0', 'ru')
  })

  it('reads nothing while it is closed', async () => {
    await open(null)

    expect($('[role="dialog"]')).toBeNull()
    expect(getLegalDocuments).not.toHaveBeenCalled()
    expect(getLegalText).not.toHaveBeenCalled()
  })

  it('closes by the button and by Escape', async () => {
    const viewer = await open()
    $('.legal-viewer__close')?.click()
    await flushPromises()
    expect(shownId()).toBeNull()

    await viewer.setProps({ modelValue: 'terms' })
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(shownId()).toBeNull()
  })

  it('the title is up while the text is read', async () => {
    const text = held<string>()
    getLegalText.mockReturnValue(text.promise)
    await open()

    expect($('h1')?.textContent).toBe('Terms')
    expect($('[aria-busy="true"]')).not.toBeNull()

    text.resolve('Read')
    await flushPromises()
    expect($('[aria-busy="true"]')).toBeNull()
    expect(body()).toBe('Read')
  })

  it('a failed text offers a retry, which shows its progress and is not asked twice', async () => {
    getLegalText.mockRejectedValueOnce(new ApiNetworkError())
    await open()
    expect(notice()).toBe('legal.viewer.failed')

    const text = held<string>()
    getLegalText.mockReturnValue(text.promise)
    await retry()
    expect(notice()).toBeUndefined()
    expect($('[aria-busy="true"]')).not.toBeNull()

    text.resolve('Read')
    await flushPromises()
    expect(body()).toBe('Read')
    expect(getLegalText).toHaveBeenCalledTimes(2)
    // The text alone failed: the index was not to blame.
    expect(getLegalDocuments).toHaveBeenCalledTimes(1)
  })

  it('a retry that fails too brings the notice back', async () => {
    getLegalText.mockImplementation(() => Promise.reject(new ApiNetworkError()))
    await open()
    await retry()
    expect(notice()).toBe('legal.viewer.failed')
  })

  it('a failed index is a failure, and the retry goes on to the text', async () => {
    getLegalDocuments.mockRejectedValueOnce(new ApiNetworkError())
    await open()
    expect(notice()).toBe('legal.viewer.failed')
    expect($('h1')).toBeNull()

    await retry()
    expect(body()).toBe('terms 1.0')
  })

  it('a document the brand does not have is unavailable, not failed', async () => {
    getLegalDocuments.mockResolvedValue([])
    await open()
    expect(notice()).toBe('legal.viewer.unavailable')
    expect(getLegalText).not.toHaveBeenCalled()
  })

  it('a version that is gone is unavailable; the retry finds the new one', async () => {
    getLegalText.mockRejectedValueOnce(new legalFiles.LegalTextMissingError('terms/1.0/ru.md'))
    await open()
    expect(notice()).toBe('legal.viewer.unavailable')

    const index = held<legalFiles.LegalDocument[]>()
    getLegalDocuments.mockReturnValue(index.promise)
    await retry()
    expect(notice()).toBeUndefined()
    expect($('[aria-busy="true"]')).not.toBeNull()

    index.resolve([terms('1.1')])
    await flushPromises()
    expect(body()).toBe('terms 1.1')
    // The new version is read once, whoever asked first.
    expect(getLegalText).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['1.0', false, undefined],
    ['0.1', false, 'legal.viewer.sample'],
    ['1.0', true, 'legal.viewer.newVersion'],
    ['0.2', true, 'legal.viewer.newVersionSample'],
  ])('version %s, updated %s: the mark is %s', async (version, updated, expected) => {
    getLegalDocuments.mockResolvedValue([terms(version)])
    await open('terms', updated)
    expect(mark()).toBe(expected)
  })

  it('a web link of the text opens through the host', async () => {
    const openLink = vi.spyOn(platform, 'openLink').mockImplementation(() => {})
    getLegalText.mockResolvedValue('[site](https://a.test)')
    await open()
    $('.legal-viewer__text a')?.click()
    expect(openLink).toHaveBeenCalledWith('https://a.test')
  })

  describe('on a return to the app', () => {
    const returnToApp = async () => {
      vi.setSystemTime(Date.now() + 60 * 60 * 1000)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('a new version replaces the text', async () => {
      await open()
      getLegalDocuments.mockResolvedValue([terms('1.1')])
      await returnToApp()
      expect(body()).toBe('terms 1.1')
    })

    it('a failed read of the index leaves the text, which is not read again', async () => {
      await open()
      getLegalDocuments.mockRejectedValue(new ApiNetworkError())
      await returnToApp()
      expect(getLegalDocuments).toHaveBeenCalledTimes(2)
      expect(body()).toBe('terms 1.0')
      expect(getLegalText).toHaveBeenCalledTimes(1)
    })
  })
})
