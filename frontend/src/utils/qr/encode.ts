// =============================================================================
// VELO Frontend -- QR code encoder (FE-293)
// =============================================================================
//
// Our own encoder, no dependency (owner 1.12): the web stub shows the bot's
// link as a QR code. Pure TypeScript, no DOM: text in, a matrix of modules
// out (svgPath.ts draws it).
//
// Scope, ISO/IEC 18004:2015 as far as the stub needs it:
//   - byte mode, the text as UTF-8 (section 7.4.5);
//   - error correction level M, ~15 % of the symbol recoverable;
//   - versions 1-10 (21x21 .. 57x57 modules), up to 213 bytes -- a t.me link
//     to a 32-character bot name is 45 bytes, version 3;
//   - the mask chosen by the four penalty rules (section 7.8.3), the lowest
//     mask number on a tie.
// Longer text returns null: the caller shows no code rather than a wrong one.
//
// The layout follows Project Nayuki's reference QR generator (MIT), the
// readable rendering of the standard most libraries are checked against.
// =============================================================================

import { rsGenerator, rsRemainder } from './reedSolomon'

/** An encoded symbol: `modules[y][x]` is true for a dark module. */
export interface QrCode {
  /** The version, 1..10: the symbol is 17 + 4 * version modules wide. */
  readonly version: number
  /** The width and height in modules, without the quiet zone. */
  readonly size: number
  /** The data mask applied, 0..7. */
  readonly mask: number
  /** Rows of modules, top to bottom; true is dark. */
  readonly modules: readonly (readonly boolean[])[]
}

/** The highest version this encoder builds. */
export const QR_MAX_VERSION = 10

/**
 * Level M block structure per version (ISO/IEC 18004 table 9): codewords
 * of error correction per block, then [blocks, data codewords per block]
 * of the first group and of the second (0 blocks when there is none).
 */
const BLOCKS_M: readonly (readonly [number, number, number, number, number])[] = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
]

/** Alignment pattern centres per version (ISO/IEC 18004 annex E). */
const ALIGNMENT: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]

/** Level M in the format information (ISO/IEC 18004 table 12). */
const FORMAT_BITS_M = 0b00

/** Byte mode indicator (ISO/IEC 18004 table 2). */
const MODE_BYTE = 0b0100

/** Penalty weights N1..N4 (ISO/IEC 18004 section 7.8.3.1). */
const N1 = 3
const N2 = 3
const N3 = 40
const N4 = 10

/** The block structure of a version at level M. */
function blocksOf(version: number): {
  ecPerBlock: number
  blocks: number[]
} {
  const [ecPerBlock, count1, data1, count2, data2] = BLOCKS_M[version - 1] ?? [0, 0, 0, 0, 0]
  return {
    ecPerBlock,
    blocks: [
      ...Array.from({ length: count1 }, () => data1),
      ...Array.from({ length: count2 }, () => data2),
    ],
  }
}

/** The data codewords a version holds at level M. */
function dataCapacity(version: number): number {
  return blocksOf(version).blocks.reduce((sum, n) => sum + n, 0)
}

/** Bits of the character count indicator in byte mode (table 3). */
function countBits(version: number): number {
  return version < 10 ? 8 : 16
}

/** The smallest version that holds `length` bytes, or null. */
function smallestVersion(length: number): number | null {
  for (let version = 1; version <= QR_MAX_VERSION; version++) {
    const bits = 4 + countBits(version) + 8 * length
    if (bits <= dataCapacity(version) * 8) return version
  }
  return null
}

/**
 * The data codewords of a byte-mode segment, terminated and padded to the
 * version's capacity (ISO/IEC 18004 sections 7.4.2-7.4.10).
 *
 * @param bytes - the payload
 * @param version - a version that holds it (smallestVersion)
 * @returns dataCapacity(version) codewords
 */
export function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = []
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  push(MODE_BYTE, 4)
  push(bytes.length, countBits(version))
  for (const byte of bytes) push(byte, 8)

  const capacity = dataCapacity(version) * 8
  push(0, Math.min(4, capacity - bits.length))
  push(0, (8 - (bits.length % 8)) % 8)

  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
  }
  for (let pad = 0xec; codewords.length < capacity / 8; pad ^= 0xec ^ 0x11) codewords.push(pad)
  return codewords
}

/**
 * Split the data into blocks, add each block's error correction and
 * interleave both (ISO/IEC 18004 section 7.6).
 *
 * @param data - dataCodewords(...)
 * @param version - the version the data was padded for
 * @returns the final codeword sequence
 */
