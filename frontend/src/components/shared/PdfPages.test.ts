// =============================================================================
// VELO Frontend -- PdfPages tests (FE-405)
// =============================================================================
//
// Which pages are drawn and freed as they come near the screen and leave it.
// happy-dom has no IntersectionObserver: the stand-in below lets a test say
// what is near.
// =============================================================================

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import PdfPages from '@/components/shared/PdfPages.vue'
import type { PdfFile } from '@/platform/pdf'

let tell: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void
const disconnect = vi.fn()
const draw = vi.fn<PdfFile['draw']>()
const failed = vi.fn()
let wrapper: VueWrapper

beforeEach(() => {
  disconnect.mockReset()
  failed.mockReset()
  draw.mockReset().mockImplementation(async (_page, canvas) => {
    canvas.width = 200
    canvas.height = 300
  })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof tell) {
        tell = callback
      }
      observe() {}
      disconnect = disconnect
    },
  )
  wrapper = mount(PdfPages, {
    props: {
      title: 'Diploma',
      onFailed: failed,
      file: { pages: 3, ratio: 1.5, draw, close: vi.fn() },
    },
  })
})

afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
})

const page = (n: number) => wrapper.findAll('canvas')[n - 1]?.element as HTMLCanvasElement
async function near(n: number, isIntersecting: boolean): Promise<void> {
  tell([{ target: page(n), isIntersecting }])
  await flushPromises()
}

it('draws a page once when it comes near, and only that page', async () => {
  await near(2, true)
  await near(2, true)
  expect(draw.mock.calls.map(([n]) => n)).toEqual([2])
  expect(page(2).getAttribute('aria-label')).toBe('Diploma, 2 / 3')
})

it('frees a page that left and draws it again when it is back', async () => {
  await near(1, true)
  await near(1, false)
  expect([page(1).width, page(1).height]).toEqual([0, 0])
  await near(1, true)
  expect(draw).toHaveBeenCalledTimes(2)
  expect(page(1).width).toBe(200)
})

it('frees a page that left while it was being drawn', async () => {
  let done!: () => void
  draw.mockImplementationOnce(async (_page, canvas) => {
    await new Promise<void>((resolve) => (done = resolve))
    canvas.width = 200
  })
  await near(1, true)
  await near(1, false)
  done()
  await flushPromises()
  expect(page(1).width).toBe(0)
})

it('a page that cannot be drawn is told to the parent; one cut off by the unmount is not', async () => {
  draw.mockRejectedValueOnce(new Error('broken'))
  await near(1, true)
  expect(failed).toHaveBeenCalledTimes(1)

  let fail!: (e: Error) => void
  draw.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
  await near(2, true)
  wrapper.unmount()
  fail(new Error('closed'))
  await flushPromises()
  expect(failed).toHaveBeenCalledTimes(1)
  expect(disconnect).toHaveBeenCalledTimes(1)
})
