import { describe, expect, it } from 'vitest'
import { dataCodewords, encodeQr, formatBits, versionBits } from './encode'
import { rsGenerator, rsRemainder } from './reedSolomon'
import { qrSvg } from './svgPath'
import { QR_REFERENCES } from './encode.test.fixture'

// =============================================================================
// The QR encoder (FE-293). Checked against published values of ISO/IEC 18004
// and against a reference encoder's matrices (encode.test.fixture.ts). That a
// phone reads the codes is checked outside the repo with a decoder: the PR
// carries the round-trip run.
// =============================================================================

const rowsOf = (modules: readonly (readonly boolean[])[]): string[] =>
  modules.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''))

describe('Reed-Solomon', () => {
  // ISO/IEC 18004 worked example: "HELLO WORLD", version 1-M (alphanumeric
  // mode): 16 data codewords and their 10 error-correction codewords.
  it('gives the published error correction of "HELLO WORLD" 1-M', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
    expect(rsRemainder(data, rsGenerator(10))).toEqual([
      196, 35, 39, 119, 235, 215, 231, 226, 93, 23,
    ])
  })
})

describe('data codewords', () => {
  it('writes the byte mode, the count, a terminator and the pad bytes', () => {
    // 0100 | 00000001 | 01100001 | 0000 -> 0x40 0x16 0x10, then EC/11 to 16.
    expect(dataCodewords(new TextEncoder().encode('a'), 1)).toEqual([
      0x40, 0x16, 0x10, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11,
      0xec,
    ])
  })
})

describe('format and version information', () => {
  // ISO/IEC 18004 annex C: level M, masks 0..7.
  it.each([
    [0, '101010000010010'],
    [3, '101101101001011'],
    [4, '100010111111001'],
    [7, '100101010100000'],
  ])('level M, mask %i: %s', (mask, bits) => {
    expect(formatBits(mask).toString(2).padStart(15, '0')).toBe(bits)
  })

  // ISO/IEC 18004 annex D.
  it.each([
    [7, '000111110010010100'],
    [10, '001010010011010011'],
  ])('version %i: %s', (version, bits) => {
    expect(versionBits(version).toString(2).padStart(18, '0')).toBe(bits)
  })
})

describe('encodeQr', () => {
  it.each(QR_REFERENCES)(
    '$text: the modules of the reference encoder (mask $mask)',
    ({ text, mask, rows }) => {
      const code = encodeQr(text, mask)
      expect(code?.size).toBe(rows.length)
      expect(rowsOf(code?.modules ?? [])).toEqual(rows)
    },
  )

  it.each([
    [14, 1],
    [15, 2],
    [152, 8],
    [153, 9],
    [180, 9],
    [181, 10],
    [213, 10],
  ])('%i bytes take version %i, the smallest that holds them', (length, version) => {
    const code = encodeQr('a'.repeat(length))
    expect(code?.version).toBe(version)
    expect(code?.size).toBe(17 + 4 * version)
  })

  it('refuses text past version 10 instead of drawing a wrong code', () => {
    expect(encodeQr('a'.repeat(214))).toBeNull()
  })

  it('counts UTF-8 bytes, not characters: 72 Cyrillic letters are 144 bytes', () => {
    expect(encodeQr('ж'.repeat(72))?.version).toBe(8)
  })

  it('picks one of the eight masks and draws the symbol it scored', () => {
    const auto = encodeQr('https://t.me/velo_app_bot')
    expect(auto?.mask).toBeGreaterThanOrEqual(0)
    expect(auto?.mask).toBeLessThanOrEqual(7)
    expect(auto?.modules).toEqual(encodeQr('https://t.me/velo_app_bot', auto?.mask)?.modules)
  })
})

describe('qrSvg', () => {
  it('draws one rectangle per dark run, shifted by the quiet zone', () => {
    const code = encodeQr('a', 0)
    if (!code) throw new Error('version 1 holds one byte')
    const { side, path } = qrSvg(code)
    expect(side).toBe(21 + 8)
    // The top row starts with the finder's seven dark modules.
    expect(path.startsWith('M4 4h7v1h-7z')).toBe(true)
    // As many rectangles as runs of dark modules.
    const runs = rowsOf(code.modules).reduce((n, row) => n + (row.match(/#+/g)?.length ?? 0), 0)
    expect(path.match(/M/g)?.length).toBe(runs)
  })
})