export function interleave(data: readonly number[], version: number): number[] {
  const { ecPerBlock, blocks } = blocksOf(version)
  const generator = rsGenerator(ecPerBlock)
  const dataBlocks: number[][] = []
  let offset = 0
  for (const length of blocks) {
    dataBlocks.push(data.slice(offset, offset + length))
    offset += length
  }
  const ecBlocks = dataBlocks.map((block) => rsRemainder(block, generator))

  const result: number[] = []
  const longest = Math.max(...blocks)
  for (let i = 0; i < longest; i++) {
    for (const block of dataBlocks) {
      const codeword = block[i]
      if (codeword !== undefined) result.push(codeword)
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) result.push(block[i] ?? 0)
  }
  return result
}

/** Whether the data mask inverts the module at column x, row y (table 10). */
function masked(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  }
}

/** A symbol under construction: modules plus the function-pattern map. */
class Grid {
  readonly size: number
  readonly dark: Uint8Array
  readonly fixed: Uint8Array

  constructor(size: number) {
    this.size = size
    this.dark = new Uint8Array(size * size)
    this.fixed = new Uint8Array(size * size)
  }

  get(x: number, y: number): boolean {
    return this.dark[y * this.size + x] === 1
  }

  isFixed(x: number, y: number): boolean {
    return this.fixed[y * this.size + x] === 1
  }

  /** Set a module that is no data: patterns, format and version info. */
  setFixed(x: number, y: number, dark: boolean): void {
    this.dark[y * this.size + x] = dark ? 1 : 0
    this.fixed[y * this.size + x] = 1
  }

  setData(x: number, y: number, dark: boolean): void {
    this.dark[y * this.size + x] = dark ? 1 : 0
  }

  copy(): Grid {
    const grid = new Grid(this.size)
    grid.dark.set(this.dark)
    grid.fixed.set(this.fixed)
    return grid
  }
}

/** A finder pattern with its separator, centred at (cx, cy). */
function drawFinder(grid: Grid, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx
      const y = cy + dy
      if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) continue
      const ring = Math.max(Math.abs(dx), Math.abs(dy))
      grid.setFixed(x, y, ring !== 2 && ring !== 4)
    }
  }
}

/** An alignment pattern centred at (cx, cy). */
function drawAlignment(grid: Grid, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      grid.setFixed(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
}

/** The 15 format bits of level M and a mask, BCH-coded and XOR-masked. */
export function formatBits(mask: number): number {
  const data = (FORMAT_BITS_M << 3) | mask
  let remainder = data
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  return ((data << 10) | remainder) ^ 0x5412
}

/** Draw both copies of the format information (section 7.9.1). */
function drawFormat(grid: Grid, mask: number): void {
  const bits = formatBits(mask)
  const bit = (i: number): boolean => ((bits >>> i) & 1) === 1
  const size = grid.size
  // Around the top-left finder.
  for (let i = 0; i <= 5; i++) grid.setFixed(8, i, bit(i))
  grid.setFixed(8, 7, bit(6))
  grid.setFixed(8, 8, bit(7))
  grid.setFixed(7, 8, bit(8))
  for (let i = 9; i < 15; i++) grid.setFixed(14 - i, 8, bit(i))
  // Split between the other two finders.
  for (let i = 0; i < 8; i++) grid.setFixed(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) grid.setFixed(8, size - 15 + i, bit(i))
  // The dark module, always dark.
  grid.setFixed(8, size - 8, true)
}

/** The 18 version-information bits of version 7+ (section 7.10). */
export function versionBits(version: number): number {
  let remainder = version
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  return (version << 12) | remainder
}

/** Draw both copies of the version information (version 7+). */
function drawVersion(grid: Grid, version: number): void {
  if (version < 7) return
  const bits = versionBits(version)
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1
    const a = grid.size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    grid.setFixed(a, b, dark)
    grid.setFixed(b, a, dark)
  }
}

/** Every function pattern of a version, format areas reserved. */
function drawFunctionPatterns(version: number): Grid {
  const size = 17 + 4 * version
  const grid = new Grid(size)
  for (let i = 0; i < size; i++) {
    grid.setFixed(6, i, i % 2 === 0)
    grid.setFixed(i, 6, i % 2 === 0)
  }
  drawFinder(grid, 3, 3)
  drawFinder(grid, size - 4, 3)
  drawFinder(grid, 3, size - 4)

  const centres = ALIGNMENT[version - 1] ?? []
  const last = centres.length - 1
  centres.forEach((cy, row) => {
    centres.forEach((cx, column) => {
      // The three corners a finder pattern already holds.
      const corner =
        (row === 0 && column === 0) ||
        (row === 0 && column === last) ||
        (row === last && column === 0)
      if (!corner) drawAlignment(grid, cx, cy)
    })
  })

  // Reserved now, written per mask (drawFormat).
  drawFormat(grid, 0)
  drawVersion(grid, version)
  return grid
}

