// =============================================================================
// VELO Frontend -- usePracticeTaxonomyOptions (FE-157 stage 4, track 4A)
// =============================================================================
//
// The direction / style pickers of the practice form (create and edit). The
// rows come from the server catalog (FE-374) and are filtered to the CONFIRMED
// methods of the practice's master: the backend validates direction / style
// against both (practices/service.py), so offering anything else only produces
// a late refusal on submit (PROMPT №546/№556).
//
// A stored practice may hold a direction or style that has since been switched
// off, removed, or taken from the master's methods. The backend validates only
// a CHANGED value, so the edit screen keeps the stored pair on offer, says
// when it is off, and a save that leaves it alone does not send it.
// =============================================================================

import { computed, reactive, watch, type ComputedRef } from 'vue'
import { ApiResponseError } from '@/api/client'
import { useMasterProfile } from '@/composables/queries/master'
import { useTaxonomyCatalog, type TaxonomyCatalog } from '@/composables/queries/taxonomy'
import { t } from '@/locales'
import {
  catalogDirectionOptions,
  catalogStylesForDirection,
  type DirectionOption,
  type StyleOption,
} from '@/utils/practiceOptions'
import {
  directionLabel,
  parseMethods,
  resolveStyleLabel,
  type MethodSelection,
} from '@/utils/methodTaxonomy'

/** The pair of form fields the pickers drive. */
export interface TaxonomyFields {
  direction: string
  style: string
}

/**
 * Keep a direction / style pick only while the confirmed set still allows it.
 *
 * @remarks A style survives only under a surviving direction, and only when
 * confirmed for THAT direction. A direction confirmed without a style offers
 * no styles at all (the backend is equally strict).
 * @returns The pick with every refused half cleared to ''.
 * @example
 * ```ts
 * keepConfirmedPick({ directions: ['yoga'], styles: { yoga: ['hatha'] } }, 'yoga', 'vinyasa')
 * // -> { direction: 'yoga', style: '' }
 * ```
 */
export function keepConfirmedPick(
  confirmed: Pick<MethodSelection, 'directions' | 'styles'> | null,
  direction: string | null | undefined,
  style: string | null | undefined,
): TaxonomyFields {
  const directionOk = !!confirmed && !!direction && confirmed.directions.includes(direction)
  if (!directionOk) return { direction: '', style: '' }
  const styleOk = !!style && (confirmed.styles[direction] ?? []).includes(style)
  return { direction, style: styleOk ? style : '' }
}

// The backend's catalog refusals share the generic `bad_request` code, so they
// are told apart by their text (backend practices/service.py). The request id
// suffix follows the text, hence anchored at the start only.
const DIRECTION_REFUSAL = /^direction '[^']*' is (?:not|no longer) an active direction/
const STYLE_REFUSAL =
  /^(?:style for direction '[^']*' must be one of|direction '[^']*' does not admit a style)/

/**
 * Which field a failed create or save refuses on the catalog's behalf.
 *
 * @returns Null for any other failure.
 */
export function catalogRefusalField(e: unknown): keyof TaxonomyFields | null {
  if (!(e instanceof ApiResponseError) || e.status !== 400) return null
  if (DIRECTION_REFUSAL.test(e.detail)) return 'direction'
  return STYLE_REFUSAL.test(e.detail) ? 'style' : null
}

/** What the form shows next to the two pickers, and what drives them. */
export interface PracticeTaxonomyOptions {
  /** The master's confirmed set; null while the methods or the catalog are unknown. */
  confirmedMethods: ComputedRef<MethodSelection | null>
  directionOptions: ComputedRef<DirectionOption[]>
  styleOptions: ComputedRef<StyleOption[]>
  /** A note under the direction picker (switched off, empty catalog, nothing to offer); '' when none. */
  directionHint: ComputedRef<string>
  /** A note under the style picker (the stored style is switched off); '' when none. */
  styleHint: ComputedRef<string>
  /** The backend's catalog refusal of the last submit, per field; '' when none. */
  refusals: TaxonomyFields
  /** The catalog has not answered yet. */
  catalogLoading: ComputedRef<boolean>
  /** The catalog could not be read and there is nothing to offer. */
  catalogFailed: ComputedRef<boolean>
  /** Ask for the catalog again. */
  reloadCatalog: () => Promise<unknown>
  /** The master picked another direction. */
  onDirectionChange: () => void
  /** The master picked another style. */
  onStyleChange: () => void
  /** Forget the refusals before a new submit. */
  clearRefusals: () => void
  /**
   * Read a failed create or save.
   *
   * @returns True when it was a catalog refusal: it is then in `refusals` and
   * needs no toast; the catalog is asked for again.
   */
  takeRefusal: (e: unknown) => boolean
}

/**
 * Direction / style options for the practice form, from the server catalog,
 * filtered to the master's confirmed methods.
 *
 * @remarks Fails CLOSED: while the caller's profile has not loaded, the methods
 * source is null (not loaded, or its load failed) or the catalog is unknown,
 * nothing but the stored pair is offered -- an unknown or empty confirmed set
 * must not read as "everything is allowed". In the normal flow
 * masterStatusGuard awaits the profile before either screen mounts.
 * Deliberately fed by confirmed methods only, never by a pending method change
 * request: an unapproved request must not unlock a direction early. A pick the
 * known set does not allow is cleared, whenever it appeared (a restored draft,
 * a change of the target master, a row switched off meanwhile).
 * @param form - The form whose `direction` / `style` the pickers drive.
 * @param methods - The confirmed method strings of the practice's master.
 * @param stored - The pair the practice record holds (edit only).
 * @param source - Another catalog to offer and to read the methods against
 * (FE-451: the admin's form for a master offers the whole catalog, the master's
 * private rows included). The caller's own profile is then not waited for: the
 * methods are not the caller's.
 */
