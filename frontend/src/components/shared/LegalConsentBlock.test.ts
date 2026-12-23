// =============================================================================
// VELO Frontend -- LegalConsentBlock tests (FE-195)
// =============================================================================
//
// The documents of a set with their consent, over the real queries: what gives
// the consent and what takes it back. What the forms do with it is in their own
// tests (OnboardingView, EmailRegisterForm).
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import LegalConsentBlock from '@/components/shared/LegalConsentBlock.vue'
import * as legalApi from '@/api/legal'
import * as legalFiles from '@/platform/legal'
import { coladaOptions, QUERY_STALE_MS } from '@/composables/queries/setup'

vi.mock('@/api/legal')
vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: vi.fn(),
  getLegalText: async () => 'Text',
}))

const getLegalDocuments = vi.mocked(legalFiles.getLegalDocuments)
const getLegalConsents = vi.mocked(legalApi.getLegalConsents)

function doc(
  id: string,
  version: string,
  set: legalFiles.LegalSet = 'user',
): legalFiles.LegalDocument {
  return {
    id,
    set,
    version,
    effective_from: '2026-12-01',
    title: { ru: id, uk: id, en: id },
  }
}

function seen(document: string, version: string) {
  return { document, version, language: 'ru', accepted_at: '2026-12-01T00:00:00Z' }
}

let wrapper: VueWrapper | null = null
let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  pinia = createPinia()
  getLegalDocuments
    .mockReset()
    .mockResolvedValue([doc('terms', '1.0'), doc('privacy', '1.0'), doc('deal', '1.0', 'master')])
  getLegalConsents.mockReset().mockResolvedValue({ consents: [] })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function open(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  let model: unknown = props.modelValue ?? null
  let mounted: VueWrapper | null = null
  mounted = mount(LegalConsentBlock, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
    props: {
      set: 'user',
      modelValue: null,
      'onUpdate:modelValue': (value: unknown) => {
        model = value
        void mounted?.setProps({ modelValue: value })
      },
      ...props,
    },
  })
  wrapper = mounted
  // What came while it was mounting.
  await mounted.setProps({ modelValue: model })
  await flushPromises()
  return mounted
}

const model = (w: VueWrapper) => (w.props() as { modelValue: unknown }).modelValue
const rows = (w: VueWrapper) => w.findAll('.legal-consent__row--open')
const box = (w: VueWrapper) => w.get('[role="checkbox"]')
const renewed = (w: VueWrapper) => w.find('.legal-consent__renewed')

/** A rollout: the person comes back to the app, and the index names other versions. */
async function rollOut(...documents: legalFiles.LegalDocument[]): Promise<void> {
  getLegalDocuments.mockResolvedValue(documents)
  const read = getLegalDocuments.mock.calls.length
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + QUERY_STALE_MS + 1)
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(getLegalDocuments.mock.calls.length).toBe(read + 1)
}

