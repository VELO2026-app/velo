// =============================================================================
// VELO Frontend -- MasterGroupDetailView Screen Tests
// (Master GROUPS P2 PROMPT №591, unblock added P3 PROMPT №592, invite CTA P4
// PROMPT №593)
// =============================================================================
//
// One component parametrised by :id (a custom group's UUID, or the system
// slugs "students" / "deleted") -- `kind` is derived from the id string
// itself, so these three cases are exercised by mutating routeParams.id,
// same idiom as MasterPublicView.test.ts's route-param mutation tests.
//
// P4: navigator.clipboard does not exist in happy-dom -- defined per test
// (same pattern as MasterGroupsView.test.ts's writeText mock).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { keys } from '@/composables/queries/keys'
import { coladaOptions } from '@/composables/queries/setup'
import { setLocale } from '@/locales'
import MasterGroupDetailView from '@/views/master/MasterGroupDetailView.vue'
import * as groupsApi from '@/api/groups'
import { ApiResponseError } from '@/api/client'
import type { GroupMemberItem, GroupListItem } from '@/api/groups'

vi.mock('@/api/groups')
// The students group mounts the invite (FE-443), which reads its link.
vi.mock('@/api/masters')

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
const routeParams: { id: string } = { id: 'g1' }
const routeQuery: { name: string; description?: string } = { name: 'VIP' }
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace }),
  useRoute: () => ({ params: routeParams, query: routeQuery }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

/** Type a value into a field the test must find on screen. */
function typeInto(
  el: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
): void {
  if (!el) throw new Error('the field is not on screen')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

function member(id: string, overrides: Partial<GroupMemberItem> = {}): GroupMemberItem {
  return {
    id,
    name: `Ученик ${id}`,
    avatar_url: null,
    tag: null,
    ...overrides,
  }
}

function page(items: GroupMemberItem[]) {
  return { items, total: items.length, limit: 20, offset: 0 }
}

function customGroups(items: GroupListItem[] = []) {
  return { items }
}

let writeText: ReturnType<typeof vi.fn>
// One Pinia per test (beforeEach): two mounts in one test share the cache,
// as two visits in one session do.
let pinia: Pinia
let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterGroupDetailView).use(createTestI18n()).use(pinia)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  // Owner Q12 (PROMPT №611): the screen's own load chain is SEQUENTIAL
  // (the group list -- name/description + existence -- answers BEFORE the
  // members request leaves), and both go through the Colada cache (FE-166
  // step 6), so it needs more ticks than a single round trip.
  for (let i = 0; i < 12; i += 1) {
    await nextTick()
  }
}

function text(): string {
  return host?.textContent ?? ''
}

function rows(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.group-detail__row-wrap') ?? [])
}

function sheetOverlay(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-sheet__overlay')
}
function modalOverlay(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay')
}

