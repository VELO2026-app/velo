// =============================================================================
// VELO Frontend -- PracticeSchedulePicker Tests (FE-556)
// =============================================================================
//
// WebKit does not focus a tapped button, and happy-dom's click() does not either:
// the trigger takes focus itself, so it shows its ring and the sheet it opens
// hands focus back to it on close. The look of the ring is a browser's business
// (e2e/field-rim.spec.ts).
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createTestI18n } from '@/locales/testing'
import PracticeSchedulePicker from '@/components/shared/PracticeSchedulePicker.vue'

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  ApiResponseError: class {},
}))

let app: App | null = null
let host: HTMLElement | null = null

function mount(kind: 'date' | 'time'): HTMLButtonElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(PracticeSchedulePicker, { kind, modelValue: '', placeholder: 'Pick' }),
  }).use(createTestI18n())
  app.mount(host)
  const trigger = host.querySelector<HTMLButtonElement>('.practice-schedule-picker__trigger')
  if (!trigger) throw new Error('no trigger')
  return trigger
}

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
}

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  document.body.innerHTML = ''
})

describe('PracticeSchedulePicker trigger focus', () => {
  it.each(['date', 'time'] as const)(
    '%s: the pressed trigger takes focus, and gets it back when the sheet closes',
    async (kind) => {
      const trigger = mount(kind)

      trigger.click()
      expect(document.activeElement).toBe(trigger)
      await flush()
      expect(document.activeElement).not.toBe(trigger)

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flush()
      expect(document.activeElement).toBe(trigger)
    },
  )
})