describe('LegalConsentBlock', () => {
  it('lists its own set; the checkbox gives the versions on screen and takes them back', async () => {
    const w = await open()
    expect(rows(w).map((row) => row.get('.legal-consent__title').text())).toEqual([
      'terms',
      'privacy',
    ])
    expect(model(w)).toBeNull()

    await box(w).trigger('click')
    expect(model(w)).toEqual([
      { document: 'terms', version: '1.0' },
      { document: 'privacy', version: '1.0' },
    ])
    await box(w).trigger('click')
    expect(model(w)).toBeNull()
  })

  it('the set of the master is another one', async () => {
    const w = await open({ set: 'master' })
    await box(w).trigger('click')
    expect(model(w)).toEqual([{ document: 'deal', version: '1.0' }])
  })

  it('a row opens the document; reading it is not accepting', async () => {
    const w = await open()
    await rows(w)[1]?.trigger('click')
    await flushPromises()
    expect(document.body.querySelector('.legal-viewer__title')?.textContent).toBe('privacy')

    document.body.querySelector<HTMLButtonElement>('.legal-viewer__close')?.click()
    await flushPromises()
    expect(document.body.querySelector('.legal-viewer')).toBeNull()
    expect(model(w)).toBeNull()
  })

  it('a version that comes under the tick takes the consent back and says so', async () => {
    const w = await open()
    await box(w).trigger('click')
    expect(renewed(w).exists()).toBe(false)

    await rollOut(doc('terms', '2.0'), doc('privacy', '1.0'))

    expect(model(w)).toBeNull()
    expect(renewed(w).exists()).toBe(true)
    expect(rows(w).map((row) => row.get('.legal-consent__version').text())).toEqual([
      'legal.consent.newVersion',
      'legal.consent.version',
    ])

    await box(w).trigger('click')
    expect(model(w)).toEqual([
      { document: 'terms', version: '2.0' },
      { document: 'privacy', version: '1.0' },
    ])
    expect(renewed(w).exists()).toBe(false)
  })

  it('a document that joins the set takes the consent back too', async () => {
    const w = await open()
    await box(w).trigger('click')
    await rollOut(doc('terms', '1.0'), doc('privacy', '1.0'), doc('offer', '1.0'))
    expect(model(w)).toBeNull()
    expect(renewed(w).exists()).toBe(true)
  })

  it('a document that leaves the set takes the consent back: it is given for this list', async () => {
    const w = await open()
    await box(w).trigger('click')
    await rollOut(doc('terms', '1.0'))
    expect(model(w)).toBeNull()
  })

  it('a refresh that brings the same versions leaves the consent', async () => {
    const w = await open()
    await box(w).trigger('click')
    await rollOut(doc('terms', '1.0'), doc('privacy', '1.0'), doc('deal', '2.0', 'master'))
    expect(model(w)).toHaveLength(2)
  })

  it('a consent kept by the form for a version that is gone does not come back', async () => {
    // The list is known already, as on a return to the step: nothing comes later.
    ;(await open()).unmount()
    const w = await open({ modelValue: [{ document: 'terms', version: '0.9' }] })
    expect(model(w)).toBeNull()
    expect(renewed(w).exists()).toBe(true)
  })

  it('a consent kept by the form does not count while the list is not on screen', async () => {
    const kept = [
      { document: 'terms', version: '1.0' },
      { document: 'privacy', version: '1.0' },
    ]
    getLegalDocuments.mockRejectedValue(new Error('offline'))
    const w = await open({ modelValue: kept })
    expect(w.find('[data-testid="screen-error"]').exists()).toBe(true)
    expect(model(w)).toBeNull()

    getLegalDocuments.mockResolvedValue([doc('terms', '1.0'), doc('privacy', '1.0')])
    await w.get('.legal-consent__retry').trigger('click')
    await flushPromises()
    expect(model(w)).toEqual(kept)
    expect(renewed(w).exists()).toBe(false)
  })

  it('a kept consent for a version that changed meanwhile: taken back, and said why', async () => {
    const w = await open({ modelValue: [{ document: 'terms', version: '0.9' }] })
    expect(model(w)).toBeNull()
    expect(renewed(w).exists()).toBe(true)
  })

  it('an older version accepted before is named; the versions in force are not', async () => {
    getLegalConsents.mockResolvedValue({ consents: [seen('terms', '0.9'), seen('privacy', '1.0')] })
    const w = await open()
    expect(rows(w).map((row) => row.get('.legal-consent__version').text())).toEqual([
      'legal.consent.newVersion',
      'legal.consent.version',
    ])
    expect(renewed(w).exists()).toBe(true)
    expect(model(w)).toBeNull()

    await box(w).trigger('click')
    expect(renewed(w).exists()).toBe(false)
    expect(rows(w)[0]?.get('.legal-consent__version').text()).toBe('legal.consent.version')
  })

  it('the version in force accepted beside an older one is not a new version', async () => {
    getLegalConsents.mockResolvedValue({
      consents: [seen('terms', '1.0'), seen('terms', '0.9')],
    })
    const w = await open()
    expect(renewed(w).exists()).toBe(false)
  })

  it('waits for the consents, so the notice does not come late; a failure ends the wait', async () => {
    let fail!: (error: Error) => void
    getLegalConsents.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
    const w = await open()
    expect(w.find('[aria-busy="true"]').exists()).toBe(true)

    fail(new Error('offline'))
    await flushPromises()
    expect(rows(w)).toHaveLength(2)
  })

  it('before a sign-in nobody is asked about', async () => {
    const w = await open({ signedOut: true })
    expect(getLegalConsents).not.toHaveBeenCalled()
    expect(rows(w)).toHaveLength(2)
  })

  it.each([
    ['an empty set', async () => [doc('deal', '1.0', 'master')], 'legal.consent.empty'],
    [
      'an index that cannot be read',
      async () => {
        throw new Error('offline')
      },
      'legal.consent.failed',
    ],
  ])('%s: no checkbox, a notice, and a retry that shows the list', async (_name, read, title) => {
    getLegalDocuments.mockImplementation(read)
    const w = await open()
    expect(w.find('[role="checkbox"]').exists()).toBe(false)
    expect(w.get('.legal-consent__notice-title').text()).toBe(title)

    let answer!: (documents: legalFiles.LegalDocument[]) => void
    getLegalDocuments.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await w.get('.legal-consent__retry').trigger('click')
    expect(w.find('[aria-busy="true"]').exists()).toBe(true)

    answer([doc('terms', '1.0')])
    await flushPromises()
    expect(rows(w)).toHaveLength(1)
    expect(model(w)).toBeNull()
  })

  it('while the form saves, the consent cannot be taken back', async () => {
    const w = await open({ disabled: true })
    expect(box(w).attributes('disabled')).toBeDefined()
  })
})
