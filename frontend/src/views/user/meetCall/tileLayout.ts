// =============================================================================
// VELO Frontend -- how the tiles of a meet call share the stage (FE-197)
// =============================================================================

/** One arrangement of equal tiles, sizes in px. */
export interface TileGrid {
  columns: number
  width: number
  height: number
  /** They do not all fit at a readable size: the stage scrolls. */
  scrolls: boolean
}

/** A tile is never wider than a film frame and never narrower than a portrait. */
const WIDEST = 16 / 9
const NARROWEST = 3 / 4
/** Below this a face is not readable any more. */
const SMALLEST_SIDE = 104

/** The largest tile that fits a cell and keeps a natural shape. */
function tileIn(width: number, height: number): { width: number; height: number } {
  const ratio = width / height
  if (ratio > WIDEST) return { width: height * WIDEST, height }
  if (ratio < NARROWEST) return { width, height: width / NARROWEST }
  return { width, height }
}

/**
 * How large a face can be in a tile: its shorter side decides. By area alone
 * four people on a phone would be four wide strips in one column.
 */
function faceSize({ width, height }: { width: number; height: number }): number {
  return Math.min(width, height)
}

/**
 * Arrange `count` equal tiles so that the faces are as large as the stage allows.
 *
 * @param stage - the free space, px.
 * @param gap - the space between tiles, px.
 */
export function fitTiles(
  count: number,
  stage: { width: number; height: number },
  gap: number,
): TileGrid {
  let best: TileGrid = { columns: 1, width: 0, height: 0, scrolls: false }
  if (count < 1 || stage.width <= 0 || stage.height <= 0) return best
  for (let columns = 1; columns <= count; columns += 1) {
    const rows = Math.ceil(count / columns)
    const cellWidth = (stage.width - gap * (columns - 1)) / columns
    const cellHeight = (stage.height - gap * (rows - 1)) / rows
    if (cellWidth <= 0 || cellHeight <= 0) continue
    const tile = tileIn(cellWidth, cellHeight)
    if (faceSize(tile) > faceSize(best)) best = { columns, ...tile, scrolls: false }
  }
  if (faceSize(best) >= SMALLEST_SIDE) return best
  // Too many for one screen: as many readable columns as fit, and a scroll.
  const columns = Math.max(2, Math.floor((stage.width + gap) / (SMALLEST_SIDE * 1.5 + gap)))
  const width = (stage.width - gap * (columns - 1)) / columns
  return { columns, width, height: width, scrolls: true }
}
