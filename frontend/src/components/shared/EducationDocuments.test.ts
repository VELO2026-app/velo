// =============================================================================
// VELO Frontend -- EducationDocuments tests (BE-137)
// =============================================================================
//
// The documents of a master's application against the mocked @/api/masters: the
// caption goes first, a picked file is sent at once, every refusal of the
// server has its words, a draft can be deleted and a sent document cannot.
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys (what an instance without a package shows).
// =============================================================================

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import EducationDocuments from '@/components/shared/EducationDocuments.vue'
import * as mastersApi from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import type { MasterDocumentResponse } from '@/api/types'

vi.mock('@/api/masters')

const KEY = 'masterScreens.masterApply.document'

function document_(over: Partial<MasterDocumentResponse> = {}): MasterDocumentResponse {
  return {
    id: 'd1',
    title: 'Diploma',
    institution: 'KNU',
    year: 2015,
    content_type: 'application/pdf',
    size_bytes: 10,
    status: 'draft',
    created_at: '2026-12-22T10:00:00Z',
    ...over,
  }
}

const PDF = new File(['%PDF-'], 'd.pdf', { type: 'application/pdf' })

beforeEach(() => {
  vi.mocked(mastersApi.getMyDocuments).mockReset().mockResolvedValue({ documents: [] })
  vi.mocked(mastersApi.uploadMyDocument).mockReset().mockResolvedValue(document_())
  vi.mocked(mastersApi.deleteMyDocument).mockReset().mockResolvedValue(undefined)
})

async function open(
  documents: MasterDocumentResponse[] | null = null,
  error = '',
): Promise<VueWrapper> {
  const wrapper: VueWrapper = mount(EducationDocuments, {
    props: {
      modelValue: documents,
      error,
      'onUpdate:modelValue': (value: MasterDocumentResponse[] | null) =>
        wrapper.setProps({ modelValue: value }),
    },
  })
  await flushPromises()
  return wrapper
}

async function fill(wrapper: VueWrapper, title: string, place: string, year: string) {
  const fields = wrapper.findAll('.v-input__field')
  for (const [i, value] of [title, place, year].entries()) await fields[i]?.setValue(value)
}

/** Tap the zone; true when it opened the file picker. */
async function tapZone(wrapper: VueWrapper): Promise<boolean> {
  const input = wrapper.find('input[type="file"]').element as HTMLInputElement
  const click = vi.spyOn(input, 'click').mockImplementation(() => {})
  await wrapper.find('.edu-form__upload').trigger('click')
  const opened = click.mock.calls.length > 0
  click.mockRestore()
  return opened
}

