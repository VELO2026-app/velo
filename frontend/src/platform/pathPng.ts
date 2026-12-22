// =============================================================================
// VELO Frontend -- one SVG path as a PNG picture (FE-456)
// =============================================================================
//
// A canvas is a document's element, so the drawing lives in the platform layer.
// Black on white whatever the skin: the picture leaves the app, and a scanner
// or a printer needs the contrast, not the brand.
// =============================================================================

/** The path in black over a white ground, a unit of it `scale` pixels wide. */
function drawInk(
  context: CanvasRenderingContext2D,
  path: Path2D,
  side: number,
  scale: number,
): void {
  context.scale(scale, scale)
  context.fillStyle = 'white'
  context.fillRect(0, 0, side, side)
  context.fillStyle = 'black'
  context.fill(path)
}

/**
 * Draw one path on a white square.
 *
 * @param path - the `d` of the path
 * @param side - the side of its square viewBox, in whole units
 * @param minPixels - the least side of the picture; a unit takes a whole number
 *   of pixels, so the edges stay sharp and the side is `minPixels` or a bit more
 * @throws Error when the browser gives no canvas or no picture
 */
export async function pathPng(path: string, side: number, minPixels: number): Promise<Blob> {
  const scale = Math.ceil(minPixels / side)
  const canvas = document.createElement('canvas')
  canvas.width = side * scale
  canvas.height = side * scale
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas to draw on')
  drawInk(context, new Path2D(path), side, scale)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The canvas gave no picture')
  return blob
}
