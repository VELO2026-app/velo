// The controls of a meet call: what each button says under itself and to a
// screen reader (FE-548). The words live in the brand packages, so the
// scenarios hold on to key paths; where the captions are on screen is CSS.

import { createApp, h, nextTick, ref, type App } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import type { MeetMedia } from '@/composables/useMeetMedia'
import { createTestI18n } from '@/locales/testing'
import MeetBar from '@/calls/meet/MeetBar.vue'

const WORDS = 'user.screens.meetCall'
const device = (on: boolean) => ({ on: ref(on), problem: ref(null), busy: ref(false) })

let app: App | null = null
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

function mount(mic: ReturnType<typeof device>, camera: ReturnType<typeof device>): void {
  const media = { mic, camera } as unknown as MeetMedia
  app = createApp({
    render: () =>
      h(MeetBar, { media, view: 'grid', canArrange: true, canSettle: true, canLeave: true }),
  }).use(createTestI18n())
  app.mount(document.body.appendChild(document.createElement('div')))
}

const button = (id: string) => document.querySelector<HTMLElement>(`[data-testid="meet-${id}"]`)
/** What a screen reader says after the button's name. */
const description = (id: string) => {
  const ref = button(id)?.getAttribute('aria-describedby')
  return ref ? document.getElementById(ref)?.textContent?.trim() : undefined
}

describe('MeetBar', () => {
  it('the microphone and the camera say whether they are on, each their own', async () => {
    const mic = device(true)
    const camera = device(false)
    mount(mic, camera)
    expect(description('mic')).toBe(`${WORDS}.deviceOn`)
    expect(description('camera')).toBe(`${WORDS}.deviceOff`)
    // The name stays what a press does.
    expect(button('mic')?.getAttribute('aria-label')).toBe(`${WORDS}.turnMicOff`)

    mic.on.value = false
    camera.on.value = true
    await nextTick()
    expect(description('mic')).toBe(`${WORDS}.deviceOff`)
    expect(description('camera')).toBe(`${WORDS}.deviceOn`)
  })

  it('what is not a device has a name and no state', () => {
    mount(device(true), device(true))
    for (const id of ['view', 'devices', 'leave']) {
      expect(button(id)?.textContent?.trim()).not.toBe('')
      expect(button(id)?.hasAttribute('aria-describedby')).toBe(false)
    }
  })
})
