// =============================================================================
// VELO Frontend -- the ru wording of the seeded directions, as data
// =============================================================================
//
// The server catalog serves one label per row, in ru. A direction an admin
// approved from a master's own method has a random slug, so the app's
// translation of it can only be found by that ru label
// (practiceOptions.ts: directionDisplayLabel). This is a wording lookup, not a
// list of what exists: the catalog alone decides that (FE-374).
//
// ?raw + JSON.parse: VueI18nPlugin precompiles every plain locales/**/*.json
// import into message ASTs; the seed is DATA, so its leaves must stay plain
// strings.
// =============================================================================

import taxonomySeedRaw from '@/locales/ru/taxonomy.json?raw'

const taxonomySeed = JSON.parse(taxonomySeedRaw) as unknown as {
  display?: { direction?: Record<string, string> }
}

/** `ru label -> direction value`, a Map (a stored string like "constructor"
 *  must not find an inherited key). Built once: the seed is bundled data, so no
 *  locale switch, instance overlay or catalog apply can make it stale. */
export const ruDirectionValueByLabel: ReadonlyMap<string, string> = new Map(
  Object.entries(taxonomySeed.display?.direction ?? {}).map(([value, label]) => [label, value]),
)
