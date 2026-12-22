import { afterEach, describe, expect, it, vi } from 'vitest'
import { pathPng } from './pathPng'

// =============================================================================
// One path as a PNG (FE-456). No test environment draws: what is checked is what
// the canvas is asked for. That a scanner reads the picture was checked
// by hand: a real browser and a decoder.
// =============================================================================

/** What was drawn, in order, each with the colour of that moment. */
let drawn: unknown[][] = []
const context = {
  fillStyle: '',
  scale: (x: number, y: number) => drawn.push(['scale', x, y]),
  fillRect: (...box: number[]) => drawn.push(['ground', context.fillStyle, ...box]),
  fill: (path: { d: string }) => drawn.push(['path', context.fillStyle, path.d]),
}

function canvasGives(given: { context: object | null; blob: Blob | null }) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => given.context,
    toBlob: (done: (blob: Blob | null) => void) => done(given.blob),
  }
  drawn = []
  vi.stubGlobal(
    'Path2D',
    class {
      constructor(readonly d: string) {}
    },
  )
  vi.stubGlobal('document', { createElement: () => canvas })
  return canvas
}

afterEach(() => vi.unstubAllGlobals())

describe('pathPng', () => {
  it.each([
    [41, 1024, 1025],
    [32, 1024, 1024],
  ])('a side of %i units, at least %i px: %i px', async (side, least, pixels) => {
    const blob = new Blob(['png'])
    const canvas = canvasGives({ context, blob })

    expect(await pathPng('M0 0h1v1h-1z', side, least)).toBe(blob)

    expect([canvas.width, canvas.height]).toEqual([pixels, pixels])
    expect(drawn).toEqual([
      ['scale', pixels / side, pixels / side],
      ['ground', 'white', 0, 0, side, side],
      ['path', 'black', 'M0 0h1v1h-1z'],
    ])
  })

  it.each([
    ['no canvas', { context: null, blob: new Blob() }, 'No canvas to draw on'],
    ['no picture', { context, blob: null }, 'The canvas gave no picture'],
  ])('fails with %s', async (_what, given, message) => {
    canvasGives(given)

    await expect(pathPng('M0 0h1v1h-1z', 41, 1024)).rejects.toThrow(message)
  })
})
