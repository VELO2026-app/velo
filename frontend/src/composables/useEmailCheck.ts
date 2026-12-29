// =============================================================================
// VELO Frontend -- The format check of an email field (FE-550)
// =============================================================================
//
// The same manners on every address field: nothing is said while it is being
// typed; the error shows once the field is left or the form is submitted with
// a value that is not an address, and goes as soon as the value is right
// again. A field left empty or right has nothing to say later: what is typed
// into it next is quiet until it is left again.
//
// The error row opens the layout under the field. A field left by a press of
// the mouse or a finger is therefore judged on the release: judged at once,
// the link under the pointer would move away before its click.
// =============================================================================

import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { t } from '@/locales'
import { offWindowEvent, onWindowEvent } from '@/platform/dom'
import { isEmail } from '@/utils/inputRules'

/**
 * The field's error, the check before a submit, and the handler for blur.
 *
 * @remarks Call it in a component's setup: its window listeners are removed
 * with the component.
 *
 * @param address - What the field holds.
 * @param field - The field, focused when the check before a submit fails.
 */
export function useEmailCheck(
  address: Ref<string>,
  field: Readonly<Ref<{ focus: () => void } | null>>,
) {
  const shown = ref(false)
  const invalid = computed(() => address.value.trim() !== '' && !isEmail(address.value))
  watch(invalid, (now) => {
    if (!now) shown.value = false
  })

  function judge(): void {
    shown.value = invalid.value
  }

  // Mouse events, not pointer events: a touch ends its pointer events before
  // the focus moves, and sends mousedown, blur, mouseup after that.
  let pressing = false
  let leftByPress = false
  function onMouseDown(): void {
    pressing = true
  }
  function onMouseUp(): void {
    pressing = false
    if (!leftByPress) return
    leftByPress = false
    // The click still lands: its target was fixed before this release.
    judge()
  }
  onWindowEvent('mousedown', onMouseDown, true)
  onWindowEvent('mouseup', onMouseUp, true)
  onScopeDispose(() => {
    offWindowEvent('mousedown', onMouseDown, true)
    offWindowEvent('mouseup', onMouseUp, true)
  })

  return {
    /** The words under the field, '' for none. */
    formatError: computed((): string =>
      shown.value && invalid.value ? t('auth.email.notice.address_invalid') : '',
    ),
    /**
     * Call before a submit: false, with the error shown and the field focused,
     * when it is not an address.
     */
    checkFormat: (): boolean => {
      judge()
      if (isEmail(address.value)) return true
      field.value?.focus()
      return false
    },
    onAddressBlur: (): void => {
      if (pressing) leftByPress = true
      else judge()
    },
    /** Forget what was said: the form is opened anew, a stored value is not judged. */
    resetFormat: (): void => {
      leftByPress = false
      shown.value = false
    },
  }
}
