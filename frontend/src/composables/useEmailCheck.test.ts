// =============================================================================
// VELO Frontend -- useEmailCheck (FE-550): when an address field speaks up
// =============================================================================
//
// The composable alone: the address, the field to focus, the blur and the
// mouse. Each form's own test proves it wires the blur and the field.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useEmailCheck } from '@/composables/useEmailCheck'

const WORDS = 'Это не похоже на адрес почты.'

let scope = effectScope()

afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
})

function emailCheck() {
  scope = effectScope()
  const address = ref('')
  const focus = vi.fn()
  const field = ref({ focus })
  const check = scope.run(() => useEmailCheck(address, field))
  if (!check) throw new Error('the scope is stopped')
  async function type(value: string): Promise<void> {
    address.value = value
    await nextTick()
  }
  return { ...check, type, focus }
}

const press = (): boolean => window.dispatchEvent(new MouseEvent('mousedown'))
const release = (): boolean => window.dispatchEvent(new MouseEvent('mouseup'))

describe('useEmailCheck', () => {
  it('says nothing while the address is typed, and says it once the field is left', async () => {
    const c = emailCheck()
    await c.type('anna')
    expect(c.formatError.value).toBe('')

    c.onAddressBlur()

    expect(c.formatError.value).toBe(WORDS)
  })

  it('stays quiet on the first letter after an empty field was left', async () => {
    const c = emailCheck()
    c.onAddressBlur()

    await c.type('a')

    expect(c.formatError.value).toBe('')
  })

  it('stays quiet while a right address is edited after it was left', async () => {
    const c = emailCheck()
    await c.type('anna@example.com')
    c.onAddressBlur()

    await c.type('anna@example')

    expect(c.formatError.value).toBe('')
  })

  it('goes once the value is right, and does not come back while typing', async () => {
    const c = emailCheck()
    await c.type('anna')
    c.onAddressBlur()

    await c.type('anna@example.com')
    expect(c.formatError.value).toBe('')
    await c.type('anna@example')

    expect(c.formatError.value).toBe('')
  })

  it('passes a right address before a submit and leaves the focus alone', async () => {
    const c = emailCheck()
    await c.type('anna@example.com')

    expect(c.checkFormat()).toBe(true)
    expect(c.focus).not.toHaveBeenCalled()

    // The form was closed and opened again: the first letter is quiet.
    await c.type('')
    await c.type('a')
    expect(c.formatError.value).toBe('')
  })

  it('refuses a wrong address before a submit, says why and focuses the field', async () => {
    const c = emailCheck()
    await c.type('anna')

    expect(c.checkFormat()).toBe(false)

    expect(c.formatError.value).toBe(WORDS)
    expect(c.focus).toHaveBeenCalledOnce()
  })

  it('judges a field left by a press on the release, so the click under it still lands', async () => {
    const c = emailCheck()
    await c.type('anna')

    press()
    c.onAddressBlur()
    expect(c.formatError.value).toBe('')
    release()

    expect(c.formatError.value).toBe(WORDS)
  })

  it('says nothing after a click that left the field where it was', async () => {
    const c = emailCheck()
    await c.type('anna')

    press()
    release()

    expect(c.formatError.value).toBe('')
  })

  it('judges at once when the field is left by the keyboard after a click', async () => {
    const c = emailCheck()
    await c.type('anna')
    press()
    release()

    c.onAddressBlur()

    expect(c.formatError.value).toBe(WORDS)
  })

  it('judges one leave once: a later click says nothing about a new value', async () => {
    const c = emailCheck()
    await c.type('anna')
    press()
    c.onAddressBlur()
    release()
    await c.type('anna@example.com')
    await c.type('anna')

    press()
    release()

    expect(c.formatError.value).toBe('')
  })

  it('takes its mouse listeners off the window with the component', () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    emailCheck()

    scope.stop()

    expect(added.mock.calls.map((call) => call[0])).toEqual(['mousedown', 'mouseup'])
    expect(removed.mock.calls).toEqual(added.mock.calls)
  })
})

describe('resetFormat', () => {
  it('forgets what was said, so a stored value opens without an error', async () => {
    const c = emailCheck()
    await c.type('anna')
    c.onAddressBlur()
    expect(c.formatError.value).toBe(WORDS)

    c.resetFormat()

    expect(c.formatError.value).toBe('')
  })

  it('drops a judgement that was waiting for the release of a press', async () => {
    const c = emailCheck()
    await c.type('anna')
    press()
    c.onAddressBlur()

    c.resetFormat()
    release()

    expect(c.formatError.value).toBe('')
  })
})