beforeEach(() => {
  pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  routeParams.id = 'g1'
  routeQuery.name = 'VIP'
  delete routeQuery.description
  vi.mocked(groupsApi.getGroupMembers).mockReset().mockResolvedValue(page([]))
  // Owner Q12 (PROMPT №611): the screen now resolves its own name/description
  // by matching THIS group's id in getGroups()' response -- the default
  // mock must include an entry for every id the suite defaults to ('g1',
  // 'students'), or the new "not found" path fires and blocks the members
  // fetch. 'deleted' is exempt (list_master_groups omits it when empty,
  // which is a normal state, not not-found) -- no entry needed for it.
  vi.mocked(groupsApi.getGroups)
    .mockReset()
    .mockResolvedValue(
      customGroups([
        { id: 'students', kind: 'students', name: 'Ученики', members_count: 0, description: null },
        { id: 'g1', kind: 'custom', name: 'VIP', members_count: 0, description: null },
      ]),
    )
  vi.mocked(groupsApi.setStudentTag).mockReset()
  vi.mocked(groupsApi.addGroupMember).mockReset()
  vi.mocked(groupsApi.removeGroupMember).mockReset()
  vi.mocked(groupsApi.unblockStudent).mockReset()
  vi.mocked(groupsApi.getStudentGroups).mockReset().mockResolvedValue({ groups: [] })
  vi.mocked(groupsApi.createGroupInvite).mockReset()
  vi.mocked(groupsApi.renameGroup).mockReset()
  vi.mocked(groupsApi.deleteGroup).mockReset()
  push.mockReset()
  back.mockReset()
  replace.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()

  writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText },
  })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('MasterGroupDetailView', () => {
  describe('owner Q12 (PROMPT №611): API-driven name/description, not the URL', () => {
    it('shows the route.query hint on first paint, before getGroups() resolves', async () => {
      routeQuery.name = 'Из query'
      vi.mocked(groupsApi.getGroups).mockReturnValue(new Promise(() => {}))
      mount()
      await nextTick()

      expect(text()).toContain('Группа "Из query"')
    })

    it('the API answer OVERWRITES the query hint once it resolves, even to a different value', async () => {
      routeQuery.name = 'Устаревшее'
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Актуальное', members_count: 0, description: null },
        ]),
      )
      mount()
      await flush()

      expect(text()).toContain('Группа "Актуальное"')
      expect(text()).not.toContain('Устаревшее')
    })

    it('a cold reload with NO query at all still resolves the correct name from the API (the bug this fixes)', async () => {
      routeQuery.name = ''
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Из API', members_count: 0, description: null },
        ]),
      )
      mount()
      await flush()

      expect(text()).toContain('Группа "Из API"')
    })

    it('description follows the same rule -- API value wins, including clearing a stale query hint to empty', async () => {
      routeQuery.name = 'VIP'
      routeQuery.description = 'Старое описание'
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'VIP', description: null, members_count: 0 },
        ]),
      )
      mount()
      await flush()

      expect(host?.querySelector('.group-detail__description')).toBeNull()
    })

    it('id not present in getGroups() (deleted/wrong id) shows the existing error state, not a blank header', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
      mount()
      await flush()

      expect(host?.querySelector('.group-detail__state')).toBeNull() // not stuck loading
      expect(text()).toContain('Группа не найдена')
      expect(groupsApi.getGroupMembers).not.toHaveBeenCalled()
    })

    it('a cached list that predates a NEW group never reads as "not found" while it revalidates', async () => {
      // The groups screen creates a group without writing this cache: the
      // copy held from an earlier visit does not know it yet.
      routeParams.id = 'g_other'
      vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
      mount()
      await flush()
      app?.unmount()
      host?.remove()

      routeParams.id = 'g1'
      let answer: (v: ReturnType<typeof customGroups>) => void = () => {}
      vi.mocked(groupsApi.getGroups).mockReturnValueOnce(new Promise((r) => (answer = r)))
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      mount()
      await flush()
      expect(text()).not.toContain('Группа не найдена')

      answer(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Новая', members_count: 1, description: null },
        ]),
      )
      await flush()
      expect(text()).not.toContain('Группа не найдена')
      expect(text()).toContain('Анна')
    })

    it('a FAILED list refetch over a cached list without the group decides nothing: the members load', async () => {
      routeParams.id = 'g_other'
      vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
      mount()
      await flush()
      app?.unmount()
      host?.remove()

      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroups).mockRejectedValue(new Error('network'))
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      mount()
      await flush()

      expect(text()).not.toContain('Группа не найдена')
      expect(groupsApi.getGroupMembers).toHaveBeenCalledWith('g1', '')
      expect(text()).toContain('Анна')
    })

    it('«Повторить» on "not found" asks the list again but not the members of a missing group', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
      mount()
      await flush()
      expect(text()).toContain('Группа не найдена')

      Array.from(host?.querySelectorAll('button') ?? [])
        .find((b) => b.textContent?.includes('Повторить'))
        ?.click()
      await flush()

      expect(groupsApi.getGroups).toHaveBeenCalledTimes(2)
      expect(groupsApi.getGroupMembers).not.toHaveBeenCalled()
    })

    it('cached members of a group the list no longer confirms wait for the list (no stale roster)', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      mount()
      await flush()
      expect(text()).toContain('Анна')
      app?.unmount()
      host?.remove()

      // The group was deleted meanwhile (the list the cache holds no longer
      // has it), and the list's refetch is on its way.
      setActivePinia(pinia)
      useQueryCache().setQueryData(keys.groups.list(), [])
      vi.mocked(groupsApi.getGroups).mockReturnValueOnce(new Promise(() => {}))
      mount()
      await flush()

      expect(text()).not.toContain('Анна')
      expect(host?.querySelector('.v-loader')).not.toBeNull()
    })

    it('an EMPTY «Удалённые» (absent from getGroups() because its count is 0) is NOT treated as not-found', async () => {
      routeParams.id = 'deleted'
      vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(text()).not.toContain('Группа не найдена')
      expect(groupsApi.getGroupMembers).toHaveBeenCalledWith('deleted', '')
    })
  })

  // FE-330: the backend names its two system groups in Russian whatever the interface language
  // is. The header names them from the catalog by the group's kind (taken from the id), so it is
  // right in every language and never blank for a system group.
  describe('FE-330: the header of a system group', () => {
    const SYSTEM = {
      ru: { students: 'Ученики', deleted: 'Удалённые', title: (n: string) => `Группа "${n}"` },
      uk: { students: 'Учні', deleted: 'Видалені', title: (n: string) => `Група "${n}"` },
      en: { students: 'Students', deleted: 'Removed', title: (n: string) => `Group "${n}"` },
    } as const
    const LANGS = ['ru', 'uk', 'en'] as const
    const KINDS = ['students', 'deleted'] as const

    /** What the backend lists for a system group: the slug as id, a Russian name. */
    function systemRow(kind: (typeof KINDS)[number]): GroupListItem {
      return {
        id: kind,
        kind,
        name: kind === 'students' ? 'Ученики' : 'Удалённые',
        members_count: 1,
        description: null,
      }
    }

    function headerTitle(): string {
      return host?.querySelector('.v-header__title')?.textContent?.trim() ?? ''
    }

    afterEach(async () => {
      await setLocale('ru')
    })

    describe.each(LANGS)('%s', (lang) => {
      it.each(KINDS)(
        '%s: the list has the group -- the catalog name, not the backend’s',
        async (kind) => {
          await setLocale(lang)
          routeParams.id = kind
          routeQuery.name = systemRow(kind).name
          vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([systemRow(kind)]))
          mount()
          await flush()

          expect(headerTitle()).toBe(SYSTEM[lang].title(SYSTEM[lang][kind]))
        },
      )

      it.each(KINDS)(
        '%s: a reload with no route hint -- the name is there from the first paint',
        async (kind) => {
          await setLocale(lang)
          routeParams.id = kind
          routeQuery.name = ''
          vi.mocked(groupsApi.getGroups).mockReturnValue(new Promise(() => {}))
          mount()
          await nextTick()

          expect(headerTitle()).toBe(SYSTEM[lang].title(SYSTEM[lang][kind]))
        },
      )

      it(`deleted: the list omits the empty group (reload on it) -- the header is not blank`, async () => {
        await setLocale(lang)
        routeParams.id = 'deleted'
        routeQuery.name = ''
        vi.mocked(groupsApi.getGroups).mockResolvedValue(customGroups([]))
        mount()
        await flush()

        expect(headerTitle()).toBe(SYSTEM[lang].title(SYSTEM[lang].deleted))
      })

      it('a failed list: the system group keeps its name', async () => {
        await setLocale(lang)
        routeParams.id = 'students'
        routeQuery.name = ''
        vi.mocked(groupsApi.getGroups).mockRejectedValue(new Error('boom'))
        mount()
        await flush()

        expect(headerTitle()).toBe(SYSTEM[lang].title(SYSTEM[lang].students))
      })

      it('a custom group keeps the name the master gave it', async () => {
        await setLocale(lang)
        routeParams.id = 'g1'
        vi.mocked(groupsApi.getGroups).mockResolvedValue(
          customGroups([
            { id: 'g1', kind: 'custom', name: 'Ученики', members_count: 0, description: null },
          ]),
        )
        mount()
        await flush()

        expect(headerTitle()).toBe(SYSTEM[lang].title('Ученики'))
      })
    })

    it('a custom group with neither the list nor a route hint has no name yet (nothing invented)', async () => {
      await setLocale('en')
      routeParams.id = 'g1'
      routeQuery.name = ''
      vi.mocked(groupsApi.getGroups).mockReturnValue(new Promise(() => {}))
      mount()
      await nextTick()

      expect(headerTitle()).toBe('Group ""')
    })
  })

  describe('state ladder', () => {
    it('shows the loader while the fetch is in flight', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.group-detail__state')).not.toBeNull()
    })

    it('on failure: shows the error state and retry recovers', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockRejectedValueOnce(new Error('boom'))
      mount()
      await flush()
      expect(text()).toContain('Не удалось загрузить участников')

      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Повторить'),
      )
      retry?.click()
      await flush()

      expect(text()).toContain('Анна')
    })

    it('a retry in flight shows the loader, not the frozen error', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockRejectedValueOnce(new Error('boom'))
      mount()
      await flush()

      vi.mocked(groupsApi.getGroupMembers).mockReturnValue(new Promise(() => {}))
      Array.from(host?.querySelectorAll('button') ?? [])
        .find((b) => b.textContent?.includes('Повторить'))
        ?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить участников')
      expect(host?.querySelector('.v-loader')).not.toBeNull()
    })

    it('empty (not deleted): "Участников пока нет"', async () => {
      mount()
      await flush()

      expect(text()).toContain('Участников пока нет')
    })

    it('empty (deleted group): "Никого не заблокировали"', async () => {
      routeParams.id = 'deleted'
      routeQuery.name = 'Удалённые'
      mount()
      await flush()

      expect(text()).toContain('Никого не заблокировали')
    })
  })

  describe('content', () => {
    it('renders each member with name and, when present, their tag', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(
        page([
          member('s1', { name: 'Анна', tag: 'VIP-клиент' }),
          member('s2', { name: 'Борис', tag: null }),
        ]),
      )
      mount()
      await flush()

      expect(rows()).toHaveLength(2)
      expect(text()).toContain('Анна')
      expect(text()).toContain('VIP-клиент')
      expect(text()).toContain('Борис')
    })
  })

  describe('search (server-side, debounced)', () => {
    it('calls getGroupMembers with ?search= after the debounce window, not on every keystroke', async () => {
      vi.useFakeTimers()
      mount()
      await flush()
      expect(groupsApi.getGroupMembers).toHaveBeenCalledTimes(1)
      expect(groupsApi.getGroupMembers).toHaveBeenLastCalledWith('g1', '')

      const input = host?.querySelector<HTMLInputElement>('input')
      typeInto(input, 'ан')
      await nextTick()
      expect(groupsApi.getGroupMembers).toHaveBeenCalledTimes(1) // not yet

      vi.advanceTimersByTime(300)
      await nextTick()

      expect(groupsApi.getGroupMembers).toHaveBeenCalledTimes(2)
      expect(groupsApi.getGroupMembers).toHaveBeenLastCalledWith('g1', 'ан')
    })

    it('FE-157: a slow answer for an older query never overwrites the newer one', async () => {
      vi.useFakeTimers()
      mount()
      await flush()

      let resolveOld: (v: ReturnType<typeof page>) => void = () => {}
      vi.mocked(groupsApi.getGroupMembers).mockReturnValueOnce(
        new Promise((r) => {
          resolveOld = r
        }),
      )
      const input = host?.querySelector<HTMLInputElement>('input')
      typeInto(input, 'ан')
      await nextTick()
      vi.advanceTimersByTime(300)

      vi.mocked(groupsApi.getGroupMembers).mockResolvedValueOnce(
        page([member('s2', { name: 'Новый' })]),
      )
      typeInto(input, 'анн')
      await nextTick()
      vi.advanceTimersByTime(300)
      await flush()

      resolveOld(page([member('s1', { name: 'Старый' })]))
      await flush()

      expect(text()).toContain('Новый')
      expect(text()).not.toContain('Старый')
    })

    it('FE-157: unmounting with a pending debounce timer never fires the request', async () => {
      vi.useFakeTimers()
      mount()
      await flush()
      const input = host?.querySelector<HTMLInputElement>('input')
      typeInto(input, 'ан')
      await nextTick()

      app?.unmount()
      app = null
      vi.advanceTimersByTime(1000)

      expect(groupsApi.getGroupMembers).toHaveBeenCalledTimes(1)
    })
  })

  describe('navigation', () => {
    it('the row is opened by a button of its own, named after the member (FE-521)', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      mount()
      await flush()

      // A real <button>, so Enter and Space work; the tag's button is its sibling.
      const open = rows()[0]?.querySelector<HTMLButtonElement>('button.group-detail__row-open')
      expect(open?.getAttribute('aria-label')).toBe('Анна')
      open?.click()
      await flush()

      expect(push).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledWith(expect.objectContaining({ params: { id: 's1' } }))
    })

    it('tapping a member row opens the student profile, carrying the name forward', async () => {
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1', { name: 'Анна' })]))
      mount()
      await flush()

      rows()[0]?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-student-profile',
        params: { id: 's1' },
        query: { name: 'Анна' },
      })
    })
  })

  describe('invite via header menu on an EMPTY group (owner Q8, PROMPT №610 -- the old empty-state CTA button was removed as a duplicate; this is now the only path)', () => {
    function headerMenuTrigger(): HTMLElement | null {
      return host?.querySelector<HTMLElement>('.v-header__right .v-menu__trigger') ?? null
    }

    it('an empty CUSTOM group: header menu invite creates + copies + toasts', async () => {
      routeParams.id = 'g1' // custom
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.createGroupInvite).mockResolvedValue({
        invite_url: 'https://t.me/velo_bot?startapp=group_invite__xyz',
      })
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const inviteItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[0]
      inviteItem?.click()
      await flush()

      expect(groupsApi.createGroupInvite).toHaveBeenCalledWith('g1')
      expect(writeText).toHaveBeenCalledWith('https://t.me/velo_bot?startapp=group_invite__xyz')
      expect(toastSuccess).toHaveBeenCalledWith('Ссылка скопирована')
    })

    it('a failed invite create surfaces an error toast', async () => {
      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.createGroupInvite).mockRejectedValue(new Error('boom'))
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const inviteItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[0]
      inviteItem?.click()
      await flush()

      expect(writeText).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledWith('Не удалось создать ссылку')
    })
  })

  describe('FE-443: the invite into the students, on the system students group only', () => {
    it.each([
      { id: 'students', invite: true, empty: 'перешёл по вашей ссылке' },
      { id: 'g1', invite: false, empty: 'Добавьте первого ученика' },
      { id: 'deleted', invite: false, empty: 'Никого не заблокировали' },
    ])('$id: invite = $invite', async ({ id, invite, empty }) => {
      routeParams.id = id
      mount()
      await flush()

      expect(text().includes('Пригласить по ссылке')).toBe(invite)
      expect(text()).toContain(empty)
    })
  })

  describe('header menu -- invite/rename/delete (G2, PROMPT №609)', () => {
    /** The header's OWN menu trigger, scoped to `.v-header__right` so it
     *  is never confused with a per-member row's own «⋯» trigger (the
     *  opposite scoping fix from the member-row tests above, same root
     *  cause: this screen now has two DIFFERENT `.v-menu__trigger`s). */
    function headerMenuTrigger(): HTMLElement | null {
      return host?.querySelector<HTMLElement>('.v-header__right .v-menu__trigger') ?? null
    }

    it('renders for a custom group, not for the virtual groups', async () => {
      routeParams.id = 'g1' // custom
      mount()
      await flush()
      expect(headerMenuTrigger()).not.toBeNull()
      app?.unmount()
      host?.remove()

      for (const id of ['students', 'deleted']) {
        routeParams.id = id
        mount()
        await flush()
        expect(headerMenuTrigger()).toBeNull()
        app?.unmount()
        host?.remove()
      }
    })

    it('«Пригласить в группу» from the header menu works for a NON-empty group too', async () => {
      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1')]))
      vi.mocked(groupsApi.createGroupInvite).mockResolvedValue({
        invite_url: 'https://t.me/velo_bot?startapp=group_invite__hdr',
      })
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const inviteItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[0]
      inviteItem?.click()
      await flush()

      expect(groupsApi.createGroupInvite).toHaveBeenCalledWith('g1')
      expect(writeText).toHaveBeenCalledWith('https://t.me/velo_bot?startapp=group_invite__hdr')
      expect(toastSuccess).toHaveBeenCalledWith('Ссылка скопирована')
    })

    it('«Изменить» opens the sheet pre-filled with the CURRENT name + description and saves via renameGroup', async () => {
      routeParams.id = 'g1'
      routeQuery.name = 'Старое'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      // Owner Q12 (PROMPT №611): the screen now resolves name/description
      // from getGroups(), not route.query -- the mock must carry the
      // CURRENT values the dialog should prefill, and the query hint
      // above is a red herring the API overwrites (proves that ordering).
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Старое', description: 'Было', members_count: 0 },
        ]),
      )
      vi.mocked(groupsApi.renameGroup).mockResolvedValue({
        id: 'g1',
        name: 'Новое',
        members_count: 0,
        description: 'Стало',
      })
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const renameItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[1]
      renameItem?.click()
      await flush()

      const input = sheetOverlay()?.querySelector<HTMLInputElement>('input')
      expect(input?.value).toBe('Старое')
      const descField = sheetOverlay()?.querySelector<HTMLTextAreaElement>('textarea')
      expect(descField?.value).toBe('Было')

      typeInto(input, 'Новое')
      typeInto(descField, 'Стало')
      // Re-read (section 2, owner Q12): the NEXT getGroups() call is what
      // the screen re-derives its header/description from after saving.
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Новое', description: 'Стало', members_count: 0 },
        ]),
      )
      sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
      await flush()

      expect(groupsApi.renameGroup).toHaveBeenCalledWith('g1', 'Новое', 'Стало')
      // Owner Q12/Q10: re-reads from the API instead of rewriting the URL.
      expect(replace).not.toHaveBeenCalled()
      expect(groupsApi.getGroups).toHaveBeenCalledTimes(2)
      expect(text()).toContain('Группа "Новое"')
    })

    it('renaming ALONE (description field untouched) resends the SAME description -- does not blank it', async () => {
      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Старое', description: 'Не трогали', members_count: 0 },
        ]),
      )
      vi.mocked(groupsApi.renameGroup).mockResolvedValue({
        id: 'g1',
        name: 'Новое',
        members_count: 0,
        description: 'Не трогали',
      })
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const renameItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[1]
      renameItem?.click()
      await flush()

      const input = sheetOverlay()?.querySelector<HTMLInputElement>('input')
      typeInto(input, 'Новое')
      // Description field left exactly as prefilled -- never touched.
      sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
      await flush()

      expect(groupsApi.renameGroup).toHaveBeenCalledWith('g1', 'Новое', 'Не трогали')
    })

    it('a failed rename toasts the failure, keeps the old name and the typed sheet; a second save renames (FE-259)', async () => {
      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Старое', description: 'Было', members_count: 0 },
        ]),
      )
      vi.mocked(groupsApi.renameGroup)
        .mockRejectedValueOnce(new Error('Failed to fetch'))
        .mockResolvedValueOnce({ id: 'g1', name: 'Новое', members_count: 0, description: 'Было' })
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[1]?.click()
      await flush()
      const input = sheetOverlay()?.querySelector<HTMLInputElement>('input')
      if (!input) throw new Error('the rename sheet has no name input')
      input.value = 'Новое'
      input.dispatchEvent(new Event('input'))
      sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось переименовать группу')
      expect(text()).toContain('Группа "Старое"')
      expect(text()).not.toContain('Группа "Новое"')
      // The sheet is still open (not closing) and still holds what was typed.
      expect(sheetOverlay()).not.toBeNull()
      expect(sheetOverlay()?.className).not.toContain('leave')
      expect(sheetOverlay()?.querySelector<HTMLInputElement>('input')?.value).toBe('Новое')

      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Новое', description: 'Было', members_count: 0 },
        ]),
      )
      sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
      await flush()

      expect(groupsApi.renameGroup).toHaveBeenCalledTimes(2)
      expect(text()).toContain('Группа "Новое"')
    })

    describe('leaving the rename sheet with edits (FE-233)', () => {
      async function openRenameSheet(): Promise<void> {
        routeParams.id = 'g1'
        vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
        vi.mocked(groupsApi.getGroups).mockResolvedValue(
          customGroups([
            { id: 'g1', kind: 'custom', name: 'Старое', description: 'Было', members_count: 0 },
          ]),
        )
        mount()
        await flush()
        headerMenuTrigger()?.click()
        await flush()
        Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[1]?.click()
        await flush()
      }
      function sheetIsOpen(): boolean {
        const overlay = sheetOverlay()
        return overlay !== null && !overlay.className.includes('leave')
      }
      function pressEscape(): void {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      }
      function asking(): boolean {
        return document.body.textContent?.includes('Сбросить изменения?') ?? false
      }

      it('untouched, the sheet closes at once', async () => {
        await openRenameSheet()

        pressEscape()
        await flush()

        expect(sheetIsOpen()).toBe(false)
        expect(asking()).toBe(false)
      })

      it.each([
        { edit: 'the name', field: 'input', value: 'Новое' },
        { edit: 'the description', field: 'textarea', value: 'Стало' },
      ])(
        'an edited %s: Escape asks and the sheet stays; discarding closes it',
        async ({ field, value }) => {
          await openRenameSheet()
          typeInto(sheetOverlay()?.querySelector<HTMLInputElement>(field), value)
          await flush()

          pressEscape()
          await flush()
          expect(asking()).toBe(true)
          expect(sheetIsOpen()).toBe(true)

          const discard = Array.from(document.body.querySelectorAll('button')).find(
            (b) => b.textContent?.trim() === 'Сбросить',
          )
          discard?.click()
          await flush()
          expect(sheetIsOpen()).toBe(false)
          expect(groupsApi.renameGroup).not.toHaveBeenCalled()
        },
      )

      it('a save in flight closes the sheet without asking, and the request still carries the edit', async () => {
        let resolveSave: (g: Awaited<ReturnType<typeof groupsApi.renameGroup>>) => void = () => {}
        await openRenameSheet()
        vi.mocked(groupsApi.renameGroup).mockReturnValue(
          new Promise((resolve) => {
            resolveSave = resolve
          }),
        )
        typeInto(sheetOverlay()?.querySelector<HTMLInputElement>('input'), 'Новое')
        await flush()
        sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
        await flush()

        pressEscape()
        await flush()

        expect(asking()).toBe(false)
        expect(sheetIsOpen()).toBe(false)
        expect(groupsApi.renameGroup).toHaveBeenCalledWith('g1', 'Новое', 'Было')

        resolveSave({ id: 'g1', name: 'Новое', members_count: 0, description: 'Было' })
        await flush()
        expect(groupsApi.renameGroup).toHaveBeenCalledTimes(1)
      })

      it('after a failed save the sheet guards the edit again', async () => {
        await openRenameSheet()
        vi.mocked(groupsApi.renameGroup).mockRejectedValue(new Error('Failed to fetch'))
        typeInto(sheetOverlay()?.querySelector<HTMLInputElement>('input'), 'Новое')
        await flush()
        sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
        await flush()
        expect(toastError).toHaveBeenCalledWith('Не удалось переименовать группу')

        pressEscape()
        await flush()

        expect(asking()).toBe(true)
        expect(sheetIsOpen()).toBe(true)
      })

      it('typing the old text back makes the sheet untouched again', async () => {
        await openRenameSheet()
        const input = sheetOverlay()?.querySelector<HTMLInputElement>('input')
        typeInto(input, 'Новое')
        typeInto(input, 'Старое')
        await flush()

        pressEscape()
        await flush()

        expect(sheetIsOpen()).toBe(false)
        expect(asking()).toBe(false)
      })
    })

    it('«Удалить группу» confirms, calls deleteGroup, and navigates away (nothing left to reload)', async () => {
      routeParams.id = 'g1'
      // Owner Q12 (PROMPT №611): the screen now resolves the CURRENT name
      // from getGroups(), not this stale query hint -- the mock below is
      // what the delete-confirm message must actually reflect.
      routeQuery.name = 'Временная'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.getGroups).mockResolvedValue(
        customGroups([
          { id: 'g1', kind: 'custom', name: 'Временная', members_count: 0, description: null },
        ]),
      )
      vi.mocked(groupsApi.deleteGroup).mockResolvedValue(undefined)
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const deleteItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[2]
      deleteItem?.click()
      await flush()

      const dialogText = modalOverlay()?.textContent ?? ''
      expect(dialogText).toContain('Удалить группу «Временная»?')

      const confirmBtn = Array.from(modalOverlay()?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Удалить',
      )
      const listCalls = vi.mocked(groupsApi.getGroups).mock.calls.length
      confirmBtn?.click()
      await flush()

      expect(groupsApi.deleteGroup).toHaveBeenCalledWith('g1')
      expect(push).toHaveBeenCalledWith({ name: 'master-groups' })
      // The cached group list is stale now (INVALIDATES.deleteGroup): the
      // one on screen is asked again, so a later visit to a group screen does
      // not resolve its header from a list that still holds the deleted group.
      expect(vi.mocked(groupsApi.getGroups).mock.calls.length).toBeGreaterThan(listCalls)
    })

    it('a group_in_use rejection toasts a Russian message, never the raw backend detail', async () => {
      routeParams.id = 'g1'
      vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([]))
      vi.mocked(groupsApi.deleteGroup).mockRejectedValue(
        new ApiResponseError(
          409,
          "Cannot delete: this group is the only audience of «Утренняя практика». Change that practice's audience first.",
          'group_in_use',
        ),
      )
      mount()
      await flush()

      headerMenuTrigger()?.click()
      await flush()
      const deleteItem = Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[2]
      deleteItem?.click()
      await flush()
      const confirmBtn = Array.from(modalOverlay()?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Удалить',
      )
      confirmBtn?.click()
      await flush()

      expect(toastError).toHaveBeenCalledTimes(1)
      const [message] = toastError.mock.calls[0] ?? []
      expect(message).not.toContain('Cannot delete')
      expect(message).toContain('аудитория')
      expect(push).not.toHaveBeenCalledWith({ name: 'master-groups' })
    })
  })
})

