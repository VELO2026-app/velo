// =============================================================================
// VELO Frontend -- usePracticePrice (FE-420)
// =============================================================================
//
// What the payment block of the practice form (create and edit) takes from the
// instance:
//
//   - With the option `payments` off no practice BECOMES paid (the backend
//     answers 409 payments_unavailable), so the paid option is not offered. A
//     practice stored paid keeps it: its price still changes and it may become
//     free.
//   - The price field of a paid practice starts with the admin's default
//     (GET /masters/me/default-practice-price, BE-344) when it is empty. It is
//     only a starting value: what the master typed is never written over.
//     `null` (no default holds today) and a value below the form's minimum
//     (0: the admin switched it off) put nothing in, and neither does a failed
//     read -- the field just starts empty.
// =============================================================================

import { computed, onMounted, ref, watch, type ComputedRef } from 'vue'
import { getDefaultPracticePrice } from '@/api/masters'
import { isOptionEnabled } from '@/platform/instance'
import { amountText, MIN_PRACTICE_PRICE_CENTS } from '@/utils/priceInput'

/**
 * Drive `is_free` and `price_raw` of the practice form.
 *
 * @param form - The form the payment block edits.
 * @param storedPaid - Whether the practice record is paid; omitted on create.
 * @param loadDefault - Where the default price is read from: the master's route
 * by default; the admin's console reads it from its own prices (FE-451), the
 * master's route being closed to an admin.
 * @returns `paidOffered`: whether the form may say "paid". While it may not,
 * the form is held free (a draft saved before the option went off).
 */
export function usePracticePrice(
  form: { is_free: boolean; price_raw: string },
  storedPaid?: () => boolean,
  loadDefault: () => Promise<number | null> = async () =>
    (await getDefaultPracticePrice()).amount_cents,
): { paidOffered: ComputedRef<boolean> } {
  const paymentsOn = isOptionEnabled('payments')
  const paidOffered = computed(() => paymentsOn || (storedPaid?.() ?? false))
  const defaultCents = ref<number | null>(null)

  onMounted(async () => {
    // The route is closed with the option (404).
    if (!paymentsOn) return
    try {
      defaultCents.value = await loadDefault()
    } catch {
      // A starting value only: without it the master types the price.
    }
  })

  // On the choice of "paid" and on the answer, whichever comes last. Clearing
  // the field while typing triggers neither, so it stays empty.
  watch([() => form.is_free, defaultCents], () => {
    const cents = defaultCents.value
    if (form.is_free || form.price_raw !== '') return
    if (cents === null || cents < MIN_PRACTICE_PRICE_CENTS) return
    form.price_raw = amountText(cents)
  })

  watch([paidOffered, () => form.is_free], () => {
    if (!paidOffered.value && !form.is_free) form.is_free = true
  })

  return { paidOffered }
}
