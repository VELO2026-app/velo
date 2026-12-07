// =============================================================================
// VELO Frontend -- invented extras of the catalog (FE-271, BE-261)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminCatalogExtras.ts behind the
// __FINANCE_DEMO__ literal, so a normal build does not carry this file. The
// directions and styles are the real catalog's; the counts are made up from
// their ids (a direction's is its styles' plus a few of its own), the
// description is one sample sentence, and a change is kept until the page
// reloads or the session ends. Delete this file when the API ships.
// =============================================================================

import { t } from '@/locales'
import type { CatalogExtras, DirectionExtrasPatch, StyleUsage } from '@/api/adminCatalogExtras'
import { getFullTaxonomy } from '@/api/taxonomy'
import { seedOf } from '@/components/console/demo/demoData'
import { onSessionEnd } from '@/platform/session'
import { directionDisplayLabel } from '@/utils/practiceOptions'

/** The changes made on this page, by direction id. */
const saved = new Map<string, DirectionExtrasPatch>()
// What one account changed is not the next one's.
onSessionEnd(() => saved.clear())

function usageOf(styleId: string): StyleUsage {
  const seed = seedOf(styleId)
  return { style_id: styleId, practices_count: seed % 90, masters_count: 1 + (seed % 5) }
}

/** The extras of the catalog the admin sees. */
export async function demoCatalogExtras(): Promise<CatalogExtras> {
  const { directions } = await getFullTaxonomy()
  const styles: StyleUsage[] = []
  return {
    directions: directions.map((direction) => {
      const own = (direction.styles ?? []).map((style) => usageOf(style.id))
      styles.push(...own)
      const change = saved.get(direction.id)
      const name = directionDisplayLabel(direction.value, direction.label)
      return {
        direction_id: direction.id,
        icon: change?.icon ?? null,
        description: change?.description ?? t('console.catalog.demo.description', { name }),
        practices_count: own.reduce(
          (sum, usage) => sum + usage.practices_count,
          seedOf(direction.id) % 20,
        ),
      }
    }),
    styles,
  }
}

/** Keep a change of one direction. */
export function demoSaveDirectionExtras(directionId: string, patch: DirectionExtrasPatch): void {
  saved.set(directionId, { ...saved.get(directionId), ...patch })
}
