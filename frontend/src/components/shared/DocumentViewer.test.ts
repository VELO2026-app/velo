// =============================================================================
// VELO Frontend -- DocumentViewer tests (FE-405, FE-406)
// =============================================================================
//
// The viewer over a stand-in `load` and a stand-in pdf.js (platform/pdf): what
// is shown for a picture, a PDF and every way a file cannot be shown, how the
// documents are turned, and that no file outlives its turn. The pages of a PDF
// are PdfPages.test.ts's.
//
// The words are the brand package's and the core has none, so the texts read
// here are the keys.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import DocumentViewer from '@/components/shared/DocumentViewer.vue'
import { ApiNetworkError, ApiResponseError } from '@/api/client'
import { openPdf, PdfUnreadableError, type PdfFile } from '@/platform/pdf'

vi.mock('@/platform/pdf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/pdf')>()),
  openPdf: vi.fn(),
}))

const DOCS = [
  { id: 'a', title: 'Diploma', content_type: 'image/jpeg' },
  { id: 'b', title: 'Course', content_type: 'application/pdf' },
  { id: 'c', title: 'Certificate', content_type: 'image/png' },
]

const load = vi.fn<(id: string) => Promise<Blob>>()
const revoked = vi.fn()
let wrapper: VueWrapper | null = null

function pdfFile(over: Partial<PdfFile> = {}): PdfFile {
  return { pages: 1, ratio: 1.4, draw: vi.fn(async () => {}), close: vi.fn(), ...over }
}

beforeEach(() => {
  load.mockReset().mockImplementation(async (id) => new Blob([id]))
  revoked.mockReset()
  vi.mocked(openPdf).mockReset().mockResolvedValue(pdfFile())
  let made = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++made}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoked)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(id: string | null = 'a', documents = DOCS): Promise<VueWrapper> {
  const mounted: VueWrapper = mount(DocumentViewer, {
    attachTo: document.body,
    props: {
      documents,
      load,
      modelValue: id,
      'onUpdate:modelValue': (value: string | null) => mounted.setProps({ modelValue: value }),
    },
  })
  wrapper = mounted
  await flushPromises()
  return mounted
}

const $ = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
const count = () => $('.doc-viewer__count')?.textContent
const image = () => $<HTMLImageElement>('.doc-viewer__image')
const shownId = () => (wrapper?.props() as { modelValue: string | null }).modelValue

function key(name: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  document.dispatchEvent(event)
  return event
}

function swipe(dx: number): void {
  const viewer = $('.doc-viewer')
  const at = (type: string, x: number) =>
    viewer?.dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: 0,
        pointerId: 1,
        isPrimary: true,
        bubbles: true,
      }),
    )
  at('pointerdown', 200)
  at('pointerup', 200 + dx)
}

