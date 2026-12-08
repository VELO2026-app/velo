// =============================================================================
// VELO Frontend -- reading the lists in the console demos (FE-271)
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOOKUP_TTL_MS,
  lookupById,
  readEveryByCursor,
  readEveryRow,
} from '@/components/console/demo/demoData'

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

describe('lookupById', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A list of 250 rows `r0` ... `r249`, a hundred a page. */
  function list() {
    const read = vi.fn(async (limit: number, offset: number) => ({
      items: Array.from({ length: Math.max(0, Math.min(limit, 250 - offset)) }, (_, i) => ({
        id: `r${offset + i}`,
        name: `Name ${offset + i}`,
      })),
      total: 250,
    }))
    return { read, lookup: lookupById(read, (row) => row.name) }
  }

  it('reads only as far as the last id asked for, and holds what it read', async () => {
    const { read, lookup } = list()
    expect((await lookup.find(['r1', 'r120'])).get('r120')).toBe('Name 120')
    expect(read).toHaveBeenCalledTimes(2)

    expect((await lookup.find(['r1', 'r199'])).get('r199')).toBe('Name 199')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reads nothing when nothing is asked', async () => {
    const { read, lookup } = list()
    await lookup.find([])
    expect(read).not.toHaveBeenCalled()
  })

  it('holds that the list has no such row', async () => {
    const { read, lookup } = list()
    expect((await lookup.find(['gone'])).get('gone')).toBeNull()
    expect(read).toHaveBeenCalledTimes(3)

    await lookup.find(['gone'])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('reads again once what it holds is old, or is dropped', async () => {
    vi.useFakeTimers()
    const { read, lookup } = list()
    await lookup.find(['r1'])
    vi.advanceTimersByTime(LOOKUP_TTL_MS - 1)
    await lookup.find(['r1'])
    expect(read).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    await lookup.find(['r1'])
    expect(read).toHaveBeenCalledTimes(2)

    lookup.forget()
    await lookup.find(['r1'])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('keeps its answer when everything is dropped while it reads, and holds nothing of it', async () => {
    const { read, lookup } = list()
    const asked = lookup.find(['r1', 'r150'])
    lookup.forget()
    const found = await asked
    expect(found.get('r1')).toBe('Name 1')
    expect(found.get('r150')).toBe('Name 150')

    read.mockClear()
    await lookup.find(['r1'])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("hands out the caller's own answer: dropping later takes nothing from it", async () => {
    const { lookup } = list()
    const found = await lookup.find(['r1'])
    lookup.forget()
    expect(found.get('r1')).toBe('Name 1')
  })

  it('reads again for a fact that must be fresh', async () => {
    const { read, lookup } = list()
    await lookup.find(['r1'])
    expect((await lookup.find(['r1'], { fresh: true })).get('r1')).toBe('Name 1')
    expect(read).toHaveBeenCalledTimes(2)

    // What was read fresh is held like any other.
    await lookup.find(['r1'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not take a failed read for a missing row', async () => {
    const { read, lookup } = list()
    read.mockRejectedValueOnce(new Error('down'))
    await expect(lookup.find(['r1'])).rejects.toThrow('down')
    expect((await lookup.find(['r1'])).get('r1')).toBe('Name 1')
  })

  it('stops on an empty page, and after thirty pages of a list that never ends', async () => {
    const empty = vi.fn(async () => ({ items: [] as { id: string }[], total: 99 }))
    await lookupById(empty, () => 1).find(['a'])
    expect(empty).toHaveBeenCalledTimes(1)

    const endless = vi.fn(async () => ({ items: [{ id: 'b' }], total: Infinity }))
    await lookupById(endless, () => 1).find(['a'])
    expect(endless).toHaveBeenCalledTimes(30)
  })
})
