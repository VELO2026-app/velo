// =============================================================================
// VELO Frontend -- a QR code as one SVG path (FE-293)
// =============================================================================

import type { QrCode } from './encode'

/** The light border a scanner needs around the symbol, in modules (ISO/IEC 18004 6.3.8). */
export const QR_QUIET_ZONE = 4

/** What an `<svg>` needs to draw a QR code: its viewBox side and one path. */
export interface QrSvg {
  /** The side of the square viewBox in modules, quiet zone included. */
  readonly side: number
  /** The `d` of one path: one rectangle per horizontal run of dark modules. */
  readonly path: string
}

/**
 * Draw a QR code as one path in module units, the quiet zone included: the
 * `<svg>` scales it to any size, and `shape-rendering="crispEdges"` keeps
 * the edges sharp.
 *
 * @param code - an encoded symbol (encodeQr)
 * @returns the viewBox side and the path
 */
export function qrSvg(code: QrCode): QrSvg {
  let path = ''
  code.modules.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (!row[x]) {
        x++
        continue
      }
      const start = x
      while (row[x]) x++
      path += `M${start + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h${x - start}v1h-${x - start}z`
    }
  })
  return { side: code.size + QR_QUIET_ZONE * 2, path }
}
