// =============================================================================
// VELO Frontend -- UserInboxView: "Back" from an opened notification (FE-481)
// =============================================================================
//
// Real router over memory history, with the app's pop detection installed
// (router/viewTransition.ts), so the criterion is walked as a person walks it:
// pick a tab, open a notification, go back. What is under test:
//   1. Back -> the same tab, the rows at once, no new request while fresh.
//   2. A fresh visit (not a pop) -> «All» and a request.
//   3. A failed first load is never remembered as an empty answer.
//   4. The account boundary: after a reset nothing is remembered, neither by
//      the screen leaving nor by an answer still in flight -- a "Back" asks
//      the server again.
//   5. A mark-read that fails after leaving does not leave the row read in
//      the remembered answer.
// Everything is asserted through the screen and the router (requests made,
// rows shown), never through the store, so the file also loads on a base
// without the store (test:proof).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { accountScopePlugin, resetAccountScope } from '@/platform/session'
import { __resetViewTransitionsForTest, installViewTransitions } from '@/router/viewTransition'
import UserInboxView from '@/views/user/UserInboxView.vue'
import * as notificationsApi from '@/api/notifications'
import type { NotificationItem } from '@/api/notifications'

vi.mock('@/api/notifications')
vi.mock('@/api/schools')

const Stub = defineComponent({ render: () => h('div', { class: 'stub' }) })

function item(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'n1',
    type: 'booking.confirmed',
    title: 'Event',
    body: 'Body',
    action_data: { action: 'open_practice', params: { practice_id: 'pr_1' } },
    priority: 5,
    sent_at: '2026-08-14T10:00:00Z',
    read_at: null,
    created_at: '2026-08-14T10:00:00Z',
    ...overrides,
  }
}

/** Fresh rows per call: the screen mutates the rows it is given. */
const feed = () => ({
  items: [
    item({ id: 'm1', type: 'msg.new', title: 'Msg one', action_data: null }),
    item({ id: 'e1', title: 'Event one' }),
  ],
  next_cursor: null,
  unread: 2,
})

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await nextTick()
    await new Promise((r) => setTimeout(r, 0))
  }
}

async function boot(): Promise<void> {
  pinia = createPinia().use(accountScopePlugin)
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/user', name: 'user-dashboard', component: Stub },
      { path: '/user/notifications', name: 'user-inbox', component: UserInboxView },
      { path: '/user/practices/:id', name: 'practice-detail', component: Stub },
    ],
  })
  installViewTransitions(router)
  await router.push('/user')
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(RouterView) })
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
    .use(createTestI18n())
  app.mount(host)
  await router.push('/user/notifications')
  await settle()
}

function rows(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.notif-row') ?? [])
}

function tab(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

/** Open the first row of the current tab that has a screen, then go back. */
async function openAndGoBack(): Promise<void> {
  rows()
    .find((r) => r.textContent?.includes('Event one'))
    ?.click()
  await settle()
  expect(router.currentRoute.value.name).toBe('practice-detail')
  router.back()
  await settle()
}

beforeEach(() => {
  vi.mocked(notificationsApi.listNotifications)
    .mockReset()
    .mockImplementation(() => Promise.resolve(feed()))
  vi.mocked(notificationsApi.markNotificationRead).mockReset().mockResolvedValue({ unread: 1 })
})

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
  __resetViewTransitionsForTest()
})

describe('UserInboxView -- Back (FE-481)', () => {
  it('Back from an opened notification: same tab, rows at once, no new request', async () => {
    await boot()
    tab('Мероприятия')?.click()
    await settle()
    expect(rows()).toHaveLength(1)

    await openAndGoBack()

    expect(router.currentRoute.value.name).toBe('user-inbox')
    expect(tab('Мероприятия')?.getAttribute('aria-selected')).toBe('true')
    expect(rows()).toHaveLength(1)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
  })

  it('a fresh visit (not Back) starts on «All» and asks the server', async () => {
    await boot()
    tab('Мероприятия')?.click()
    await settle()

    await router.push('/user')
    await router.push('/user/notifications')
    await settle()

    expect(rows()).toHaveLength(2)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
  })

  it('a failed first load is not remembered: Back asks the server again', async () => {
    vi.mocked(notificationsApi.listNotifications).mockRejectedValueOnce(new Error('offline'))
    await boot()
    expect(rows()).toHaveLength(0)

    await router.push('/user')
    await settle()
    router.back()
    await settle()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    expect(rows()).toHaveLength(2)
  })
})

describe('UserInboxView -- account boundary (FE-481)', () => {
  it('a reset while the screen is open: leaving remembers nothing, Back asks again', async () => {
    await boot()

    resetAccountScope(pinia, 'auth')
    await router.push('/user')
    await settle()
    router.back()
    await settle()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    expect(rows()).toHaveLength(2)
  })

  it('an answer in flight after a reset is not remembered: Back asks again', async () => {
    let answer: (v: ReturnType<typeof feed>) => void = () => {}
    vi.mocked(notificationsApi.listNotifications).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    await boot()

    resetAccountScope(pinia, 'auth')
    answer(feed())
    await settle()
    await router.push('/user')
    await settle()
    router.back()
    await settle()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
  })
})

describe('UserInboxView -- mark-read after leaving (FE-481)', () => {
  it('a failed mark-read rolls back the remembered row: Back shows it unread', async () => {
    let fail: (e: Error) => void = () => {}
    vi.mocked(notificationsApi.markNotificationRead).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    await boot()
    rows()
      .find((r) => r.textContent?.includes('Event one'))
      ?.click()
    await settle()
    expect(router.currentRoute.value.name).toBe('practice-detail')

    fail(new Error('boom'))
    await settle()
    router.back()
    await settle()

    const back = rows().find((r) => r.textContent?.includes('Event one'))
    expect(back).toBeDefined()
    expect(back?.classList.contains('notif-row--read')).toBe(false)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
  })
})
