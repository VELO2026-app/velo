// =============================================================================
// VELO Frontend -- OpenLinkView, the screen of /open/<value> (FE-287)
// =============================================================================
//
// openLinkGuard (router/openLink.test.ts) sends a signed-in person on before
// this screen is made. The screen itself covers what the guard cannot:
//   - a value that is no link: the "no such link" text, in every language;
//   - the person who signed in WITHOUT a page reload (no new navigation to
//     the same address, so the guard did not run again): the screen resolves.
// =============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import OpenLinkView from '@/views/OpenLinkView.vue'
import { useAuthStore } from '@/stores/auth'
import type { UserResponse } from '@/api/types'
import ruAuth from '@/locales/ru/auth.json'
import ukAuth from '@/locales/uk/auth.json'
import enAuth from '@/locales/en/auth.json'

const Screen = defineComponent({ render: () => h('div') })

function signIn(role: 'user' | 'master' | 'admin'): void {
  const store = useAuthStore()
  store.token = 'tok'
  store.user = {
    id: 'user_1',
    role,
    first_name: 'Test',
    last_name: null,
    onboarding_completed: true,
  } as UserResponse
}

/** The route of the screen, and the screens a link can lead to (stubs). */
function openRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'root', component: Screen },
      { path: '/open/:value', name: 'open-link', component: OpenLinkView },
      { path: '/user/support', name: 'user-support', component: Screen },
      { path: '/master/support', name: 'master-support', component: Screen },
    ],
  })
}

/** Open the screen at an address, with the router the screen reads. */
async function openAt(address: string) {
  const router = openRouter()
  await router.push(address)
  const wrapper = mount(OpenLinkView, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('OpenLinkView', () => {
  it('a value that is no link says so, and the button goes home', async () => {
    signIn('user')
    const { router, wrapper } = await openAt('/open/no_such_link')

    expect(wrapper.find('[data-testid="open-link-missing"]').exists()).toBe(true)
    expect(wrapper.find('h1').text()).toBe('Такой ссылки нет')
    expect(router.currentRoute.value.name).toBe('open-link')

    await wrapper.find('button').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('a link, once signed in, goes to its screen and shows no "no such link" on the way', async () => {
    signIn('user')
    const { router, wrapper } = await openAt('/open/open_support')

    expect(router.currentRoute.value.name).toBe('user-support')
    expect(wrapper.find('[data-testid="open-link-missing"]').exists()).toBe(false)
  })

  it('the role picks the zone, as in the Mini App', async () => {
    signIn('master')
    const { router } = await openAt('/open/open_support')

    expect(router.currentRoute.value.name).toBe('master-support')
  })

  it('a known verb with no screen of its own opens the app as usual', async () => {
    signIn('user')
    const { router } = await openAt('/open/open_notifications')

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('a sign-in without a page reload: the screen waiting under the sign-in resolves the link', async () => {
    // Not signed in: the router stays on the link under the sign-in screen
    // (openLinkGuard), and the view is not on screen yet. Signed in, the
    // gate shows the route -- the view is made then, and the guard does not
    // run again for the address the router is already on.
    const router = openRouter()
    await router.push('/open/open_support')
    expect(router.currentRoute.value.name).toBe('open-link')

    signIn('user')
    mount(OpenLinkView, { global: { plugins: [router] } })
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('user-support')
  })
})

describe('the "no such link" text, in every language of the interface', () => {
  const catalogs = { ru: ruAuth, uk: ukAuth, en: enAuth }

  it.each(Object.entries(catalogs))('%s has a title and a text', (_lang, catalog) => {
    const { title, text } = catalog.auth.openLinkMissing
    expect(title.length).toBeGreaterThan(3)
    expect(text.length).toBeGreaterThan(10)
  })

  it('the three languages say it differently', () => {
    const titles = Object.values(catalogs).map((c) => c.auth.openLinkMissing.title)
    expect(new Set(titles).size).toBe(3)
  })
})
