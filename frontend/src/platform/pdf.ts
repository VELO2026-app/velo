// =============================================================================
// VELO Frontend -- drawing a PDF (FE-405)
// =============================================================================
//
// The one place that knows pdf.js. A phone's webview has no PDF viewer of its
// own (Android shows nothing in an iframe, iOS only the first page), so the
// pages of a document are drawn on canvases.
//
// LAZY, ON PURPOSE. The library, its worker and the decoders are about 2 MB:
// they load when a PDF is opened, never with a screen, and stay out of the
// service worker's precache (vite.config.ts, globIgnores 'pdf-*').
//
// THE LEGACY BUILD: the modern one calls platform features that the webviews
// people have do not all ship; the legacy build carries the polyfills.
//
// THE DECODERS (jbig2, openjpeg, qcms) are wasm files the worker asks for by
// name. Office scanners write JBIG2 and JPEG 2000, and without them such a
// scan is a blank page. The build hashes the files' names, so WasmFiles maps
// the name asked for to the built address.
//
// A LOST CHUNK is the viewer's to say, with its Retry: the page is not
// reloaded under the person for it (chunk-reload.ts). The Retry asks the server
// for the build's files first, or WebKit repeats the failure it remembers. A
// chunk lost again is not taken: a deploy removed it, and only the reload brings
// the build that has it.
// =============================================================================

import { buildFiles, refreshBuildFiles, takeChunkError } from './chunk-reload'
import { host } from './host'

/** The file is not a PDF pdf.js can read: broken, or closed with a password. */
export class PdfUnreadableError extends Error {
  constructor(cause: unknown) {
    super('The PDF cannot be read', { cause })
    this.name = 'PdfUnreadableError'
  }
}

/** An opened PDF. `close()` it when it leaves the screen: it holds a worker. */
export interface PdfFile {
  /** How many pages it has. */
  pages: number
  /** Height over width of the first page: the room a page takes before it is drawn. */
  ratio: number
  /**
   * Draw one page on a canvas, sharp for the screen's pixels.
   *
   * @param page - 1-based page number
   * @param canvas - gets the page's size in device pixels; its CSS size is the caller's
   * @param width - the CSS width the page is shown at
   */
  draw: (page: number, canvas: HTMLCanvasElement, width: number) => Promise<void>
  /** Free the document and its worker. */
  close: () => void
}

/** Sharper than this a page only costs memory. */
const MAX_PIXEL_RATIO = 2

/** A chunk of the library did not load the last time it was asked for. */
let chunkLost = false

/** The library with its worker and the decoders' addresses, loaded on the first PDF. */
async function loadLibrary() {
  const retry = chunkLost
  if (retry) {
    await refreshBuildFiles(buildFiles(host.document, host.location.origin))
  }
  // Each of them: Vite reports every lost chunk, and one left untaken reloads the page.
  const chunk = <T>(loading: Promise<T>): Promise<T> =>
    loading.catch((e: unknown) => {
      chunkLost = true
      if (!retry) takeChunkError(e)
      throw e
    })
  const [pdfjs, { default: PdfWorker }, jbig2, openjpeg, qcms] = await Promise.all([
    chunk(import('pdfjs-dist/legacy/build/pdf.mjs')),
    chunk(import('pdfjs-dist/legacy/build/pdf.worker.mjs?worker')),
    chunk(import('pdfjs-dist/wasm/jbig2.wasm?url')),
    chunk(import('pdfjs-dist/wasm/openjpeg.wasm?url')),
    chunk(import('pdfjs-dist/wasm/qcms_bg.wasm?url')),
  ])
  chunkLost = false
  const files: Record<string, string> = {
    'jbig2.wasm': jbig2.default,
    'openjpeg.wasm': openjpeg.default,
    'qcms_bg.wasm': qcms.default,
  }
  /** pdf.js asks it for a file by kind and name; a rejection makes pdf.js do without. */
  class WasmFiles {
    async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
      const url = files[filename]
      if (url === undefined) throw new Error(`pdf: ${filename} is not shipped`)
      // eslint-disable-next-line velo-api/no-headers-outside-api -- the build's own files: no header, not the API
      const response = await fetch(url)
      if (!response.ok) throw new Error(`pdf: ${filename} answered ${response.status}`)
      return new Uint8Array(await response.arrayBuffer())
    }
  }
  return { pdfjs, PdfWorker, WasmFiles }
}

/**
 * Open a PDF.
 *
 * @param blob - the file's bytes
 * @throws PdfUnreadableError -- the file itself is at fault, a retry cannot help;
 *   any other error is a failed load of the library or its worker
 */
export async function openPdf(blob: Blob): Promise<PdfFile> {
  const [{ pdfjs, PdfWorker, WasmFiles }, bytes] = await Promise.all([
    loadLibrary(),
    blob.arrayBuffer(),
  ])
  const port = new PdfWorker()
  // pdf.js waits for its worker for ever: a script that did not load only says
  // so here.
  let workerFailed = false
  const failure = new Promise<never>((_resolve, reject) => {
    port.addEventListener('error', () => {
      workerFailed = true
      reject(new Error('pdf: the worker did not start'))
    })
  })
  failure.catch(() => {})
  const worker = pdfjs.PDFWorker.create({ port })
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    worker,
    BinaryDataFactory: WasmFiles,
    useWorkerFetch: false,
  })
  const close = (): void => {
    void task.destroy().finally(() => {
      worker.destroy()
      port.terminate()
    })
  }
  try {
    const document = await Promise.race([task.promise, failure])
    const first = (await document.getPage(1)).getViewport({ scale: 1 })
    return {
      pages: document.numPages,
      ratio: first.height / first.width,
      async draw(number, canvas, width) {
        const page = await document.getPage(number)
        const pixels = width * Math.min(host.devicePixelRatio || 1, MAX_PIXEL_RATIO)
        const viewport = page.getViewport({
          scale: pixels / page.getViewport({ scale: 1 }).width,
        })
        canvas.width = Math.round(viewport.width)
        canvas.height = Math.round(viewport.height)
        await page.render({ canvas, viewport }).promise
        page.cleanup()
      },
      close,
    }
  } catch (e) {
    close()
    throw workerFailed ? e : new PdfUnreadableError(e)
  }
}
