// The gate belongs to the screen that registered it, and dies with it.
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { heldByLeaveGate, useLeaveGate } from '@/composables/useLeaveGate'

const apps: App[] = []

function screen(held: boolean): App {
  const app = createApp(
    defineComponent({
      setup() {
        useLeaveGate(() => held)
        return () => h('div')
      },
    }),
  )
  app.mount(document.createElement('div'))
  apps.push(app)
  return app
}

afterEach(() => {
  apps.splice(0).forEach((app) => app.unmount())
})

describe('useLeaveGate', () => {
  it('holds nothing once its screen is gone', () => {
    const only = screen(true)
    expect(heldByLeaveGate(() => {})).toBe(true)

    only.unmount()
    apps.length = 0

    expect(heldByLeaveGate(() => {})).toBe(false)
  })

  it('a screen leaving late does not take the next one’s gate with it', () => {
    const old = screen(false)
    screen(true)

    old.unmount()
    apps.shift()

    expect(heldByLeaveGate(() => {})).toBe(true)
  })
})
