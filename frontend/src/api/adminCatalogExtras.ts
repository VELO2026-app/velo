// =============================================================================
// VELO Frontend -- the icon, description and usage of the catalog (FE-271, BE-261)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/taxonomy` answers with
// names, orders and visibility only, and the PATCH takes the same. The types
// below are the frontend's proposal and are not part of generated.ts. When the
// backend ships it, the taxonomy items carry these fields, the PATCH of a
// direction takes the icon and the description, and these functions go.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented values from a lazy module that a normal build does not contain.
// =============================================================================

/** What a direction has besides its name and order. */
export interface DirectionExtras {
  direction_id: string
  /** Which of the app's direction artworks it shows; null -- its own by value. */
  icon: string | null
  /** The text participants read about it; empty -- none. */
  description: string
  /** Practices held or planned in it. */
  practices_count: number
}

/** How much one style is used. */
export interface StyleUsage {
  style_id: string
  practices_count: number
  /** Masters who chose it among their methods. */
  masters_count: number
}

/** The extras of the whole catalog. */
export interface CatalogExtras {
  directions: DirectionExtras[]
  styles: StyleUsage[]
}

/** A change of a direction's extras; a field left out stays as it is. */
export interface DirectionExtrasPatch {
  icon?: string | null
  description?: string
}

function noSource(): never {
  throw new Error('catalog extras: this build has no data source')
}

/** The extras of every direction and style; a normal build has no source. */
export async function getCatalogExtras(): Promise<CatalogExtras> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoCatalogExtras } = await import('@/components/console/content/catalogExtrasDemo')
    return demoCatalogExtras()
  }
  return noSource()
}

/**
 * Change a direction's icon or description.
 *
 * @param directionId - the direction
 * @param patch - what changed
 */
export async function saveDirectionExtras(
  directionId: string,
  patch: DirectionExtrasPatch,
): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoSaveDirectionExtras } =
      await import('@/components/console/content/catalogExtrasDemo')
    return demoSaveDirectionExtras(directionId, patch)
  }
  return noSource()
}
