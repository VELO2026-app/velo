// =============================================================================
// VELO Frontend -- what the console demos share (FE-271)
// =============================================================================
//
// DEMO ONLY. Imported by the demo modules behind the __FINANCE_DEMO__ literal,
// so a normal build does not carry this file.
// =============================================================================

/** Starts every id the console demos invent; the build matrix looks for it. */
export const DEMO_EXTRA = 'demo-extra-'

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
