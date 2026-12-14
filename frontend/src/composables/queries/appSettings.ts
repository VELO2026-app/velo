// =============================================================================
// VELO Frontend -- the instance's settings on Pinia Colada (FE-436)
// =============================================================================
//
// One entry for every screen that shows or checks a value of the settings. A
// mount after the answer went stale and a return to the app ask again; the
// admin's own change invalidates it (queries/admin.ts). The answer is kept in
// utils/appSettings, which plain helpers read.
// =============================================================================

import { computed, ref, type ComputedRef, type WritableComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getAppSettings } from '@/api/settings'
import type { AppSettings } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { appSettings, applyAppSettings } from '@/utils/appSettings'

/** Query options of the app's settings; the answer also primes utils/appSettings. */
export const appSettingsQuery = defineQueryOptions({
  key: keys.settings.app(),
  query: async (): Promise<AppSettings> => {
    const answer = await getAppSettings()
    applyAppSettings(answer)
    return answer
  },
})

/**
 * The settings for a screen: the server's starting values until the first
 * answer and after a failed request, then the last answer. No loading or error
 * state: the server checks every value again on its side.
 */
export function useAppSettings(): ComputedRef<Readonly<AppSettings>> {
  useQuery(appSettingsQuery)
  return computed(() => appSettings())
}

/** The discount of a promo form, kept among the ones the instance allows. */
export interface AllowedDiscount {
  /** The select's value: the person's pick while it is allowed, else the preferred one. */
  value: WritableComputedRef<string>
  /** The discounts the instance allows now, whole percent. */
  allowed: ComputedRef<readonly number[]>
  /** The person picked another one than the form opens with. */
  changed: ComputedRef<boolean>
  /** Forget the pick (a form opened anew). */
  reset: () => void
}

/**
 * The discount field of a promo form over the instance's allowed list.
 *
 * @param preferred - the discount the form opens with, chosen among the allowed
 *  ones (never empty: the server keeps 1 to 10 of them)
 */
export function useAllowedDiscount(
  preferred: (allowed: readonly number[]) => number,
): AllowedDiscount {
  const settings = useAppSettings()
  const allowed = computed(() => settings.value.promo_allowed_discounts)
  const picked = ref<string | null>(null)
  const start = computed(() => String(preferred(allowed.value)))
  const value = computed({
    get: () =>
      picked.value !== null && allowed.value.includes(Number(picked.value))
        ? picked.value
        : start.value,
    set: (next: string) => {
      picked.value = next
    },
  })
  return {
    value,
    allowed,
    changed: computed(() => value.value !== start.value),
    reset: () => {
      picked.value = null
    },
  }
}
