// Shared options and labels: the `UTC+3` offset of a timezone, the audience
// kinds of a practice, the direction and style options. One module, so each of
// them exists once (W-2).
//
// tz-i18n: every label resolves at ACCESS time (getters over the catalogs) --
// no locale text lives in this module. Values stay canonical codes.
//
// FE-374: directions and styles are NOT listed here or anywhere else in the
// app. They come from the server catalog (`GET /api/v1/taxonomy`,
// composables/queries/taxonomy.ts); this module only turns its rows into
// picker options and picks the wording of a row.

import type { PracticeAudienceKind } from '@/api/types'
import type { TaxonomyListResponse } from '@/api/taxonomy'
import i18n from '@/locales'
import { ruDirectionValueByLabel } from '@/utils/taxonomySeed'

const { t } = i18n.global

// The audience field (i18n:masterScreens.createPractice.fields.audience;
// P5, PROMPT №594): audience_kind single-select, shared between Create and
// Edit so the list exists once -- originally lived
// only in CreatePracticeView; extracted here so Edit's port doesn't
// duplicate the option list a second time.
// GT-11: values are the CONTRACT type (generated.ts's AudienceKind via the
// types.ts alias), so a typo'd kind stops compiling instead of silently
// posting. The fourth kind ('schools') is backend-side since
// GT-11 and OFFERED by audienceOptions() below only when this master can
// actually target at least one school (FE-24) -- an option without its
// picker would let a master pick a kind whose targets they cannot set.
/** Audience-kind options shared by the practice create and edit forms. */
export const AUDIENCE_OPTIONS: { label: string; value: PracticeAudienceKind }[] = [
  {
    value: 'public',
    get label(): string {
      return t('practice.audience.public')
    },
  },
  {
    value: 'students',
    get label(): string {
      return t('practice.audience.students')
    },
  },
  {
    value: 'groups',
    get label(): string {
      return t('practice.audience.groups')
    },
  },
]

/** FE-24: the option list with the fourth kind added when the master
 *  belongs to at least one school (relation curator or master -- the two
 *  relations the backend validates school_id against). Zero
 *  eligible schools `->` the exact three options above, unchanged. */
export function audienceOptions(
  hasSchools: boolean,
): { label: string; value: PracticeAudienceKind }[] {
  if (!hasSchools) return AUDIENCE_OPTIONS
  return [
    ...AUDIENCE_OPTIONS,
    {
      value: 'schools',
      get label(): string {
        return t('practice.audience.schools')
      },
    },
  ]
}

// -- UTC offset label ----------------------------------------------------------
// `UTC+3` beside a city of the timezone picker. It is computed from the IANA
// zone at call time, so a DST zone shows its current offset; what is stored
// stays the IANA id.

/**
 * Current UTC offset of an IANA zone, in minutes (east of UTC positive).
 * Computed via Intl from `at` (defaults to now), so it reflects DST.
 *
 * @returns Null when the zone is not a valid IANA id (Intl throws RangeError).
 */
function getOffsetMinutes(iana: string, at: Date = new Date()): number | null {
  try {
    // 'longOffset' yields e.g. "GMT+05:30" / "GMT" / "GMT-3"; parse it.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: iana,
      timeZoneName: 'longOffset',
    }).formatToParts(at)
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value ?? ''
    const m = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/)
    if (!m) return 0 // "GMT" with no digits == UTC.
    // Regex groups are typed `string | undefined` under noUncheckedIndexedAccess
    // even though a successful match guarantees [1] and [2]. Coalesce to keep
    // the compiler happy; "0" is also a safe runtime default for [3].
    const sign = m[1] === '-' ? -1 : 1
    const hours = parseInt(m[2] ?? '0', 10)
    const minutes = parseInt(m[3] ?? '0', 10)
    return sign * (hours * 60 + minutes)
  } catch {
    return null
  }
}

/**
 * Format a UTC offset (in minutes) iOS-style:
 *   `0      -> "UTC±0"`
 *   `+180   -> "UTC+3"`
 *   `-300   -> "UTC-5"`
 *   `+330   -> "UTC+5:30"`
 *   `+345   -> "UTC+5:45"`
 * Minutes are shown only when non-zero. Sign uses a plain hyphen "-".
 */
