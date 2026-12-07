// =============================================================================
// VELO Frontend -- what the console demos share (FE-271)
// =============================================================================
//
// DEMO ONLY. Imported by the demo modules behind the __FINANCE_DEMO__ literal,
// so a normal build does not carry this file. A demo stands in for the backend:
// where it filters or joins real data it reads the existing lists whole, which
// no screen of a normal build may do.
// =============================================================================

/** Starts every id the console demos invent; the build matrix looks for it. */
export const DEMO_EXTRA = 'demo-extra-'

/** Rows per request: the largest page the admin lists allow. */
const PAGE = 100

/** Requests of one whole read at most (3000 rows): a stand holds far fewer. */
const MAX_PAGES = 30

/** Every row of an offset-paged list. */
export async function readEveryRow<T>(
  read: (limit: number, offset: number) => Promise<{ items: T[]; total: number }>,
): Promise<T[]> {
  const rows: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const slice = await read(PAGE, rows.length)
    rows.push(...slice.items)
    if (slice.items.length === 0 || rows.length >= slice.total) break
  }
  return rows
}

/** Every row of a cursor-paged list. */
export async function readEveryByCursor<T>(
  read: (cursor: string | undefined) => Promise<{ rows: T[]; next: string | null }>,
): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const slice = await read(cursor)
    rows.push(...slice.rows)
    if (slice.rows.length === 0 || slice.next === null) break
    cursor = slice.next
  }
  return rows
}

/** One page cut from the whole list. */
export function pageOf<T>(
  rows: readonly T[],
  limit: number,
  offset: number,
): { items: T[]; total: number; limit: number; offset: number } {
  return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }
}

/**
 * Whether one of the fields contains the typed text, whatever the case. An
 * empty text matches everything.
 */
export function textMatches(
  query: string,
  ...fields: (string | number | null | undefined)[]
): boolean {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return true
  return fields.some((field) =>
    String(field ?? '')
      .toLocaleLowerCase()
      .includes(needle),
  )
}

/** A small number that stays the same for one id: it picks an invented value. */
export function seedOf(id: string): number {
  let seed = 0
  for (const char of id) seed = (seed * 31 + char.charCodeAt(0)) % 9973
  return seed
}
