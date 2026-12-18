// FE-479: the submit hand-over on a REAL router (memory history): after the
// send, "back" from the support chat lands on Messages, not on the form.
import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, defineComponent, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import SupportView from '@/views/user/SupportView.vue'

vi.mock('@/composables/useKeyboardFieldScroll', () => ({
  useKeyboardFieldScroll: () => ({ onFieldFocus: vi.fn() }),
}))
vi.mock('@/api/support', () => ({
  createTicket: () => Promise.resolve({}),
}))
vi.mock('@/api/chats', () => ({
  listChats: () => Promise.resolve({ threads: [{ id: 's1', channel: 'support' }] }),
  newIdempotencyKey: () => 'key',
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

const Stub = defineComponent({ template: '<div />' })

let app: App | null = null
let host: HTMLElement | null = null
afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

async function settle(): Promise<void> {
  for (let i = 0; i < 200; i++) await nextTick()
}

describe('support form hand-over, real router', () => {
  it('send -> chat; back -> Messages; back again -> the screen before the form', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/profile', name: 'user-profile', component: Stub },
        { path: '/support', name: 'user-support', component: SupportView },
        { path: '/messages', name: 'user-messages', component: Stub },
        { path: '/chat/:id', name: 'user-chat', component: Stub },
      ],
    })
    await router.push({ name: 'user-profile' })
    await router.push({ name: 'user-support' })

    host = document.createElement('div')
    document.body.appendChild(host)
    const view = createApp(SupportView).use(router).use(createTestI18n())
    view.mount(host)
    app = view

    const field = host.querySelector<HTMLTextAreaElement>('.v-textarea__field')
    if (!field) throw new Error('no message field')
    field.value = 'Вопрос'
    field.dispatchEvent(new Event('input'))
    await settle()
    host.querySelector<HTMLButtonElement>('.support__submit')?.click()
    await settle()

    expect(router.currentRoute.value.name).toBe('user-chat')
    router.back()
    await settle()
    expect(router.currentRoute.value.name).toBe('user-messages')
    router.back()
    await settle()
    expect(router.currentRoute.value.name).toBe('user-profile')
  })
})