export function usePracticeTaxonomyOptions(
  form: TaxonomyFields,
  methods: () => string[] | null | undefined,
  stored: () => TaxonomyFields | null = () => null,
  source?: TaxonomyCatalog,
): PracticeTaxonomyOptions {
  // Read-only: the screen loads the profile (or masterStatusGuard did).
  const profileLoaded = source ? computed(() => true) : useMasterProfile(false).loaded
  const { catalog, loading, failed, reload } = source ?? useTaxonomyCatalog()

  const confirmedMethods = computed(() => {
    const list = methods()
    if (!list || !profileLoaded.value || !catalog.value) return null
    return parseMethods(list, { acceptValues: true, ...(source && { catalog: catalog.value }) })
  })

  /** The stored value stays on offer even when the lists no longer hold it. */
  function withStored(
    listed: DirectionOption[],
    kept: string,
    name: (value: string) => string,
  ): DirectionOption[] {
    if (!kept || listed.some((o) => o.value === kept)) return listed
    // Only a known catalog can say the row is off.
    const label = catalog.value
      ? t('practice.taxonomy.retiredOption', { name: name(kept) })
      : name(kept)
    return [...listed, { value: kept, label }]
  }

  function storedStyleFor(direction: string): string {
    const pick = stored()
    return pick && pick.direction === direction ? pick.style : ''
  }

  const directionOptions = computed(() => {
    const confirmed = confirmedMethods.value
    const kept = stored()?.direction ?? ''
    const listed = catalogDirectionOptions(catalog.value).filter(
      (o) => o.value === kept || !!confirmed?.directions.includes(o.value),
    )
    return withStored(listed, kept, directionLabel)
  })

  const styleOptions = computed(() => {
    const direction = form.direction
    const allowed = confirmedMethods.value?.styles[direction] ?? []
    const kept = storedStyleFor(direction)
    const listed = catalogStylesForDirection(catalog.value, direction).filter(
      (o) => o.value === kept || allowed.includes(o.value),
    )
    return withStored(listed, kept, (value) => resolveStyleLabel(direction, value))
  })

  function isListedDirection(value: string): boolean {
    return catalogDirectionOptions(catalog.value).some((o) => o.value === value)
  }

  const directionHint = computed(() => {
    if (!catalog.value) return ''
    // Checked first: with nothing in the catalog there is no "other one" to choose.
    if (catalog.value.directions.length === 0) return t('practice.taxonomy.catalogEmpty')
    const kept = stored()?.direction
    if (kept && form.direction === kept && !isListedDirection(kept)) {
      return t('practice.taxonomy.retiredDirectionHint')
    }
    if (confirmedMethods.value && directionOptions.value.length === 0) {
      return t('practice.taxonomy.noneAvailable')
    }
    return ''
  })

  const styleHint = computed(() => {
    const kept = storedStyleFor(form.direction)
    // A switched-off direction takes its styles with it: the direction's note says so once.
    if (!kept || form.style !== kept || !isListedDirection(form.direction)) return ''
    const listed = catalogStylesForDirection(catalog.value, form.direction)
    return listed.some((o) => o.value === kept) ? '' : t('practice.taxonomy.retiredStyleHint')
  })

  watch([confirmedMethods, () => form.direction, () => form.style], () => {
    const confirmed = confirmedMethods.value
    if (!confirmed) return
    if (form.direction && form.direction === stored()?.direction) {
      const allowed = confirmed.styles[form.direction] ?? []
      // Back to the stored style, not to none: clearing it would remove it on save.
      if (form.style !== storedStyleFor(form.direction) && !allowed.includes(form.style)) {
        form.style = storedStyleFor(form.direction)
      }
      return
    }
    Object.assign(form, keepConfirmedPick(confirmed, form.direction, form.style))
  })

  const refusals = reactive<TaxonomyFields>({ direction: '', style: '' })

  function clearRefusals(): void {
    refusals.direction = ''
    refusals.style = ''
  }

  /** The previous style is likely invalid for the new direction; back on the stored one, restore it. */
  function onDirectionChange(): void {
    form.style = storedStyleFor(form.direction)
    clearRefusals()
  }

  function onStyleChange(): void {
    refusals.style = ''
  }

  function takeRefusal(e: unknown): boolean {
    const field = catalogRefusalField(e)
    if (!field) return false
    // Two literal calls: scripts/key-audit.mjs does not see a key inside a ternary.
    refusals[field] =
      field === 'direction'
        ? t('practice.taxonomy.directionRefused')
        : t('practice.taxonomy.styleRefused')
    // The catalog on screen offered the refused row: it is stale.
    void reload()
    return true
  }

  return {
    confirmedMethods,
    directionOptions,
    styleOptions,
    directionHint,
    styleHint,
    refusals,
    catalogLoading: loading,
    catalogFailed: failed,
    reloadCatalog: reload,
    onDirectionChange,
    onStyleChange,
    clearRefusals,
    takeRefusal,
  }
}
