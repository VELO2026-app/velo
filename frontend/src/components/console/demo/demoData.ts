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

/** How long a looked-up fact (a name, a title, a role) is taken as read. */
export const LOOKUP_TTL_MS = 5 * 60_000

/** Facts about the rows of a list, found by id (lookupById). */
export interface Lookup<Value> {
  /**
   * What is known about these ids; null -- the list has no such row. The answer
   * is the caller's own: nothing held later changes it. `fresh` reads the list
   * again for them, for a fact that must not be minutes old.
   */
  find: (
    ids: readonly string[],
    options?: { fresh?: boolean },
  ) => Promise<ReadonlyMap<string, Value | null>>
  /** Drop everything held; a read already running keeps nothing either. */
  forget: () => void
}

/**
 * Facts about the rows of an offset-paged list, found by id. The list is read
 * page by page only until every id asked for is met, and what the pages carried
 * is held for a few minutes: a screen that is refetched on a return to the app
 * does not read the whole list again.
 *
 * @param read - one page of the list
 * @param pick - what to keep of a row
 */
export function lookupById<Row extends { id: string }, Value>(
  read: (limit: number, offset: number) => Promise<{ items: Row[]; total: number }>,
  pick: (row: Row) => Value,
): Lookup<Value> {
  let held = new Map<string, Value | null>()
  let since = Date.now()

  function forget(): void {
    // A new map, not an emptied one: a read still running writes into the old.
    held = new Map()
    since = Date.now()
  }

  async function find(
    ids: readonly string[],
    { fresh = false }: { fresh?: boolean } = {},
  ): Promise<ReadonlyMap<string, Value | null>> {
    if (Date.now() - since >= LOOKUP_TTL_MS) forget()
    const into = held
    const found = new Map<string, Value | null>()
    const missing = new Set<string>()
    for (const id of ids) {
      const known = into.get(id)
      if (fresh || known === undefined) missing.add(id)
      else found.set(id, known)
    }
    let offset = 0
    for (let page = 0; page < MAX_PAGES && missing.size > 0; page++) {
      const slice = await read(PAGE, offset)
      for (const row of slice.items) {
        const value = pick(row)
        into.set(row.id, value)
        if (missing.delete(row.id)) found.set(row.id, value)
      }
      offset += slice.items.length
      if (slice.items.length === 0 || offset >= slice.total) break
    }
    // Not in the list at all (a deleted account): held too, not asked again.
    for (const id of missing) {
      into.set(id, null)
      found.set(id, null)
    }
    return found
  }

  return { find, forget }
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
