// =============================================================================
// VELO Frontend -- usePracticeServiceKind (FE-396, BE-318)
// =============================================================================
//
// The service-kind picker of the practice form (create and edit). The options
// are the instance's ACTIVE kinds (GET /service-kinds). Three states of the
// catalog drive the field:
//   - not read yet / the read failed: the field is a loader / an error with
//     Retry, and on create the submit stays refused (an unknown catalog must
//     not read as "no kinds" -- the backend would answer 400 on the send);
//   - read, no active kind: the field is hidden and nothing is sent -- the
//     backend refuses any value then;
//   - read, kinds on offer: the field is required on create.
//
// The backend checks only a CHANGE of the kind (practices/service_kinds.py).
// An edit keeps the stored kind on offer even when it has since been switched
// off, says so, and a save that leaves it alone does not send it. A practice
// stored without a kind stays editable: the field is optional on edit.
//
// FE-457: on create the kind also sets the default number of places. A kind
// billed per participant (a consultation) is a one-to-one session and starts
// with 1; a kind billed as a whole event (BE-323: a webinar, group therapy, a
// training) has no default. The catalog is the instance's own data, so an
// instance without kinds keeps the empty field. Edit never writes the places.
// =============================================================================

import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { ApiResponseError } from '@/api/client'
import { errorMessage } from '@/composables/useApiError'
import { useServiceKinds } from '@/composables/queries/serviceKinds'
import { t } from '@/locales'

/** What the field shows: the read is on, it failed, the instance has no kinds, or kinds are on offer. */
export type ServiceKindFieldState = 'loading' | 'failed' | 'none' | 'ready'

/** One entry of the picker. */
export interface ServiceKindOption {
  value: string
  label: string
}

// The two refusals a send of a kind can get (practices/service_kinds.py).
const REFUSAL_CODES = ['service_kind_required', 'service_kind_not_active'] as const

/** What the form shows for the field, and what drives it. */
export interface PracticeServiceKindField {
  state: ComputedRef<ServiceKindFieldState>
  /** The active kinds plus, on edit, the stored one when it is off. */
  options: ComputedRef<ServiceKindOption[]>
  /** The practice must take a kind: create, with kinds on offer or not yet known. */
  required: ComputedRef<boolean>
  /** A note under the field (the stored kind is switched off); '' when none. */
  hint: ComputedRef<string>
  /** The backend's refusal of the last submit; '' when none. */
  refusal: Ref<string>
  /** Ask for the kinds again. */
  reload: () => Promise<unknown>
  /**
   * The master picked a kind; `previous` is the one the field held before. On
   * create it moves the default number of places with the kind.
   */
  onPicked: (previous: string) => void
  /**
   * Give an empty places field the default of the kind in the form, for a kind
   * the screen set itself (a template). Does nothing on edit.
   */
  fillDefaultPlaces: () => void
  /** Forget the refusal before a new submit. */
  clearRefusal: () => void
  /**
   * Read a failed create or save.
   *
   * @returns True when it was a refusal of the kind: it is then in `refusal`
   * and needs no toast; the kinds are asked for again (the one on screen is stale).
   */
  takeRefusal: (e: unknown) => boolean
}

/**
 * The service-kind picker of the practice form.
 *
 * @remarks A pick the active kinds do not hold is cleared once they are known
 * (a restored draft, a kind switched off meanwhile); on edit it falls back to
 * the stored kind instead, so that clearing never reads as removing it. On
 * create a number of places other than the default 1 is the master's own and
 * stays.
 * @param form - The form whose `service_kind` the picker drives.
 * @param stored - The kind the practice record holds ('' for none); omitted on create.
 */
export function usePracticeServiceKind(
  form: { service_kind: string; max_participants_raw: string },
  stored?: () => string,
): PracticeServiceKindField {
  const { kinds, failed, reload } = useServiceKinds()
  const refusal = ref('')

  const state = computed<ServiceKindFieldState>(() => {
    if (kinds.value === null) return failed.value ? 'failed' : 'loading'
    return kinds.value.length === 0 ? 'none' : 'ready'
  })

  const keptValue = (): string => stored?.() ?? ''

  const options = computed<ServiceKindOption[]>(() => {
    const listed = (kinds.value ?? []).map((k) => ({ value: k.value, label: k.label }))
    const kept = keptValue()
    // The stored kind stays on offer, marked, when the catalog no longer lists it.
    if (kept && kinds.value && !listed.some((o) => o.value === kept)) {
      // The practice record carries the value only, so the switched-off kind is
      // named by what it is, never by its machine value.
      return [...listed, { value: kept, label: t('practice.serviceKind.retiredOption') }]
    }
    return listed
  })

  const required = computed(() => stored === undefined && state.value !== 'none')

  const hint = computed(() => {
    const kept = keptValue()
    if (!kept || form.service_kind !== kept || !kinds.value || kinds.value.length === 0) return ''
    return kinds.value.some((k) => k.value === kept) ? '' : t('practice.serviceKind.retiredHint')
  })

  watch([kinds, () => form.service_kind], () => {
    const known = kinds.value
    if (known === null) return
    const kept = keptValue()
    const pick = form.service_kind
    if (!pick || pick === kept || known.some((k) => k.value === pick)) return
    form.service_kind = kept
  })

  // FE-457: an active kind billed per participant is a one-to-one session.
  const isOneToOne = (value: string): boolean =>
    (kinds.value ?? []).some((k) => k.value === value && !k.billed_per_event)

  function fillDefaultPlaces(): void {
    if (stored !== undefined || form.max_participants_raw !== '') return
    if (isOneToOne(form.service_kind)) form.max_participants_raw = '1'
  }

  function onPicked(previous: string): void {
    refusal.value = ''
    if (stored !== undefined) return
    if (isOneToOne(form.service_kind)) fillDefaultPlaces()
    // The 1 of a one-to-one kind leaves with it: an event must not keep it.
    else if (form.max_participants_raw === '1' && isOneToOne(previous)) {
      form.max_participants_raw = ''
    }
  }

  function clearRefusal(): void {
    refusal.value = ''
  }

  function takeRefusal(e: unknown): boolean {
    if (!(e instanceof ApiResponseError) || e.status !== 400) return false
    const code = REFUSAL_CODES.find((c) => c === e.code)
    if (!code) return false
    refusal.value = errorMessage(code)
    void reload()
    return true
  }

  return {
    state,
    options,
    required,
    hint,
    refusal,
    reload,
    onPicked,
    fillDefaultPlaces,
    clearRefusal,
    takeRefusal,
  }
}
