// =============================================================================
// VELO Frontend -- MasterDocumentsCard tests (FE-406)
// =============================================================================
//
// The documents on the master's card over a real Colada cache that holds the
// card, as the screen does; `@/api/admin` is the stand-in server. A change is
// read from the card right after the answer, before any refetch.
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada, useQuery } from '@pinia/colada'
import MasterDocumentsCard from '@/components/console/people/MasterDocumentsCard.vue'
import * as adminApi from '@/api/admin'
import type { AdminMasterDetail } from '@/api/admin'
import * as settingsApi from '@/api/adminSettings'
import { ApiResponseError } from '@/api/client'
import type { AdminMasterDocumentResponse, AdminSettings } from '@/api/types'
import { adminMasterQuery } from '@/composables/queries/admin'
import { coladaOptions } from '@/composables/queries/setup'

vi.mock('@/api/admin')
vi.mock('@/api/adminSettings')
vi.mock('@/api/taxonomy', () => ({ getActiveTaxonomy: vi.fn(async () => ({ directions: [] })) }))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

const KEY = 'masterScreens.masterApply.document'

function doc(
  id: string,
  over: Partial<AdminMasterDocumentResponse> = {},
): AdminMasterDocumentResponse {
  return {
    id,
    title: `Diploma ${id}`,
    institution: 'KNU',
    year: 2019,
    content_type: 'image/jpeg',
    size_bytes: 10,
    status: 'on_review',
    created_at: '2026-12-22T10:00:00Z',
    ...over,
  } as AdminMasterDocumentResponse
}

let server: AdminMasterDocumentResponse[]
let wrapper: VueWrapper | null = null

function settings(required: boolean, shown: boolean): void {
  vi.mocked(settingsApi.getAdminSettings).mockResolvedValue({
    education_document_required: required,
    education_documents_public: shown,
  } as AdminSettings)
}