async function pick(wrapper: VueWrapper, file: File): Promise<void> {
  const input = wrapper.find('input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await flushPromises()
}

function problem(wrapper: VueWrapper): string {
  const row = wrapper.find('.edu-docs > .v-field-error--open')
  return row.exists() ? row.text() : ''
}

describe('the list', () => {
  it('shows what the server holds; only a draft can be deleted', async () => {
    vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({
      documents: [document_({ id: 'sent', title: 'Old', status: 'on_review' }), document_()],
    })
    const wrapper = await open()
    const rows = wrapper.findAll('.edu-docs__row')
    expect(rows.map((r) => r.text())).toEqual(['Old, KNU, 2015', 'Diploma, KNU, 2015'])
    expect(rows.map((r) => r.find('button').exists())).toEqual([false, true])

    await rows[1]?.find('button').trigger('click')
    await flushPromises()
    expect(mastersApi.deleteMyDocument).toHaveBeenCalledWith('d1')
    expect(wrapper.findAll('.edu-docs__row')).toHaveLength(1)
  })

  it('stays not known when it did not load', async () => {
    vi.mocked(mastersApi.getMyDocuments).mockRejectedValue(new Error('offline'))
    const wrapper = await open()
    expect(wrapper.props()).toMatchObject({ modelValue: null })
  })

  it('is not asked for again when the caller holds it (back to the step)', async () => {
    const wrapper = await open([document_()])
    expect(mastersApi.getMyDocuments).not.toHaveBeenCalled()
    expect(wrapper.findAll('.edu-docs__row')).toHaveLength(1)
  })

  it('keeps the draft the server did not delete', async () => {
    vi.mocked(mastersApi.deleteMyDocument).mockRejectedValue(new Error('offline'))
    const wrapper = await open([document_()])
    await wrapper.find('.edu-docs__remove').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.edu-docs__row')).toHaveLength(1)
    expect(problem(wrapper)).toBe(`${KEY}.failed`)
  })
})

describe('the caption goes first', () => {
  const next = String(new Date().getFullYear() + 1)
  it.each([
    ['', 'KNU', '2015', 'fillCaption'],
    ['Diploma', '  ', '2015', 'fillCaption'],
    ['Diploma', 'KNU', '', 'fillCaption'],
    ['Diploma', 'KNU', '1899', 'wrongYear'],
    // Digits only (FE-550): "2e3" holds "23", never the year 2000.
    ['Diploma', 'KNU', '2e3', 'wrongYear'],
    ['Diploma', 'KNU', next, 'wrongYear'],
  ])('%j, %j, %j: %s, no picker', async (title, place, year, key) => {
    const wrapper = await open()
    await fill(wrapper, title, place, year)
    expect(await tapZone(wrapper)).toBe(false)
    expect(problem(wrapper)).toBe(`${KEY}.${key}`)
  })

  it('keeps the digits of a pasted year (FE-550): no native maxlength to cut it first', async () => {
    const wrapper = await open()
    const year = wrapper.findAll('.v-input__field')[2]

    await year?.setValue(' 2015 г.')

    expect((year?.element as HTMLInputElement).value).toBe('2015')
    expect(year?.attributes('maxlength')).toBeUndefined()
  })

  it('a whole one opens the picker', async () => {
    const wrapper = await open()
    await fill(wrapper, 'Diploma', 'KNU', String(new Date().getFullYear()))
    expect(await tapZone(wrapper)).toBe(true)
    expect(problem(wrapper)).toBe('')
  })
})

describe('the file', () => {
  it('is sent as soon as it is picked, trimmed caption, and the form is ready for the next', async () => {
    const wrapper = await open()
    await fill(wrapper, ' Diploma ', ' KNU ', '2015')
    await pick(wrapper, PDF)

    expect(mastersApi.uploadMyDocument).toHaveBeenCalledTimes(1)
    expect(mastersApi.uploadMyDocument).toHaveBeenCalledWith(PDF, {
      title: 'Diploma',
      institution: 'KNU',
      year: 2015,
    })
    expect(wrapper.findAll('.edu-docs__row')).toHaveLength(1)
    const left = wrapper
      .findAll('.v-input__field')
      .map((f) => (f.element as HTMLInputElement).value)
    expect(left).toEqual(['', '', ''])
  })

  it('over 10 MB does not travel', async () => {
    const wrapper = await open()
    await fill(wrapper, 'Diploma', 'KNU', '2015')
    const big = new File(['x'], 'big.pdf')
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 })
    await pick(wrapper, big)
    expect(mastersApi.uploadMyDocument).not.toHaveBeenCalled()
    expect(problem(wrapper)).toBe(`${KEY}.tooLarge`)
  })

  it.each([
    ['document_empty', 'wrongFile'],
    ['document_type_unsupported', 'wrongFile'],
    ['document_too_large', 'tooLarge'],
    ['documents_limit', 'tooMany'],
    ['storage_unavailable', 'failed'],
  ])('refused with %s: %s, the caption kept', async (code, key) => {
    vi.mocked(mastersApi.uploadMyDocument).mockRejectedValue(new ApiResponseError(400, 'x', code))
    const wrapper = await open()
    await fill(wrapper, 'Diploma', 'KNU', '2015')
    await pick(wrapper, PDF)
    expect(problem(wrapper)).toBe(`${KEY}.${key}`)
    expect(wrapper.findAll('.edu-docs__row')).toHaveLength(0)
    expect((wrapper.find('.v-input__field').element as HTMLInputElement).value).toBe('Diploma')
  })

  it('a second one waits for the first', async () => {
    let done!: (value: MasterDocumentResponse) => void
    vi.mocked(mastersApi.uploadMyDocument).mockReturnValue(new Promise((r) => (done = r)))
    const wrapper = await open()
    await fill(wrapper, 'Diploma', 'KNU', '2015')
    await pick(wrapper, PDF)
    expect(wrapper.find('.edu-form__upload').attributes('disabled')).toBeDefined()
    await pick(wrapper, PDF)
    expect(mastersApi.uploadMyDocument).toHaveBeenCalledTimes(1)
    done(document_())
    await flushPromises()
    expect(wrapper.find('.edu-form__upload').attributes('disabled')).toBeUndefined()
  })
})

it("shows the caller's message when it has none of its own", async () => {
  expect(problem(await open([], 'one is required'))).toBe('one is required')
})
