// =============================================================================
// VELO Frontend -- Method taxonomy parse helper (batch L, FOUNDATION-2)
// =============================================================================
//
// Converts between the STORED flat `methods: string[]` (the "Direction —
// Style" vocabulary the master apply-wizard emits) and the two-level picker's
// selection state (MethodTaxonomyPicker / MasterApplyView). Single source for
// both the flatten (selection -> string[]) and the parse (string[] ->
// selection) sides, so the create wizard, the edit-profile picker and the
// pending-request display all round-trip through the SAME logic.
//
// FE-374: the server catalog (`GET /api/v1/taxonomy`) is the only list of
// directions and styles. A stored string is recognized by the catalog alone;
// until a catalog has been applied nothing is recognized and every string
// stays what it is. composables/queries/taxonomy.ts loads it for screens.
//
// DECISION Q3 = A (SURFACE-UNMATCHED, operator-reversed 2026-07-13, PROMPT
// №391 — was Q3=B DROP-UNMATCHED, PROMPT №349): any stored string that does
// NOT map to a known direction (or direction + style) is now SURFACED as the
// custom variant instead of dropped. The original DROP-UNMATCHED rationale
// ("prod is still test-grade with no real masters, zero real data loss") no
// longer held once the operator started actually using the own-variant entry
// (i18n:methodPicker.custom) — submitted custom methods were being saved
// correctly by the backend but silently vanishing from every display
// (pending-request card AND the live methods box after admin approval),
// which read as data loss even though none had actually occurred server-side.
//
// customText carries the surfaced value(s) joined with ", " (CUSTOM_JOINER);
// `custom` holds them one per method. The picker keeps the two in step (FE-490:
// several own variants, each its own chip). flattenMethods emits each of them
// as its own entry while the joined text is unchanged.
//
// The flatten side is byte-identical to the wizard's previous inline
// `allMethods` (same « — » separator = space + U+2014 em dash + space, same
// custom-variant handling).
// =============================================================================

import { ref, shallowRef } from 'vue'
import i18n from '@/locales'
import {
  directionDisplayLabel,
  hasStyleLabel,
  seedDirectionLabel,
  styleLabel,
} from '@/utils/practiceOptions'
import { getActiveTaxonomy, type TaxonomyListResponse } from '@/api/taxonomy'

// tz-i18n: this module splits LABEL by purpose:
//   display  -- directionLabel/resolveStyleLabel: active locale, translation
//               keys first (wording only, not a list of what exists), server
//               catalog second, a neutral phrase last -- never a raw value;
//   canonical-- the STORAGE canon of flattenMethods: "Direction — Style" is
//               composed from the server catalog's labels, so a non-ru UI
//               never forks the stored vocabulary.

/** The two-level picker's selection state. Mirrors the fields the wizard held
 *  inline (selectedDirections / selectedStyles / otherMethod*). */
export interface MethodSelection {
  /** Catalog direction values. */
  directions: string[]
  /** `direction value -> chosen style values` (only for directions with styles). */
  styles: Record<string, string[]>
  customEnabled: boolean
  customText: string
  /** FE-89: the unmatched labels ONE PER METHOD -- the array customText was
   *  built from. Admin approval must scope/promote them as separate
   *  directions; the joined customText as a single label is what glued a
   *  master's second own method into the first one. */
  custom: string[]
}

/** « — » = space + U+2014 (em dash) + space. MUST match the wizard's flatten
 *  byte-for-byte so the stored payload is unchanged. */
const SEP = ' — '

/** How several unmatched strings share the one custom input. */
export const CUSTOM_JOINER = ', '

// -- The applied catalog -----------------------------------------------------
//
// shallowRef, not plain `let` (PROMPT №503): a computed() built on
// parseMethods/flattenMethods/directionLabel must re-run when the catalog
// arrives or changes. Reading `.value` inside a computed's getter registers it
// as a normal reactive dependency, regardless of which module declared it.
// Maps, not objects: a stored string like "constructor" must not find an
// inherited key.

interface CatalogIndex {
  directionValueByLabel: ReadonlyMap<string, string>
  directionLabelByValue: ReadonlyMap<string, string>
  /** `direction value -> (style label -> style value)`. */
  styleValueByLabel: ReadonlyMap<string, ReadonlyMap<string, string>>
  /** `direction value -> (style value -> style label)`. */
  styleLabelByValue: ReadonlyMap<string, ReadonlyMap<string, string>>
}

const catalogIndex = shallowRef<CatalogIndex | null>(null)
// What the applied catalog was built from, to tell a changed answer from a
// repeated one.
let appliedRows = ''

// The reactive index fixes computed()-based consumers, but a plain watch()
// keyed on its own source (MethodTaxonomyPicker's modelValue watcher) does not
// re-run because a ref read inside its callback changed. The counter lets it
// add the catalog as a second source (PROMPT №503 commit 2).
/** Bumped when the applied catalog changes, so watch()ers can re-run once per change. */
export const taxonomyCatalogVersion = ref(0)

