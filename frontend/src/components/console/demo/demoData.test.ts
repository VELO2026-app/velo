// =============================================================================
// VELO Frontend -- reading a whole list in the console demos (FE-271)
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { readEveryByCursor, readEveryRow } from '@/components/console/demo/demoData'

describe('readEveryRow', () => {
  it('stops on an empty page even when the total says there is more', async () => {
    const read = vi.fn(async (_limit: number, offset: number) => ({
      items: offset < 2 ? [offset] : [],
      total: 99,
    }))
    expect(await readEveryRow(read)).toEqual([0, 1])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('stops at the total, and after thirty pages of a list that never ends', async () => {
    const short = vi.fn(async () => ({ items: [1], total: 1 }))
    await readEveryRow(short)
    expect(short).toHaveBeenCalledTimes(1)

    const endless = vi.fn(async () => ({ items: [1], total: Infinity }))
    await readEveryRow(endless)
    expect(endless).toHaveBeenCalledTimes(30)
  })
})

describe('readEveryByCursor', () => {
  it('follows the cursor until there is none', async () => {
    const read = vi.fn(async (cursor: string | undefined) => ({
      rows: [cursor ?? 'first'],
      next: cursor ? null : 'second',
    }))
    expect(await readEveryByCursor(read)).toEqual(['first', 'second'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('stops on an empty page, and after thirty pages of a cursor that never ends', async () => {
    const empty = vi.fn(async () => ({ rows: [], next: 'again' }))
    await readEveryByCursor(empty)
    expect(empty).toHaveBeenCalledTimes(1)

    const endless = vi.fn(async () => ({ rows: [1], next: 'again' }))
    await readEveryByCursor(endless)
    expect(endless).toHaveBeenCalledTimes(30)
  })
})
