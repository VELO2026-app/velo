// =============================================================================
// VELO Frontend -- the instance's settings on Pinia Colada (FE-436)
// =============================================================================
//
// One entry for every screen that shows or checks a value of the settings. The
// answer is kept in utils/appSettings, which plain helpers read.
//
// staleTime 0: an admin changes a value while the app stays open, so every
// mount and every return to the app asks again; the last answer holds
// meanwhile. The admin's own change invalidates it (queries/admin.ts).
// =============================================================================

import { computed, ref, type ComputedRef, type WritableComputedRef } from 'vue'
import { defineQueryOptions, useQuery, type QueryCache } from '@pinia/colada'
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
  staleTime: 0,
})

/** How long a phrase waits for the settings before it takes the last answer. */
const REFRESH_WAIT_MS = 3_000

/**
 * Ask for the settings now, outside any screen that reads them: before a
 * phrase that names one of them is built. A failed or slow request keeps the
 * last answer.
 */
export async function refreshAppSettings(queryCache: QueryCache): Promise<void> {
  const answered = queryCache.fetch(queryCache.ensure(appSettingsQuery)).catch(() => {})
  await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_MS))])
}

/**
 * The settings for a screen: the server's starting values until the first
 * answer and after a failed request, then the last answer. No loading or error
 * state: the server checks every value again on its side.
 */
export function useAppSettings(): ComputedRef<Readonly<AppSettings>> {
  useQuery(appSettingsQuery)
  return computed(() => appSettings())
}

/** The discount of a promo form, over the ones the instance allows. */
export interface AllowedDiscount {
  /**
   * The select's value: the preferred discount until the person picks one,
   * then the pick; '' once the instance no longer allows the pick.
   */
  value: WritableComputedRef<string>
  /** The discounts the instance allows now, whole percent. */
  allowed: ComputedRef<readonly number[]>
  /**
   * The picked discount the instance has taken away, else null: the form says
   * so and sends nothing until the person picks again.
   */
  withdrawn: ComputedRef<number | null>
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
  const withdrawn = computed(() => {
    if (picked.value === null) return null
    const percent = Number(picked.value)
    return allowed.value.includes(percent) ? null : percent
  })
  const value = computed({
    get: () => (withdrawn.value === null ? (picked.value ?? start.value) : ''),
    set: (next: string) => {
      picked.value = next
    },
  })
  return {
    value,
    allowed,
    withdrawn,
    changed: computed(() => value.value !== start.value),
    reset: () => {
      picked.value = null
    },
  }
}
