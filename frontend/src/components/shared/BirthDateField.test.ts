// =============================================================================
// VELO Frontend -- BirthDateField Tests (FE-556)
// =============================================================================
//
// The date of birth is a field drawn as a button. .velo-field-trigger draws its
// ring on focus, and a tap gives a button no focus by itself.
// =============================================================================

import { afterEach, describe, expect, it } from 'vitest'
import { createApp, type App } from 'vue'
import { createTestI18n } from '@/locales/testing'
import BirthDateField from '@/components/shared/BirthDateField.vue'

let app: App | null = null
let host: HTMLElement | null = null

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('BirthDateField trigger', () => {
  it('wears the field ring and takes focus when pressed', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(BirthDateField, { modelValue: '' }).use(createTestI18n())
    app.mount(host)
    const trigger = host.querySelector<HTMLButtonElement>('.birth-date-field__trigger')

    expect(trigger?.classList.contains('velo-field-trigger')).toBe(true)
    trigger?.click()
    expect(document.activeElement).toBe(trigger)
  })
})