describe('what is on the sheet', () => {
  it('is closed and asks for nothing until a document is named', async () => {
    await open(null)
    expect($('.doc-viewer')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it('a picture is shown with its title for a screen reader', async () => {
    await open('a')
    expect(load).toHaveBeenCalledExactlyOnceWith('a')
    expect([image()?.src, image()?.alt]).toEqual(['blob:1', 'Diploma'])
    expect(count()).toBe('1 / 3')
  })

  it('a PDF is drawn by its pages', async () => {
    vi.mocked(openPdf).mockResolvedValue(pdfFile({ pages: 3 }))
    await open('b')
    expect(document.body.querySelectorAll('.pdf-pages__page')).toHaveLength(3)
    expect(image()).toBeNull()
  })

  it('a loader stands while the file is on its way', async () => {
    load.mockReturnValue(new Promise(() => {}))
    await open('a')
    expect($('.doc-viewer .v-loader')).not.toBeNull()
  })

  it('a failed load offers a retry, and the retry shows the file', async () => {
    load.mockRejectedValueOnce(new ApiNetworkError())
    await open('a')
    expect($('.doc-viewer')?.textContent).toContain('Ошибка загрузки')

    $<HTMLButtonElement>('.doc-viewer__state button')?.click()
    await flushPromises()
    expect(image()?.src).toBe('blob:1')
  })

  it('a document taken back says so and offers no retry', async () => {
    load.mockRejectedValue(new ApiResponseError(404, 'x', 'document_not_found'))
    await open('a')
    expect($('.doc-viewer')?.textContent).toContain('education.viewer.gone')
    expect($('.doc-viewer__state button')).toBeNull()
  })

  it('a broken PDF and a broken picture say the file cannot be shown', async () => {
    vi.mocked(openPdf).mockRejectedValue(new PdfUnreadableError(new Error('x')))
    await open('b')
    expect($('.doc-viewer')?.textContent).toContain('education.viewer.unreadable')

    await wrapper?.setProps({ modelValue: 'a' })
    await flushPromises()
    image()?.dispatchEvent(new Event('error'))
    await flushPromises()
    expect($('.doc-viewer')?.textContent).toContain('education.viewer.unreadable')
  })

  it('a failed load of pdf.js itself can be tried again', async () => {
    vi.mocked(openPdf).mockRejectedValue(new TypeError('Failed to fetch module'))
    await open('b')
    expect($('.doc-viewer__state button')).not.toBeNull()
  })
})

describe('turning', () => {
  it('a swipe to the left goes on, to the right goes back, and stops at the ends', async () => {
    await open('a')
    swipe(100)
    await flushPromises()
    expect(shownId()).toBe('a')
    swipe(-100)
    await flushPromises()
    expect([shownId(), count()]).toEqual(['b', '2 / 3'])
    swipe(100)
    await flushPromises()
    expect(shownId()).toBe('a')
  })

  it('the arrow keys turn, but not one that was taken or belongs to an IME', async () => {
    await open('a')
    key('ArrowRight', { isComposing: true })
    await flushPromises()
    expect(shownId()).toBe('a')
    const taken = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true })
    taken.preventDefault()
    document.dispatchEvent(taken)
    await flushPromises()
    expect(shownId()).toBe('a')

    key('ArrowRight')
    await flushPromises()
    expect(shownId()).toBe('b')
    key('ArrowLeft')
    await flushPromises()
    expect(shownId()).toBe('a')
  })

  it('a single document has no dots', async () => {
    await open('a', DOCS.slice(0, 1))
    expect($('.v-pagination-dots')).toBeNull()
    expect(count()).toBe('1 / 1')
  })

  it('a slow answer for the document before is thrown away', async () => {
    let slow!: (blob: Blob) => void
    load.mockReturnValueOnce(new Promise((resolve) => (slow = resolve)))
    await open('a')
    await wrapper?.setProps({ modelValue: 'c' })
    await flushPromises()
    slow(new Blob(['late']))
    await flushPromises()
    expect([image()?.src, image()?.alt]).toEqual(['blob:1', 'Certificate'])
  })

  it('a late failure of the document before does not cover the one shown', async () => {
    let fail!: (e: Error) => void
    load.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
    await open('a')
    await wrapper?.setProps({ modelValue: 'c' })
    await flushPromises()
    fail(new ApiNetworkError())
    await flushPromises()
    expect(image()?.alt).toBe('Certificate')
  })

  it('a PDF opened after its turn is closed at once', async () => {
    let slow!: (file: PdfFile) => void
    const late = pdfFile()
    vi.mocked(openPdf).mockReturnValueOnce(new Promise((resolve) => (slow = resolve)))
    await open('b')
    await wrapper?.setProps({ modelValue: 'c' })
    slow(late)
    await flushPromises()
    expect(late.close).toHaveBeenCalledTimes(1)
    expect(image()?.alt).toBe('Certificate')
  })
})

describe('nothing outlives its turn', () => {
  it('the picture is dropped on the next turn, the PDF on closing', async () => {
    const file = pdfFile()
    vi.mocked(openPdf).mockResolvedValue(file)
    await open('a')
    await wrapper?.setProps({ modelValue: 'b' })
    await flushPromises()
    expect(revoked).toHaveBeenCalledExactlyOnceWith('blob:1')

    $<HTMLButtonElement>('.doc-viewer__close')?.click()
    await flushPromises()
    expect(shownId()).toBeNull()
    expect(file.close).toHaveBeenCalledTimes(1)
  })

  it('leaving the screen drops the file and the key listener', async () => {
    const on = vi.spyOn(document, 'addEventListener')
    const off = vi.spyOn(document, 'removeEventListener')
    const keys = (spy: typeof on | typeof off) =>
      new Set(spy.mock.calls.filter(([type]) => type === 'keydown').map(([, listener]) => listener))
    const mounted = await open('a')
    mounted.unmount()
    wrapper = null
    expect(revoked).toHaveBeenCalledWith('blob:1')
    expect(keys(on).size).toBeGreaterThan(0)
    expect(keys(off)).toEqual(keys(on))
  })

  it('a refreshed list keeps the document; one that left the list closes the viewer', async () => {
    await open('a')
    await wrapper?.setProps({ documents: DOCS.map((doc) => ({ ...doc })) })
    await flushPromises()
    expect(load).toHaveBeenCalledTimes(1)

    await wrapper?.setProps({ documents: DOCS.slice(1) })
    await flushPromises()
    expect(shownId()).toBeNull()
  })
})
