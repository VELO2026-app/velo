// The role changes on the server before the screen is left, so a screen with
// unsaved edits is asked first (FE-535). Where a switch lands is held by
// components/shared/RoleSwitchSection.test.ts.
import { createTestI18n } from '@/locales/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useLeaveGate } from '@/composables/useLeaveGate'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { useAuthStore } from '@/stores/auth'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

let app: App | null = null

afterEach(() => {
  app?.unmount()
  app = null
})

describe('useRoleSwitch behind a screen’s leave gate', () => {
  it('changes no role until the screen lets go', async () => {
    setActivePinia(createPinia())
    const switchRole = vi.spyOn(useAuthStore(), 'switchRole').mockResolvedValue(undefined as never)
    let held = true
    let proceed: () => void = () => {}
    let switchTo: (target: 'admin') => Promise<void> = async () => {}
    app = createApp(
      defineComponent({
        setup() {
          useLeaveGate((again) => {
            proceed = again
            return held
          })
          switchTo = useRoleSwitch().switchTo
          return () => h('div')
        },
      }),
    ).use(createTestI18n())
    app.mount(document.createElement('div'))

    await switchTo('admin')
    expect(switchRole).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()

    held = false
    proceed()
    await nextTick()

    expect(switchRole).toHaveBeenCalledWith('admin')
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith({ name: 'console-dashboard' }))
  })
})
