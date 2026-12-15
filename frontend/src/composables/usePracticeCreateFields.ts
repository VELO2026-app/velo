// =============================================================================
// VELO Frontend -- usePracticeCreateFields (FE-451)
// =============================================================================
//
// The model of the create-practice fields, shared by the master's create screen
// and the admin's form for a master: the values and their validation, the
// service kind, the price and the direction / style pickers. What differs per
// screen comes in as options: whose methods the pickers offer, the zone the
// date is typed in, where the default price and the catalog are read from.
// Who the practice is for, its audience and the send stay with the screen.
// =============================================================================

import { computed, reactive, type ComputedRef } from 'vue'
import type { TaxonomyCatalog } from '@/composables/queries/taxonomy'
import { useAppSettings } from '@/composables/queries/appSettings'
import {
  durationOptions,
  emptyPracticeForm,
  practiceLimits,
  usePracticeForm,
  type PracticeFormErrors,
  type PracticeFormValues,
} from '@/composables/usePracticeForm'
import { usePracticePrice } from '@/composables/usePracticePrice'
import {
  usePracticeServiceKind,
  type PracticeServiceKindField,
} from '@/composables/usePracticeServiceKind'
import {
  usePracticeTaxonomyOptions,
  type PracticeTaxonomyOptions,
} from '@/composables/usePracticeTaxonomyOptions'
import type { AppSettings } from '@/api/types'

/** What a screen tells the model about its practice. */
export interface PracticeCreateFieldsOptions {
  /** The zone the date and time are typed in. */
  timezone: string | null | undefined
  /** The confirmed methods of the practice's master (see usePracticeTaxonomyOptions). */
  methods: () => string[] | null | undefined
  /** Another catalog than the caller's own: the admin's, for a master's private rows. */
  catalog?: TaxonomyCatalog
  /** Where the default price of a paid practice is read from; the master's route by default. */
  loadDefaultPrice?: () => Promise<number | null>
}

/** The fields of a create form, as `PracticeFormFields` draws them. */
export interface PracticeCreateFields {
  form: PracticeFormValues
  errors: PracticeFormErrors
  validate: () => boolean
  serviceKind: PracticeServiceKindField
  taxonomy: PracticeTaxonomyOptions
  /** Whether the form may say "paid" (usePracticePrice). */
  paidOffered: ComputedRef<boolean>
  durationChoices: ComputedRef<{ label: string; value: string }[]>
  appSettings: ComputedRef<Readonly<AppSettings>>
}

/**
 * The fields of a new practice.
 *
 * @remarks `checkFuture` always: a create needs a start ahead. The kind is
 * required while the instance has kinds (BE-318).
 */
export function usePracticeCreateFields(
  options: PracticeCreateFieldsOptions,
): PracticeCreateFields {
  // FE-396 (BE-318): the service-kind picker needs the form's values and the
  // form's rules need the picker. The values are made reactive first:
  // usePracticeForm keeps an already reactive object as it is.
  const values = reactive(emptyPracticeForm(options.timezone))
  const serviceKind = usePracticeServiceKind(values)
  // FE-436: the bounds of the duration, the places and a series are the
  // instance's settings.
  const appSettings = useAppSettings()
  const { form, errors, validate } = usePracticeForm(values, () => ({
    checkFuture: true,
    serviceKindRequired: serviceKind.required.value,
    limits: practiceLimits(appSettings.value),
  }))
  const durationChoices = computed(() =>
    durationOptions(practiceLimits(appSettings.value).duration, form.duration_minutes),
  )
  // FE-420: whether "paid" is on offer, and the starting price of the field.
  const { paidOffered } = usePracticePrice(form, undefined, options.loadDefaultPrice)
  const taxonomy = usePracticeTaxonomyOptions(form, options.methods, () => null, options.catalog)

  return {
    form,
    errors,
    validate,
    serviceKind,
    taxonomy,
    paidOffered,
    durationChoices,
    appSettings,
  }
}