/** Place the codewords in the zigzag order (section 7.7.3). */
function drawCodewords(grid: Grid, codewords: readonly number[]): void {
  const size = grid.size
  const total = codewords.length * 8
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    // The vertical timing pattern takes column 6.
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (grid.isFixed(x, y) || i >= total) continue
        const byte = codewords[i >>> 3] ?? 0
        grid.setData(x, y, ((byte >>> (7 - (i & 7))) & 1) === 1)
        i++
      }
    }
  }
}

/** Invert the data modules the mask selects. Its own inverse. */
function applyMask(grid: Grid, mask: number): void {
  for (let y = 0; y < grid.size; y++) {
    for (let x = 0; x < grid.size; x++) {
      if (!grid.isFixed(x, y) && masked(mask, x, y)) grid.setData(x, y, !grid.get(x, y))
    }
  }
}

/**
 * Finder-like patterns (dark-light-dark-dark-dark-light-dark, 1:1:3:1:1,
 * with four light modules on one side) in the last seven runs of a line.
 */
function finderLike(runs: readonly number[]): number {
  const [before = 0, r1 = 0, r2 = 0, r3 = 0, r4 = 0, r5 = 0, after = 0] = runs
  const core = r1 > 0 && r2 === r1 && r3 === r1 * 3 && r4 === r1 && r5 === r1
  return (
    (core && before >= r1 * 4 && after >= r1 ? 1 : 0) +
    (core && after >= r1 * 4 && before >= r1 ? 1 : 0)
  )
}

/** Push a finished run to the front of the history; the first one meets the light border. */
function pushRun(length: number, runs: number[], size: number): void {
  runs.pop()
  runs.unshift(runs[0] === 0 ? length + size : length)
}

/** Penalty rules 1 and 3 over one line of modules. */
function linePenalty(line: (i: number) => boolean, size: number): number {
  let result = 0
  let colour = false
  let run = 0
  const runs = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < size; i++) {
    if (line(i) === colour) {
      run++
      if (run === 5) result += N1
      else if (run > 5) result++
    } else {
      pushRun(run, runs, size)
      if (!colour) result += finderLike(runs) * N3
      colour = line(i)
      run = 1
    }
  }
  // The line ends in the light border.
  if (colour) {
    pushRun(run, runs, size)
    run = 0
  }
  pushRun(run + size, runs, size)
  return result + finderLike(runs) * N3
}

/**
 * The penalty score of a masked symbol (ISO/IEC 18004 section 7.8.3):
 * runs of one colour, 2x2 blocks, finder-like patterns, dark/light balance.
 *
 * @param grid - the symbol with its mask and format bits applied
 * @returns the score; the mask with the lowest score is used
 */
function penalty(grid: Grid): number {
  const size = grid.size
  let result = 0
  for (let y = 0; y < size; y++) result += linePenalty((x) => grid.get(x, y), size)
  for (let x = 0; x < size; x++) result += linePenalty((y) => grid.get(x, y), size)

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const colour = grid.get(x, y)
      if (
        colour === grid.get(x + 1, y) &&
        colour === grid.get(x, y + 1) &&
        colour === grid.get(x + 1, y + 1)
      ) {
        result += N2
      }
    }
  }

  const dark = grid.dark.reduce((sum, module) => sum + module, 0)
  const total = size * size
  // Each full 5 % step away from half dark costs N4.
  const steps = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  return result + steps * N4
}

/**
 * Encode text as a QR code: byte mode (UTF-8), level M, the smallest version
 * of 1..10 that holds it.
 *
 * @param text - the text to encode, e.g. the bot's t.me link
 * @param mask - a fixed data mask 0..7; omitted, the mask with the lowest
 *   penalty is chosen (what scanners expect; tests fix it to compare with a
 *   reference encoder)
 * @returns the symbol, or null when the text needs more than version 10
 */
export function encodeQr(text: string, mask?: number): QrCode | null {
  const bytes = new TextEncoder().encode(text)
  const version = smallestVersion(bytes.length)
  if (version === null) return null

  const base = drawFunctionPatterns(version)
  drawCodewords(base, interleave(dataCodewords(bytes, version), version))

  let best: { grid: Grid; mask: number; score: number } | null = null
  for (const candidate of mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [mask]) {
    const grid = base.copy()
    applyMask(grid, candidate)
    drawFormat(grid, candidate)
    const score = mask === undefined ? penalty(grid) : 0
    if (!best || score < best.score) best = { grid, mask: candidate, score }
  }
  if (!best) return null

  const chosen = best.grid
  const modules = Array.from({ length: chosen.size }, (_, y) =>
    Array.from({ length: chosen.size }, (_, x) => chosen.get(x, y)),
  )
  return { version, size: chosen.size, mask: best.mask, modules }
}
