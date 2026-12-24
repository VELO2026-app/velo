import { describe, expect, it } from 'vitest'
import { fitTiles } from './tileLayout'

const PHONE = { width: 366, height: 690 }
const COMPUTER = { width: 1416, height: 720 }

describe('fitTiles', () => {
  it.each([
    [2, PHONE, 1],
    [4, PHONE, 2],
    [6, PHONE, 2],
    [2, COMPUTER, 2],
    [6, COMPUTER, 3],
  ])('%i people on %o: %i column(s)', (count, stage, columns) => {
    expect(fitTiles(count, stage, 8)).toMatchObject({ columns, scrolls: false })
  })

  it('every tile fits the stage and keeps a natural shape', () => {
    for (const stage of [PHONE, COMPUTER]) {
      for (let count = 1; count <= 12; count += 1) {
        const { columns, width, height, scrolls } = fitTiles(count, stage, 8)
        const rows = Math.ceil(count / columns)
        expect(scrolls).toBe(false)
        expect(columns * width + (columns - 1) * 8).toBeLessThanOrEqual(stage.width + 0.01)
        expect(rows * height + (rows - 1) * 8).toBeLessThanOrEqual(stage.height + 0.01)
        expect(width / height).toBeGreaterThanOrEqual(0.749)
        expect(width / height).toBeLessThanOrEqual(1.778)
      }
    }
  })

  it('a crowd on a phone scrolls instead of shrinking past reading', () => {
    const grid = fitTiles(40, PHONE, 8)
    expect(grid.scrolls).toBe(true)
    expect(grid.width).toBeGreaterThanOrEqual(104)
  })

  it('no stage yet: nothing to draw', () => {
    expect(fitTiles(3, { width: 0, height: 0 }, 8).width).toBe(0)
  })
})