/**
 * Make an already-fetched catalog the one stored strings are matched against.
 *
 * @remarks An answer equal to the applied one changes nothing: the catalog is
 * asked for again on every return to the app, and a version bump makes the
 * picker reparse what the master is typing.
 */
export function applyTaxonomyCatalog(catalog: TaxonomyListResponse): void {
  const rows = JSON.stringify(catalog.directions)
  if (rows === appliedRows) return
  appliedRows = rows
  catalogIndex.value = indexCatalog(catalog)
  taxonomyCatalogVersion.value++
}

/** The lookups of a catalog, by label and by value. */
function indexCatalog(catalog: TaxonomyListResponse): CatalogIndex {
  const directionValueByLabel = new Map<string, string>()
  const directionLabelByValue = new Map<string, string>()
  const styleValueByLabel = new Map<string, ReadonlyMap<string, string>>()
  const styleLabelByValue = new Map<string, ReadonlyMap<string, string>>()
  for (const dir of catalog.directions) {
    directionValueByLabel.set(dir.label, dir.value)
    directionLabelByValue.set(dir.value, dir.label)
    const styles = dir.styles ?? []
    styleValueByLabel.set(dir.value, new Map(styles.map((s) => [s.label, s.value])))
    styleLabelByValue.set(dir.value, new Map(styles.map((s) => [s.value, s.label])))
  }
  return { directionValueByLabel, directionLabelByValue, styleValueByLabel, styleLabelByValue }
}

/**
 * Make sure a catalog is applied before a decision that depends on it.
 *
 * @returns False when none is applied and it cannot be read: nothing would be
 * recognized, so every stored string would look like a new one.
 */
export async function ensureTaxonomyKnown(): Promise<boolean> {
  if (!catalogIndex.value) await primeMethodTaxonomyCatalog()
  return catalogIndex.value !== null
}

/**
 * Fetch the active catalog and apply it, for code with no screen to hold a
 * query (the admin catalog mutations).
 *
 * @remarks Never throws: on a failed fetch the applied catalog stays as it was.
 */
export async function primeMethodTaxonomyCatalog(): Promise<void> {
  try {
    applyTaxonomyCatalog(await getActiveTaxonomy())
  } catch {
    // The next screen that reads the catalog asks again.
  }
}

// -- Display ------------------------------------------------------------------

/**
 * How a stored method is read for DISPLAY: a catalog value counts as well as
 * a label.
 *
 * @remarks FE-192: a master written by a seed or straight through the API
 * stores values ("meditation — presence", "sound_healing"); without this they
 * read as raw slugs. A value names one catalog row in every language, so the
 * screen shows that row's label. Storage still writes labels (flattenMethods).
 */
export const DISPLAY_PARSE: ParseMethodsOptions = { acceptValues: true }

/** `style value -> label` under a direction, for DISPLAY: the translation key
 *  first (live locale), the server catalog second, a neutral phrase last --
 *  a style the catalog no longer lists must not read as its raw slug. */
export function resolveStyleLabel(dirValue: string, styleValue: string): string {
  if (hasStyleLabel(styleValue)) return styleLabel(styleValue)
  return (
    catalogIndex.value?.styleLabelByValue.get(dirValue)?.get(styleValue) ??
    i18n.global.t('practice.taxonomy.otherStyle')
  )
}

/** `direction value -> label` for DISPLAY: the translation key (live locale)
 *  first, the server catalog second (its label, in the live locale when the ru
 *  seed names it: directionDisplayLabel), a neutral phrase last -- a direction
 *  the catalog no longer lists must not read as its raw slug. */
export function directionLabel(dir: string): string {
  if (i18n.global.te(`display.direction.${dir}`, 'ru')) {
    return i18n.global.t(`display.direction.${dir}`)
  }
  const label = catalogIndex.value?.directionLabelByValue.get(dir)
  return label === undefined
    ? i18n.global.t('practice.taxonomy.otherDirection')
    : directionDisplayLabel(dir, label)
}

/**
 * A stored string no direction took (parseMethods' custom variant) for
 * DISPLAY. Without a catalog that lists it, a bare direction label the ru seed
 * names -- the promoted "Therapy" of a master's own method
 * (i18n:display.direction.therapy) -- still has a live wording. Any other text
 * stays verbatim: it is the master's own.
 */
export function customMethodLabel(text: string): string {
  return seedDirectionLabel(text)
}

/**
 * One STORED method string for DISPLAY in the live locale: "Direction —
 * Style" with both halves through the display labels, a bare direction
 * through its label. A string the catalog does not know (a custom own
 * variant, legacy text, a switched-off row) stays verbatim -- nothing
 * vanishes -- but for a bare label the seed names (customMethodLabel).
 * DISPLAY-ONLY: the stored string itself is never re-written to the live words.
 */
