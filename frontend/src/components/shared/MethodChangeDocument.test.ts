// =============================================================================
// VELO Frontend -- MethodChangeDocument tests (FE-518)
// =============================================================================
//
// The document of a method change-request against the mocked @/api/masters and
// a real Pinia Colada: nothing is read before it is asked for, an uploaded
// document is the picked one, a draft can be deleted and a sent one cannot, a
// background read keeps the pick unless the document is gone. The form's own
// rules are EducationDocuments.test.ts's, the consent is EditProfileView's.
//
// The words are the brand package's and the core has none: the texts are keys.
// =============================================================================

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { PiniaColada } from '@pinia/colada'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MethodChangeDocument from '@/components/shared/MethodChangeDocument.vue'
import * as mastersApi from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import type { MasterDocumentListResponse, MasterDocumentResponse } from '@/api/types'
import { coladaOptions } from '@/composables/queries/setup'

vi.mock('@/api/masters')

const doc = (id: string, over: Partial<MasterDocumentResponse> = {}): MasterDocumentResponse => ({
  id,
  title: `Diploma ${id}`,
  institution: 'KNU',
  year: 2015,
  content_type: 'application/pdf',
  size_bytes: 10,
  status: 'draft',
  created_at: '2026-12-22T10:00:00Z',
  ...over,
})
const SENT = doc('sent', { status: 'verified' })
const DRAFT = doc('draft')
const NEW = doc('new')

let wrapper: VueWrapper

beforeEach(() => {
  vi.mocked(mastersApi.getMyDocuments)
    .mockReset()
    .mockResolvedValue({ documents: [SENT, DRAFT] })
  vi.mocked(mastersApi.uploadMyDocument).mockReset().mockResolvedValue(NEW)
  vi.mocked(mastersApi.deleteMyDocument).mockReset().mockResolvedValue(undefined)
})

afterEach(() => wrapper.unmount())

function start(): void {
  wrapper = mount(MethodChangeDocument, {
    attachTo: document.body,
    props: {
      error: '',
      modelValue: null,
      'onUpdate:modelValue': (modelValue: string | null) => wrapper.setProps({ modelValue }),
      consent: false,
      'onUpdate:consent': (consent: boolean) => wrapper.setProps({ consent }),
      busy: false,
      'onUpdate:busy': (busy: boolean) => wrapper.setProps({ busy }),
    },
    global: { plugins: [createPinia(), [PiniaColada, coladaOptions]] },
  })
}

async function open(): Promise<void> {
  start()
  await wrapper.find('[data-testid="method-document-add"]').trigger('click')
  await flushPromises()
}

const prop = (name: string): unknown => (wrapper.props() as Record<string, unknown>)[name]
const picked = (): unknown => prop('modelValue')
const radios = () => wrapper.findAll('.v-radio')
const removeButton = () => wrapper.find('[data-testid="method-document-remove"]')
const pick = (title: string) =>
  radios()
    .find((radio) => radio.text().startsWith(title))
    ?.trigger('click')

async function upload(): Promise<void> {
  const fields = wrapper.findAll('.v-input__field')
  for (const [i, value] of ['Diploma', 'KNU', '2015'].entries()) await fields[i]?.setValue(value)
  const input = wrapper.find('input[type="file"]')
  const file = new File(['%PDF-'], 'd.pdf', { type: 'application/pdf' })
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
}

function comeBack(): void {
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('the documents to pick from', () => {
  it('are asked for only once the master wants to attach one', async () => {
    start()
    await flushPromises()
    expect(mastersApi.getMyDocuments).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="method-document-add"]').trigger('click')
    await flushPromises()
    expect(radios()).toHaveLength(3)
    expect(picked()).toBeNull()
    expect(document.activeElement?.id).toBe('method-document-title')
  })

  it('say that they could not be read, and are read again on a tap', async () => {
    vi.mocked(mastersApi.getMyDocuments).mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await open()
    expect(radios()).toHaveLength(0)

    await wrapper.findComponent({ name: 'LoadErrorState' }).find('button').trigger('click')
    await flushPromises()
    expect(radios()).toHaveLength(3)
  })

  it('keep the pick through a background read, and lose it with the document', async () => {
    await open()
    await pick('Diploma sent')
    expect(picked()).toBe('sent')

    comeBack()
    await flushPromises()
    expect(mastersApi.getMyDocuments).toHaveBeenCalledTimes(2)
    expect(picked()).toBe('sent')

    vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents: [DRAFT] })
    comeBack()
    await flushPromises()
    expect(picked()).toBeNull()
  })
})

describe('a new document', () => {
  it('is the picked one, though a read begun before it answers without it', async () => {
    await open()
    let answer: (list: MasterDocumentListResponse) => void = () => {}
    vi.mocked(mastersApi.getMyDocuments).mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    )
    // The file picker closes: the page has the focus again.
    comeBack()
    await upload()
    await flushPromises()
    expect(picked()).toBe('new')

    answer({ documents: [SENT, DRAFT] })
    await flushPromises()
    expect(picked()).toBe('new')
    expect(radios()).toHaveLength(4)
  })

  it('sent while the list could not be read brings the whole list with it', async () => {
    vi.mocked(mastersApi.getMyDocuments).mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await open()
    vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents: [SENT, DRAFT, NEW] })
    await upload()
    await flushPromises()
    expect(picked()).toBe('new')
    expect(radios()).toHaveLength(4)
  })

  it('holds the request while it is on its way, and a refusal picks nothing', async () => {
    await open()
    let refuse: (error: unknown) => void = () => {}
    vi.mocked(mastersApi.uploadMyDocument).mockReturnValueOnce(
      new Promise((_resolve, reject) => (refuse = reject)),
    )
    await upload()
    expect(prop('busy')).toBe(true)

    refuse(new ApiResponseError(400, 'no', 'document_type_unsupported'))
    await flushPromises()
    expect(prop('busy')).toBe(false)
    expect(picked()).toBeNull()
    expect(wrapper.text()).toContain('masterScreens.masterApply.document.wrongFile')
  })
})

describe('deleting', () => {
  it('is for a picked draft, not for a document sent before', async () => {
    await open()
    await pick('Diploma sent')
    expect(removeButton().exists()).toBe(false)

    await pick('Diploma draft')
    // A double tap: the second one comes before the button is disabled.
    const button = removeButton().element as HTMLButtonElement
    button.click()
    button.click()
    await flushPromises()
    expect(mastersApi.deleteMyDocument).toHaveBeenCalledExactlyOnceWith('draft')
    expect(picked()).toBeNull()
    expect(radios()).toHaveLength(2)
  })

  it('a refused one leaves the document picked and says so', async () => {
    vi.mocked(mastersApi.deleteMyDocument).mockRejectedValue(new ApiResponseError(500, 'down'))
    await open()
    await pick('Diploma draft')
    await removeButton().trigger('click')
    await flushPromises()
    expect(picked()).toBe('draft')
    expect(prop('busy')).toBe(false)
    expect(wrapper.text()).toContain('masterScreens.masterApply.document.failed')

    await removeButton().trigger('click')
    await flushPromises()
    expect(mastersApi.deleteMyDocument).toHaveBeenCalledTimes(2)
  })
})