export function formatUtcOffset(iana: string, at: Date = new Date()): string {
  const total = getOffsetMinutes(iana, at)
  if (total === null) return 'UTC' // unknown zone -> bare UTC, no offset.
  if (total === 0) return 'UTC\u00B10' // "UTC±0"
  const sign = total > 0 ? '+' : '-'
  const abs = Math.abs(total)
  const hours = Math.floor(abs / 60)
  const minutes = abs % 60
  const mm = minutes > 0 ? `:${String(minutes).padStart(2, '0')}` : ''
  return `UTC${sign}${hours}${mm}`
}

// -- Direction / style options from the server catalog -------------------------

/** One direction choice of the shared taxonomy pickers (label plus catalog value). */
export interface DirectionOption {
  label: string
  value: string
}

/** One style choice of a direction's style picker. */
export interface StyleOption {
  label: string
  value: string
}

/** `Flat style value -> localized label` (live).
 *
 * @returns The localized label; an unknown value returns the raw key path --
 *  ask hasStyleLabel() first. */
export function styleLabel(styleValue: string): string {
  return t(`practice.styles.${styleValue}`)
}

/** Whether the app has its own wording for this style value. */
export function hasStyleLabel(styleValue: string): boolean {
  return i18n.global.te(`practice.styles.${styleValue}`, 'ru')
}

/** DISPLAY label for a catalog direction row: the live-locale wording when the
 *  app has one for the value, the server's own label otherwise. The DB catalog
 *  serves ONE label per row -- the ru storage canon (tz-i18n §3.1 item 1) --
 *  so on a non-ru UI the seeded directions would render Russian without this
 *  mapping. A catalog-only addition (an own method the admin approved into the
 *  catalog) carries a RANDOM slug (`custom_<8 hex>`), so its value finds no key;
 *  its label may still be one the ru seed names (i18n:display.direction.therapy),
 *  and then the seed key gives the live wording. Any other
 *  addition keeps the server label until the backend ships per-locale labels
 *  (BE-165). DISPLAY-ONLY: flattenMethods keeps composing the stored "direction
 *  — style" canon from the server labels, so storage never forks. */
export function directionDisplayLabel(value: string, catalogLabel: string): string {
  if (i18n.global.te(`display.direction.${value}`, 'ru')) return t(`display.direction.${value}`)
  return seedDirectionLabel(catalogLabel)
}

/** DISPLAY text of a direction known only by its label: the live wording when
 *  the ru seed names the label (i18n:display.direction.therapy), the label
 *  itself otherwise. The one place a label finds its key, for a catalog row
 *  with a random slug (directionDisplayLabel) and for a stored string no
 *  direction took (methodTaxonomy.ts: customMethodLabel). */
export function seedDirectionLabel(label: string): string {
  const seedKey = ruDirectionValueByLabel.get(label.trim())
  return seedKey === undefined ? label : t(`display.direction.${seedKey}`)
}

/** DISPLAY label for a catalog style row (same contract as
 *  directionDisplayLabel, against the practice.styles keys). */
export function styleDisplayLabel(value: string, catalogLabel: string): string {
  return hasStyleLabel(value) ? styleLabel(value) : catalogLabel
}

/** The catalog's directions as picker options, in the server's order.
 *
 * @returns `[]` while the catalog is unknown -- never a built-in substitute. */
export function catalogDirectionOptions(catalog: TaxonomyListResponse | null): DirectionOption[] {
  return (catalog?.directions ?? []).map((d) => ({
    value: d.value,
    label: directionDisplayLabel(d.value, d.label),
  }))
}

/** The styles of one catalog direction as picker options, in the server's order.
 *
 * @returns `[]` while the catalog is unknown, for no direction, and for a
 *  direction the catalog does not list or lists without styles. */
export function catalogStylesForDirection(
  catalog: TaxonomyListResponse | null,
  direction: string | undefined | null,
): StyleOption[] {
  const entry = catalog?.directions.find((d) => d.value === direction)
  return (entry?.styles ?? []).map((s) => ({
    value: s.value,
    label: styleDisplayLabel(s.value, s.label),
  }))
}