describe('MasterGroupDetailView: what its fields take (FE-550)', () => {
  async function open(): Promise<void> {
    routeParams.id = 'g1'
    vi.mocked(groupsApi.getGroupMembers).mockResolvedValue(page([member('s1')]))
    vi.mocked(groupsApi.getGroups).mockResolvedValue(
      customGroups([
        { id: 'g1', kind: 'custom', name: 'Старое', description: 'Было', members_count: 1 },
      ]),
    )
    mount()
    await flush()
  }

  async function openRename(): Promise<void> {
    host?.querySelector<HTMLElement>('.v-header__right .v-menu__trigger')?.click()
    await flush()
    Array.from(host?.querySelectorAll<HTMLElement>('.v-menu-item') ?? [])[1]?.click()
    await flush()
  }

  const nameField = (): HTMLInputElement | null | undefined =>
    sheetOverlay()?.querySelector<HTMLInputElement>('input')
  const nameError = (): string =>
    sheetOverlay()?.querySelector('.v-field-error--open')?.textContent?.trim() ?? ''

  it('holds the search and the two rename fields to their limits', async () => {
    await open()
    expect(host?.querySelector<HTMLInputElement>('input')?.maxLength).toBe(100)

    await openRename()
    expect(nameField()?.maxLength).toBe(100)
    expect(sheetOverlay()?.querySelector<HTMLTextAreaElement>('textarea')?.maxLength).toBe(500)
  })

  it('says at the name that it is needed, and stops saying it once there is one', async () => {
    await open()
    await openRename()

    typeInto(nameField(), '   ')
    await flush()
    expect(nameError()).toBe('')

    sheetOverlay()?.querySelector<HTMLElement>('.v-sheet__save')?.click()
    await flush()
    expect(nameError()).toBe('Введите название группы')
    expect(groupsApi.renameGroup).not.toHaveBeenCalled()

    // Spaces are still no name: the words stay.
    typeInto(nameField(), ' ')
    await flush()
    expect(nameError()).toBe('Введите название группы')

    typeInto(nameField(), 'Новое')
    await flush()
    expect(nameError()).toBe('')
  })
})
