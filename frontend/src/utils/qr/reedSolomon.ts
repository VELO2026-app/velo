// =============================================================================
// VELO Frontend -- Reed-Solomon error correction for the QR encoder (FE-293)
// =============================================================================
//
// Arithmetic in GF(2^8) over the QR polynomial x^8 + x^4 + x^3 + x^2 + 1
// (0x11D), generator roots alpha^0 .. alpha^(degree-1), alpha = 2 -- ISO/IEC
// 18004, section 7.5.2. No tables: the encoder runs once per screen, and a
// shift-and-add multiply keeps the module small.
// =============================================================================

/** The QR field's reduction polynomial, x^8 + x^4 + x^3 + x^2 + 1. */
const FIELD_POLYNOMIAL = 0x11d

/**
 * Multiply two elements of GF(2^8) (Russian-peasant multiplication).
 *
 * @param x - a byte, 0..255
 * @param y - a byte, 0..255
 * @returns the product in the field, 0..255
 */
export function gfMultiply(x: number, y: number): number {
  let product = 0
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * FIELD_POLYNOMIAL)
    product ^= ((y >>> bit) & 1) * x
  }
  return product
}

/**
 * The generator polynomial of a given degree, highest power first and its
 * leading 1 left out: (x - a^0)(x - a^1)...(x - a^(degree-1)).
 *
 * @param degree - the number of error-correction codewords
 * @returns `degree` coefficients
 */
export function rsGenerator(degree: number): number[] {
  const result = Array.from({ length: degree }, () => 0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      const next = j + 1 < degree ? (result[j + 1] ?? 0) : 0
      result[j] = gfMultiply(result[j] ?? 0, root) ^ next
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

/**
 * The error-correction codewords of one block: the remainder of the data
 * polynomial times x^degree divided by the generator.
 *
 * @param data - the block's data codewords
 * @param generator - rsGenerator(degree)
 * @returns `generator.length` codewords
 */
export function rsRemainder(data: readonly number[], generator: readonly number[]): number[] {
  const result = Array.from({ length: generator.length }, () => 0)
  for (const byte of data) {
    const factor = byte ^ (result.shift() ?? 0)
    result.push(0)
    generator.forEach((coefficient, i) => {
      result[i] = (result[i] ?? 0) ^ gfMultiply(coefficient, factor)
    })
  }
  return result
}
