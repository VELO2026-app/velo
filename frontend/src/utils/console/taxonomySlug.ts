// =============================================================================
// VELO Frontend -- the machine slug of a new catalog item (FE-262, FE-255)
// =============================================================================
//
// POST /admin/taxonomy/directions, .../styles and /admin/service-kinds want a
// `value`: lowercase, a letter first, then letters, digits and underscores
// (2-50 characters). A label in Cyrillic has no natural slug and no screen
// shows `value` (they show the label), so the console makes a random one:
// `custom_` + 8 base-36 characters.
//
// The backend keeps `value` unique and refuses a taken one with a 400; the
// label is not unique. So the slug is the only thing that makes a retry one
// write: a retry of the same input after a lost answer must send the same
// slug (FE-255).
// =============================================================================

import { ApiResponseError } from '@/api/client'

/** A fresh slug for a new direction or style, valid for the admin taxonomy API. */
export function newTaxonomySlug(): string {
  return `custom_${Math.random().toString(36).slice(2, 10)}`
}

/** An item of a catalog list: what the lookup after a refused retry reads. */
interface SluggedItem {
  value: string
}

/** One add of a catalog form. */
export interface CatalogAddRequest<T extends SluggedItem> {
  /** The input: every part the add sends, except `display_order` (see createCatalogAdd). */
  parts: readonly string[]
  /** Sends the add with this slug. */
  create: (slug: string) => Promise<T>
  /** Reads the catalog the item goes to, as the server holds it. */
  list: () => Promise<readonly T[]>
}

/**
 * Creates the adder of one add form: one input, one slug, until the add lands.
 *
 * @remarks
 * The slug stays the same while `parts` stay the same, so a retry after a
 * lost answer (a timeout, a 5xx, a lost connection) is refused by the backend
 * instead of making a second item. A changed part mints a new slug: a changed
 * input is a new add. The slug is dropped when the add lands.
 *
 * A 400 to a slug that went out before can be the earlier send landing: the
 * adder then reads the catalog with `list`, and the item with this slug is the
 * answer. Not found (or the read fails): the error stands and the slug stays,
 * so the next retry is still one write. A 400 to the first send of a slug is
 * a refusal: the slug is dropped (it may be taken by another item).
 *
 * `display_order` is not a part: it follows the list, and a refetch may move
 * it between attempts of one input. One adder per form instance; the form
 * sends one add at a time.
 *
 * @param mint - The slug source; the default is newTaxonomySlug.
 */
export function createCatalogAdd(
  mint: () => string = newTaxonomySlug,
): <T extends SluggedItem>(request: CatalogAddRequest<T>) => Promise<T> {
  let slug: string | null = null
  let input = ''
  let sent = false

  function drop(dropped: string): void {
    if (slug !== dropped) return
    slug = null
    input = ''
    sent = false
  }

  async function lookup<T extends SluggedItem>(
    list: () => Promise<readonly T[]>,
    value: string,
  ): Promise<T | undefined> {
    try {
      return (await list()).find((item) => item.value === value)
    } catch {
      return undefined
    }
  }

  return async ({ parts, create, list }) => {
    const next = JSON.stringify(parts)
    if (slug === null || next !== input) {
      slug = mint()
      input = next
      sent = false
    }
    const mine = slug
    const resent = sent
    sent = true
    try {
      const item = await create(mine)
      drop(mine)
      return item
    } catch (error) {
      if (!(error instanceof ApiResponseError && error.status === 400)) throw error
      if (!resent) {
        drop(mine)
        throw error
      }
      const landed = await lookup(list, mine)
      if (landed === undefined) throw error
      drop(mine)
      return landed
    }
  }
}
