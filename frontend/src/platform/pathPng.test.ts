import { afterEach, describe, expect, it, vi } from 'vitest'
import { pathPng } from './pathPng'

// =============================================================================
// One path as a PNG (FE-456). No test environment draws: what is checked is what
// the canvas is asked for. That a scanner reads the picture is checked in a
// real browser with a decoder (the PR).
// =============================================================================

const context = { fillStyle: '', fillRect: vi.fn(), scale: vi.fn(), fill: vi.fn() }

function canvasGives(given: { context: object | null; blob: Blob | null }) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => given.context,
    toBlob: (done: (blob: Blob | null) => void) => done(given.blob),
  }
  vi.stubGlobal('Path2D', class {})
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
    expect(context.scale).toHaveBeenLastCalledWith(pixels / side, pixels / side)
  })

  it.each([
    ['no canvas', { context: null, blob: new Blob() }, 'No canvas to draw on'],
    ['no picture', { context, blob: null }, 'The canvas gave no picture'],
  ])('fails with %s', async (_what, given, message) => {
    canvasGives(given)

    await expect(pathPng('M0 0h1v1h-1z', 41, 1024)).rejects.toThrow(message)
  })
})