beforeEach(() => {
  server = [doc('1'), doc('2', { status: 'verified' })]
  vi.mocked(adminApi.getMasterById)
    .mockReset()
    .mockImplementation(async () => ({ id: 'm1', documents: server }) as AdminMasterDetail)
  vi.mocked(adminApi.setMasterDocumentVerified).mockReset()
  vi.mocked(adminApi.uploadMasterDocument).mockReset()
  vi.mocked(adminApi.deleteMasterDocument).mockReset().mockResolvedValue(undefined)
  vi.mocked(adminApi.getMasterDocumentFile)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(settingsApi.getAdminSettings).mockReset()
  settings(false, false)
  toastError.mockReset()
  toastSuccess.mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

async function open(readonly = false): Promise<VueWrapper> {
  const pinia = createPinia()
  setActivePinia(pinia)
  const Screen = defineComponent({
    setup() {
      const query = useQuery(() => adminMasterQuery('m1'))
      return () =>
        query.data.value ? h(MasterDocumentsCard, { master: query.data.value, readonly }) : h('i')
    },
  })
  wrapper = mount(Screen, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
  // The first read of the file also imports the taxonomy helper.
  await vi.waitFor(() => expect(wrapper?.find('i').exists()).toBe(false))
  await flushPromises()
  return wrapper
}

/** The refetch after a change never answers: what is on screen is the change itself. */
function freezeRefetch(): void {
  vi.mocked(adminApi.getMasterById).mockReturnValue(new Promise(() => {}))
}

const list = (w: VueWrapper) =>
  w
    .findAll('.edu-row')
    .map((row) => [
      row.find('.v-list-row__title').text(),
      row.find('.v-badge').text().replace('education.status.', ''),
    ])
async function press(w: VueWrapper, what: string, row = 0): Promise<void> {
  await w.findAll(`[data-testid="document-${what}"]`)[row]?.trigger('click')
  await flushPromises()
}
async function pick(w: VueWrapper): Promise<File> {
  const file = new File(['%PDF-'], 'd.pdf', { type: 'application/pdf' })
  const input = w.find('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
  return file
}
async function confirmDialog(): Promise<void> {
  const buttons = document.body.querySelectorAll<HTMLButtonElement>('.v-confirm__actions button')
  Array.from(buttons)
    .find((button) => button.textContent?.trim() === 'Удалить')
    ?.click()
  await flushPromises()
}

describe('when the card is there', () => {
  const card = (w: VueWrapper) => w.find('[data-testid="master-documents"]').exists()

  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
  ])('no documents, asked for %s, shown to clients %s: %s', async (required, shown, there) => {
    server = []
    settings(required, shown)
    const w = await open()
    expect(card(w)).toBe(there)
    expect(w.text().includes('education.admin.none')).toBe(there)
  })

  it('documents keep it with both settings off, and nothing is asked about them', async () => {
    const w = await open()
    expect(list(w)).toEqual([
      ['Diploma 1', 'onReview'],
      ['Diploma 2', 'verified'],
    ])
    expect(settingsApi.getAdminSettings).not.toHaveBeenCalled()
  })

  it('settings that could not be read say so with a retry, not with an absent card', async () => {
    server = []
    vi.mocked(settingsApi.getAdminSettings).mockRejectedValueOnce(new Error('offline'))
    settings(false, false)
    const w = await open()
    expect(w.find('[data-testid="screen-error"]').exists()).toBe(true)
    expect(w.text()).not.toContain('education.admin.none')

    await w.find('[data-testid="screen-error"] button').trigger('click')
    await flushPromises()
    expect(card(w)).toBe(false)
  })

  it('a reader sees and opens the documents and changes nothing', async () => {
    const w = await open(true)
    expect(w.findAll('[data-testid^="document-"]')).toHaveLength(0)
    await w.find('.v-list-row').trigger('click')
    await flushPromises()
    expect(adminApi.getMasterDocumentFile).toHaveBeenCalledExactlyOnceWith('m1', '1')
  })

  it('a reader of a master without documents has no card, whatever the settings', async () => {
    server = []
    settings(true, true)
    expect(card(await open(true))).toBe(false)
  })
})

describe('the mark', () => {
  it('is put on one and taken off another, each in its place', async () => {
    vi.mocked(adminApi.setMasterDocumentVerified).mockImplementation(async (_user, id, verified) =>
      doc(id, { status: verified ? 'verified' : 'on_review' }),
    )
    const w = await open()
    freezeRefetch()
    await press(w, 'verify', 0)
    expect(adminApi.setMasterDocumentVerified).toHaveBeenLastCalledWith('m1', '1', true)
    await press(w, 'verify', 1)
    expect(adminApi.setMasterDocumentVerified).toHaveBeenLastCalledWith('m1', '2', false)
    expect(list(w)).toEqual([
      ['Diploma 1', 'verified'],
      ['Diploma 2', 'onReview'],
    ])
    expect(toastSuccess).toHaveBeenCalledTimes(2)
  })

  it('one change at a time', async () => {
    vi.mocked(adminApi.setMasterDocumentVerified).mockReturnValue(new Promise(() => {}))
    const w = await open()
    await press(w, 'verify', 0)
    const buttons = w.findAll('[data-testid^="document-"]')
    expect(buttons.every((button) => button.attributes('disabled') !== undefined)).toBe(true)
  })

  it('a document that is gone is said, and the card is read again', async () => {
    vi.mocked(adminApi.setMasterDocumentVerified).mockRejectedValue(
      new ApiResponseError(404, 'x', 'document_not_found'),
    )
    const w = await open()
    server = [doc('2', { status: 'verified' })]
    await press(w, 'verify', 0)
    expect(toastError).toHaveBeenCalledExactlyOnceWith(`${KEY}.failed`)
    expect(list(w)).toEqual([['Diploma 2', 'verified']])
  })

  it('a server that failed keeps the card as it is', async () => {
    vi.mocked(adminApi.setMasterDocumentVerified).mockRejectedValue(
      new ApiResponseError(503, 'x', 'storage_unavailable'),
    )
    const w = await open()
    await press(w, 'verify', 0)
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(adminApi.getMasterById).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="document-verify"]').attributes('disabled')).toBeUndefined()
  })
})

describe('a new file', () => {
  it('takes the place of the document it replaces, on review, with its caption', async () => {
    vi.mocked(adminApi.uploadMasterDocument).mockResolvedValue(doc('3'))
    const w = await open()
    freezeRefetch()
    await press(w, 'replace', 1)
    const file = await pick(w)
    expect(adminApi.uploadMasterDocument).toHaveBeenCalledExactlyOnceWith(
      'm1',
      file,
      { title: 'Diploma 2', institution: 'KNU', year: 2019 },
      '2',
    )
    expect(list(w)).toEqual([
      ['Diploma 1', 'onReview'],
      ['Diploma 3', 'onReview'],
    ])
    expect(w.find('.edu-form').exists()).toBe(false)
    expect(w.find('[data-testid="document-verify"]').attributes('disabled')).toBeUndefined()
  })

  it('is added beside the others from an empty form', async () => {
    vi.mocked(adminApi.uploadMasterDocument).mockResolvedValue(doc('3'))
    const w = await open()
    freezeRefetch()
    await press(w, 'add')
    const fields = w.findAll('.v-input__field')
    expect(fields.map((field) => (field.element as HTMLInputElement).value)).toEqual(['', '', ''])
    for (const [i, value] of ['T', 'I', '2020'].entries()) await fields[i]?.setValue(value)
    await pick(w)
    expect(vi.mocked(adminApi.uploadMasterDocument).mock.calls[0]?.slice(2)).toEqual([
      { title: 'T', institution: 'I', year: 2020 },
      undefined,
    ])
    expect(list(w)).toHaveLength(3)
    expect(w.find('.edu-form').exists()).toBe(false)
  })

  it('refused: the reason under the form, the form open', async () => {
    vi.mocked(adminApi.uploadMasterDocument).mockRejectedValue(
      new ApiResponseError(400, 'x', 'document_type_unsupported'),
    )
    const w = await open()
    await press(w, 'replace', 0)
    await pick(w)
    expect(w.find('.master-documents__form').text()).toContain(`${KEY}.wrongFile`)
    expect(list(w)).toHaveLength(2)
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('for a document that is gone: said, the card is read again and the form closes', async () => {
    vi.mocked(adminApi.uploadMasterDocument).mockRejectedValue(
      new ApiResponseError(404, 'x', 'document_not_found'),
    )
    const w = await open()
    await press(w, 'replace', 0)
    server = [doc('2')]
    await pick(w)
    expect(toastError).toHaveBeenCalledExactlyOnceWith(`${KEY}.failed`)
    expect(list(w)).toEqual([['Diploma 2', 'onReview']])
    expect(w.find('.edu-form').exists()).toBe(false)
  })

  it('on its way while another admin deletes the last document: the card stays and is usable after', async () => {
    server = [doc('1')]
    let answer!: (doc: AdminMasterDocumentResponse) => void
    vi.mocked(adminApi.uploadMasterDocument).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )
    const w = await open()
    await press(w, 'replace', 0)
    await pick(w)
    server = []
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(list(w)).toEqual([]))
    expect(w.find('.edu-form').exists()).toBe(true)

    server = [doc('3')]
    answer(doc('3'))
    await flushPromises()
    expect(list(w)).toEqual([['Diploma 3', 'onReview']])
    expect(w.find('[data-testid="document-verify"]').attributes('disabled')).toBeUndefined()
  })

  it('the form of a document that left the list closes', async () => {
    vi.mocked(adminApi.setMasterDocumentVerified).mockRejectedValue(
      new ApiResponseError(404, 'x', 'document_not_found'),
    )
    const w = await open()
    await press(w, 'replace', 0)
    server = [doc('2')]
    await press(w, 'verify', 0)
    expect(w.find('.edu-form').exists()).toBe(false)
  })
})

describe('a return to the app', () => {
  it('shows what another admin did and keeps the form being filled in', async () => {
    const w = await open()
    await press(w, 'replace', 1)
    await w.findAll('.v-input__field')[0]?.setValue('Typed')
    server = [doc('1', { status: 'verified' }), doc('2')]
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() =>
      expect(list(w)).toEqual([
        ['Diploma 1', 'verified'],
        ['Diploma 2', 'onReview'],
      ]),
    )
    const typed = w.findAll('.v-input__field')[0]?.element as HTMLInputElement
    expect(typed.value).toBe('Typed')
  })
})

describe('deleting', () => {
  it('asks first, then takes the document off the card', async () => {
    const w = await open()
    freezeRefetch()
    await press(w, 'remove', 0)
    expect(adminApi.deleteMasterDocument).not.toHaveBeenCalled()
    await confirmDialog()
    expect(adminApi.deleteMasterDocument).toHaveBeenCalledExactlyOnceWith('m1', '1')
    expect(list(w)).toEqual([['Diploma 2', 'verified']])
  })
})
