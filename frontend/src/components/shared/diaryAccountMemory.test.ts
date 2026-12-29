// =============================================================================
// VELO Frontend -- the diary's device memory belongs to one account (FE-473)
// =============================================================================
//
// The diary keeps two things on the device: the unsent draft (DiaryComposer)
// and the recent searches (DiarySearchBar). They are personal text, so the
// next account on the same device must never see them: not after a sign-out,
// not after an account switch without one, and not when they were written by
// an older build that did not record whose they were.
//
// The real auth store drives the account boundary (sign-in, logout, a 401);
// only the HTTP layer is mocked.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App, type Component } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import DiaryComposer from './DiaryComposer.vue'
import DiarySearchBar from './DiarySearchBar.vue'
import { useAuthStore } from '@/stores/auth'
import { api, ApiResponseError } from '@/api/client'
import * as diaryApi from '@/api/diary'
import * as usersApi from '@/api/users'
import type { AuthResponse, UserResponse } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), request: vi.fn() },
  }
})
vi.mock('@/api/diary')
vi.mock('@/api/users')

let pinia: Pinia
let app: App | null = null
let host: HTMLElement | null = null

function mount(component: Component, props: Record<string, unknown> = {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(component, props).use(createTestI18n()).use(pinia)
  app.mount(host)
  return host
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await nextTick()
}

function user(id: string): UserResponse {
  return {
    id,
    role: 'user',
    first_name: 'Test',
    last_name: null,
    onboarding_completed: true,
  } as UserResponse
}

/** Sign in through the store's own Telegram path, as `id`. */
async function signIn(id: string): Promise<void> {
  const response = { session_token: `token-${id}`, user: user(id) } as AuthResponse
  vi.mocked(api.post).mockResolvedValueOnce(response)
  expect(await useAuthStore().loginViaTelegram('init-data')).toBe('signed-in')
}

async function writeDraft(text: string): Promise<void> {
  mount(DiaryComposer)
  await flush()
  const field = host?.querySelector('textarea')
  if (!field) throw new Error('textarea did not render')
  field.value = text
  field.dispatchEvent(new Event('input'))
  await flush()
  unmount()
}

async function shownDraft(): Promise<string> {
  mount(DiaryComposer)
  await flush()
  const value = host?.querySelector('textarea')?.value ?? ''
  unmount()
  return value
}

async function search(query: string): Promise<void> {
  mount(DiarySearchBar)
  await flush()
  const field = host?.querySelector('input')
  if (!field) throw new Error('search input did not render')
  field.value = query
  field.dispatchEvent(new Event('input'))
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await flush()
  unmount()
}

async function shownRecents(): Promise<string[]> {
  mount(DiarySearchBar)
  await flush()
  const rows = Array.from(host?.querySelectorAll('.diary-search__recent-item') ?? [])
  unmount()
  return rows.map((row) => row.textContent?.trim() ?? '')
}

/** Every stored value on the device, to find text left behind under any key. */
function storedValues(): string {
  return Object.keys(localStorage)
    .map((key) => localStorage.getItem(key) ?? '')
    .join('\n')
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(api.post).mockReset()
  vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue({ items: [], next_cursor: null })
})

afterEach(async () => {
  unmount()
  // The diary's owner is module state: end this test's session through the
  // store, so the next test starts like a fresh page, with nobody signed in.
  await useAuthStore().discardSession()
})