export function methodDisplayLabel(stored: string): string {
  const parsed = parseMethods([stored], DISPLAY_PARSE)
  const dir = parsed.directions[0]
  if (!dir) return customMethodLabel(stored)
  const style = parsed.styles[dir]?.[0]
  const dirText = directionLabel(dir)
  return style === undefined ? dirText : `${dirText}${SEP}${resolveStyleLabel(dir, style)}`
}

// -- Approval -----------------------------------------------------------------

/**
 * The strings of a master's methods an admin's approval may offer as NEW
 * catalog directions.
 *
 * @remarks A "Direction — Style" pair is never one: unmatched, it names a row
 * that has been switched off or renamed, and promoting it would add a direction
 * named after the pair. A bare label of a switched-off direction is harmless:
 * the backend adds no second direction with the same label.
 */
export function newDirectionCandidates(methods: string[]): string[] {
  // A catalog value ("sound_healing", FE-192) names a row that exists: not new.
  return parseMethods(methods, DISPLAY_PARSE).custom.filter((text) => !text.includes(SEP))
}

// -- Storage ------------------------------------------------------------------

/**
 * Flatten a selection into the stored `methods: string[]`. A direction with
 * chosen styles emits one "Direction — Style" pair per style; a direction
 * with no chosen style emits the bare direction label; the custom variant is
 * emitted verbatim (trimmed), or -- several unmatched strings nobody edited --
 * entry by entry as it was stored.
 */
export function flattenMethods(sel: MethodSelection): string[] {
  const result: string[] = []
  const index = catalogIndex.value
  for (const dir of sel.directions) {
    const label = index?.directionLabelByValue.get(dir) ?? dir
    const styles = sel.styles[dir] ?? []
    if (styles.length > 0) {
      for (const st of styles) {
        result.push(`${label}${SEP}${index?.styleLabelByValue.get(dir)?.get(st) ?? st}`)
      }
    } else {
      result.push(label)
    }
  }
  const text = sel.customEnabled ? sel.customText.trim() : ''
  if (text) {
    if (text === sel.custom.join(CUSTOM_JOINER)) result.push(...sel.custom)
    else result.push(text)
  }
  return result
}

/** How parseMethods reads a stored string. */
export interface ParseMethodsOptions {
  /**
   * Also take a catalog VALUE where a label is expected ("yoga — hatha").
   * Masters written straight against the API store values, and the backend
   * confirms a practice for either form; set it where the question is "what
   * may this master hold a practice in".
   */
  acceptValues?: boolean
  /** Read the strings against this catalog instead of the applied one (FE-451). */
  catalog?: TaxonomyListResponse
}

/**
 * Parse a stored `methods: string[]` back into a selection (SURFACE-UNMATCHED,
 * Q3=A, PROMPT №391 — was DROP-UNMATCHED, Q3=B, PROMPT №349). An entry with the
 * « — » separator must match BOTH a known direction and a known style under
 * it to be treated as a direction+style pair; a bare entry must match a known
 * direction label. Anything else (including a « — » entry where either half
 * doesn't match) is surfaced verbatim as the custom variant instead of being
 * dropped — see the module header.
 */
export function parseMethods(
  methods: string[],
  options: ParseMethodsOptions = {},
): MethodSelection {
  const index = options.catalog ? indexCatalog(options.catalog) : catalogIndex.value
  const directions: string[] = []
  const styles: Record<string, string[]> = {}
  const unmatched: string[] = []

  const directionValue = (text: string): string | undefined =>
    index?.directionValueByLabel.get(text) ??
    (options.acceptValues && index?.directionLabelByValue.has(text) ? text : undefined)
  const styleValue = (dir: string, text: string): string | undefined =>
    index?.styleValueByLabel.get(dir)?.get(text) ??
    (options.acceptValues && index?.styleLabelByValue.get(dir)?.has(text) ? text : undefined)

  const addDirection = (d: string): void => {
    if (!directions.includes(d)) directions.push(d)
  }

  for (const raw of methods) {
    const s = raw.trim()
    if (!s) continue

    const sepIdx = s.indexOf(SEP)
    if (sepIdx !== -1) {
      // "Direction — Style": both halves must map to the catalog.
      const dir = directionValue(s.slice(0, sepIdx))
      const style = dir ? styleValue(dir, s.slice(sepIdx + SEP.length)) : undefined
      if (!dir || !style) {
        unmatched.push(s)
        continue
      }
      addDirection(dir)
      const list = styles[dir] ?? (styles[dir] = [])
      if (!list.includes(style)) list.push(style)
    } else {
      // Bare direction (no style) -- or, if it doesn't match, custom text.
      const dir = directionValue(s)
      if (!dir) {
        unmatched.push(s)
        continue
      }
      addDirection(dir)
    }
  }

  return {
    directions,
    styles,
    customEnabled: unmatched.length > 0,
    customText: unmatched.join(CUSTOM_JOINER),
    custom: [...unmatched],
  }
}
