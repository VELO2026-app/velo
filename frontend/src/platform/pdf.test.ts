// =============================================================================
// VELO Frontend -- platform/pdf tests (FE-405)
// =============================================================================
//
// What openPdf owes its caller over a stand-in pdf.js: the size a page is drawn
// at, a broken file told apart from a library that did not load, the worker
// freed on every way out, and the decoders found by the names pdf.js asks for.
// That the real library draws a page is seen in a browser, not here.
// =============================================================================

import { beforeEach, expect, it, vi } from 'vitest'
import { openPdf, PdfUnreadableError } from '@/platform/pdf'

const pdfjs = vi.hoisted(() => ({
  getDocument: vi.fn(),
  destroyTask: vi.fn(async () => {}),
  destroyWorker: vi.fn(),
  terminate: vi.fn(),
  workers: [] as EventTarget[],
}))
const chunks = vi.hoisted(() => ({
  takeChunkError: vi.fn(),
  refreshBuildFiles: vi.fn(async () => {}),
}))
vi.mock('@/platform/chunk-reload', () => ({ ...chunks, buildFiles: () => ['/assets/pdf-1.js'] }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  PDFWorker: { create: () => ({ destroy: pdfjs.destroyWorker }) },
  getDocument: pdfjs.getDocument,
}))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.mjs?worker', () => ({
  default: class extends EventTarget {
    terminate = pdfjs.terminate
    constructor() {
      super()
      pdfjs.workers.push(this)
    }
  },
}))
vi.mock('pdfjs-dist/wasm/jbig2.wasm?url', () => ({ default: '/assets/jbig2-1.wasm' }))
vi.mock('pdfjs-dist/wasm/openjpeg.wasm?url', () => ({ default: '/assets/openjpeg-1.wasm' }))
vi.mock('pdfjs-dist/wasm/qcms_bg.wasm?url', () => ({ default: '/assets/qcms-1.wasm' }))

const render = vi.fn(() => ({ promise: Promise.resolve() }))
const page = {
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 900 * scale }),
  render,
  cleanup: vi.fn(),
}

function answer(promise: Promise<unknown>): void {
  promise.catch(() => {})
  pdfjs.getDocument.mockReturnValue({ promise, destroy: pdfjs.destroyTask })
}

const freed = () => [
  pdfjs.destroyTask.mock.calls.length,
  pdfjs.destroyWorker.mock.calls.length,
  pdfjs.terminate.mock.calls.length,
]

beforeEach(() => {
  vi.clearAllMocks()
  pdfjs.workers.length = 0
  answer(Promise.resolve({ numPages: 2, getPage: async () => page }))
})

it('tells the pages and their shape, and draws at the width asked for, at most twice as sharp', async () => {
  vi.stubGlobal('devicePixelRatio', 3)
  const file = await openPdf(new Blob(['%PDF-']))
  expect([file.pages, file.ratio]).toEqual([2, 1.5])

  const canvas = document.createElement('canvas')
  await file.draw(1, canvas, 300)
  expect([canvas.width, canvas.height]).toEqual([600, 900])
  expect(render).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

it('closing frees the document and its worker', async () => {
  const file = await openPdf(new Blob(['%PDF-']))
  expect(freed()).toEqual([0, 0, 0])
  file.close()
  await vi.waitFor(() => expect(freed()).toEqual([1, 1, 1]))
})

it('a file pdf.js refuses is unreadable, and nothing of it stays', async () => {
  answer(Promise.reject(new Error('No password given')))
  await expect(openPdf(new Blob(['x']))).rejects.toBeInstanceOf(PdfUnreadableError)
  await vi.waitFor(() => expect(freed()).toEqual([1, 1, 1]))
})

it('a worker that did not start is not the fault of the file, and nothing of it stays', async () => {
  answer(new Promise(() => {}))
  const opening = openPdf(new Blob(['%PDF-']))
  opening.catch(() => {})
  await vi.waitFor(() => expect(pdfjs.workers).toHaveLength(1))
  pdfjs.workers[0]?.dispatchEvent(new Event('error'))
  await expect(opening).rejects.toThrow('worker did not start')
  await expect(opening).rejects.not.toBeInstanceOf(PdfUnreadableError)
  await vi.waitFor(() => expect(freed()).toEqual([1, 1, 1]))
})

it('pdf.js gets a decoder by its name from the built address, and a refusal for the rest', async () => {
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2])))
  vi.stubGlobal('fetch', fetchMock)
  await openPdf(new Blob(['%PDF-']))
  const { BinaryDataFactory } = pdfjs.getDocument.mock.calls[0]?.[0] as {
    BinaryDataFactory: new () => { fetch: (q: { filename: string }) => Promise<Uint8Array> }
  }
  const files = new BinaryDataFactory()
  expect(await files.fetch({ filename: 'jbig2.wasm' })).toEqual(new Uint8Array([1, 2]))
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/assets/jbig2-1.wasm')
  await expect(files.fetch({ filename: 'font.pfb' })).rejects.toThrow('not shipped')

  fetchMock.mockResolvedValue(new Response('', { status: 404 }))
  await expect(files.fetch({ filename: 'openjpeg.wasm' })).rejects.toThrow('404')
  vi.unstubAllGlobals()
})

// Last: it leaves its own modules in the place of the decoders.
it('every lost chunk is taken for the Retry; lost again, it is left to the reload', async () => {
  vi.resetModules()
  vi.doMock('pdfjs-dist/wasm/jbig2.wasm?url', () => {
    throw new Error('lost jbig2')
  })
  vi.doMock('pdfjs-dist/wasm/openjpeg.wasm?url', () => {
    throw new Error('lost openjpeg')
  })
  const fresh = await import('@/platform/pdf')

  await expect(fresh.openPdf(new Blob(['x']))).rejects.not.toBeInstanceOf(fresh.PdfUnreadableError)
  await vi.waitFor(() => expect(chunks.takeChunkError).toHaveBeenCalledTimes(2))
  expect(chunks.refreshBuildFiles).not.toHaveBeenCalled()

  await expect(fresh.openPdf(new Blob(['x']))).rejects.toThrow()
  expect(chunks.refreshBuildFiles).toHaveBeenCalledExactlyOnceWith(['/assets/pdf-1.js'])
  expect(chunks.takeChunkError).toHaveBeenCalledTimes(2)

  vi.doMock('pdfjs-dist/wasm/jbig2.wasm?url', () => ({ default: '/j.wasm' }))
  vi.doMock('pdfjs-dist/wasm/openjpeg.wasm?url', () => ({ default: '/o.wasm' }))
  await fresh.openPdf(new Blob(['%PDF-']))
  await fresh.openPdf(new Blob(['%PDF-']))
  expect(chunks.refreshBuildFiles).toHaveBeenCalledTimes(2)
})
