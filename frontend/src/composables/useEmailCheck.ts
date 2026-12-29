// =============================================================================
// VELO Frontend -- The format check of an email field (FE-550)
// =============================================================================
//
// The same manners on every address field: nothing is said while it is being
// typed for the first time; the error shows once the field is left or the form
// is submitted, and goes as soon as the value is right again.
// =============================================================================

import { computed, ref, watch, type Ref } from 'vue'
import { t } from '@/locales'
import { isEmail } from '@/utils/inputRules'

/** The field's error, the check before a submit, and the handler for blur. */
export function useEmailCheck(address: Ref<string>) {
  const shown = ref(false)
  const invalid = computed(() => address.value.trim() !== '' && !isEmail(address.value))
  watch(invalid, (now) => {
    if (!now) shown.value = false
  })

  return {
    /** The words under the field, '' for none. */
    formatError: computed((): string =>
      shown.value && invalid.value ? t('auth.email.notice.address_invalid') : '',
    ),
    /** Call before a submit: false (and the error shown) when it is not an address. */
    checkFormat: (): boolean => {
      shown.value = true
      return isEmail(address.value)
    },
    onAddressBlur: (): void => {
      shown.value = true
    },
  }
}