describe('diary device memory -- one account only (FE-473)', () => {
  it('after A signs out, B sees neither A’s draft nor A’s searches, and nothing of A stays', async () => {
    await signIn('user_a')
    await writeDraft('draft of A')
    await search('query of A')
    vi.mocked(api.post).mockResolvedValueOnce(undefined)
    await useAuthStore().logout()

    expect(storedValues()).not.toContain('draft of A')
    expect(storedValues()).not.toContain('query of A')

    await signIn('user_b')
    expect(await shownDraft()).toBe('')
    expect(await shownRecents()).toEqual([])
  })

  // FE-552: the tabs share localStorage. This tab still holds A, while B has
  // signed in in another one -- which closes A's session on the server, so A's
  // sign-out may be answered 401 and end the session before it ends itself.
  it.each([
    ['the server closes the session', 204],
    ['the session is closed already (401)', 401],
  ])('a sign-out of A keeps what B wrote in another tab: %s', async (_name, status) => {
    await signIn('user_a')
    await writeDraft('draft of A')
    await search('query of A')
    // Written by other tabs: B, and an account whose id only begins like A's.
    localStorage.setItem('velo:diary:user_b:draft:note', 'draft of B')
    localStorage.setItem('velo:diary:user_b:recent-searches', JSON.stringify(['query of B']))
    localStorage.setItem('velo:diary:user_a2:draft:note', 'draft of A2')
    // A tab of an older build writes owner-less keys again after the sign-in.
    localStorage.setItem('velo:diary:draft:note', 'old draft')

    const actual = await vi.importActual<typeof import('@/api/client')>('@/api/client')
    vi.mocked(api.post).mockImplementationOnce(actual.api.post)
    const answer = vi.fn(async () => new Response(null, { status }))
    vi.stubGlobal('fetch', answer)
    await useAuthStore().logout()
    vi.unstubAllGlobals()

    expect(answer).toHaveBeenCalledTimes(1)
    const kept = Object.keys(localStorage).filter((key) => key.startsWith('velo:diary:'))
    expect(kept.sort()).toEqual([
      'velo:diary:user_a2:draft:note',
      'velo:diary:user_b:draft:note',
      'velo:diary:user_b:recent-searches',
    ])
  })

  it('an account switch without a sign-out keeps each account’s draft and searches to itself', async () => {
    await signIn('user_a')
    await writeDraft('draft of A')
    await search('query of A')

    await signIn('user_b')
    expect(await shownDraft()).toBe('')
    expect(await shownRecents()).toEqual([])

    await signIn('user_a')
    expect(await shownDraft()).toBe('draft of A')
    expect(await shownRecents()).toEqual(['query of A'])
  })

  it('a mounted composer and search bar follow an account switch', async () => {
    await signIn('user_a')
    await writeDraft('draft of A')
    await search('query of A')

    mount(DiaryComposer)
    await flush()
    const field = host?.querySelector('textarea')
    expect(field?.value).toBe('draft of A')
    await signIn('user_b')
    await flush()
    expect(field?.value).toBe('')
    unmount()

    await signIn('user_a')
    mount(DiarySearchBar)
    await flush()
    expect(host?.querySelectorAll('.diary-search__recent-item')).toHaveLength(1)
    await signIn('user_b')
    await flush()
    expect(host?.querySelectorAll('.diary-search__recent-item')).toHaveLength(0)

    // Back to A, then A's session drops (401): the open bar keeps nothing.
    await signIn('user_a')
    await flush()
    expect(host?.querySelectorAll('.diary-search__recent-item')).toHaveLength(1)
    vi.mocked(usersApi.getMe).mockRejectedValueOnce(new ApiResponseError(401, 'unauthorized'))
    await useAuthStore().fetchMe()
    await flush()
    expect(host?.querySelectorAll('.diary-search__recent-item')).toHaveLength(0)
  })

  it('while nobody is signed in, the diary stores nothing on the device', async () => {
    await writeDraft('draft of nobody')
    await search('query of nobody')
    expect(localStorage.length).toBe(0)
  })

  it('a dropped session (401) keeps the draft for the same person signing in again', async () => {
    await signIn('user_a')
    await writeDraft('draft of A')
    vi.mocked(usersApi.getMe).mockRejectedValueOnce(new ApiResponseError(401, 'unauthorized'))
    await useAuthStore().fetchMe()
    expect(useAuthStore().isAuthenticated).toBe(false)

    await signIn('user_a')
    expect(await shownDraft()).toBe('draft of A')
  })

  it('values an older build stored without an owner are shown to nobody and removed', async () => {
    localStorage.setItem('velo:diary:draft:note', 'old draft')
    localStorage.setItem('velo:diary:draft:dream', 'old dream')
    localStorage.setItem('velo:diary:recent-searches', JSON.stringify(['old query']))

    await signIn('user_b')
    expect(await shownDraft()).toBe('')
    expect(await shownRecents()).toEqual([])
    expect(storedValues()).not.toMatch(/old (draft|dream|query)/)
  })
})
