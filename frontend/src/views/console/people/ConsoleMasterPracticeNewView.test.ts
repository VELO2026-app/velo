// =============================================================================
// VELO Frontend -- ConsoleMasterPracticeNewView tests (FE-451)
// =============================================================================
//
// The admin's form of a practice for one master (BE-373). What matters is that
// the form offers the MASTER's things and never the admin's own, that the body
// is the master's create plus `master_id`, and that each refusal of the
// contract reads as a sentence. Real Pinia + Pinia Colada and a real router;
// the API modules are the mocked boundary. A filled form arrives as the stored
// draft (restored by the screen's own button), which also pins the draft key.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleMasterPracticeNewView from '@/views/console/people/ConsoleMasterPracticeNewView.vue'
import * as adminApi from '@/api/admin'
import * as actsApi from '@/api/adminPracticeActs'
import * as taxonomyApi from '@/api/taxonomy'
import * as pricesApi from '@/api/financePrices'
import * as kindsApi from '@/api/serviceKinds'
import * as settingsApi from '@/api/settings'
import * as usersApi from '@/api/users'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { ApiResponseError } from '@/api/client'
import { errorMessage } from '@/composables/useApiError'
import { setLocale } from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { emptyPracticeForm } from '@/composables/usePracticeForm'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import type {
  AdminMasterDetail,
  AdminSchoolListItem,
  AdminTaxonomyListResponse,
  PracticeResponse,
} from '@/api/types'

vi.mock('@/api/admin')
// The master's students a personal practice picks from (FE-492).
vi.mock('@/api/adminPracticeActs')
vi.mock('@/api/taxonomy')
vi.mock('@/api/financePrices')
vi.mock('@/api/serviceKinds')
vi.mock('@/api/settings')
vi.mock('@/api/users')

const options = vi.hoisted(() => ({ payments: true, schools: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'payments' ? options.payments : options.schools),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

// A new admin for every test: the draft's debounced save outlives the unmounted
// screen, and on a shared key it would write into the next test.
let testNo = 0
let adminId = ''
const draftKey = (master = 'm1') => `velo:admin-create-practice-draft:${adminId}:${master}`

function master(overrides: Partial<AdminMasterDetail> = {}): AdminMasterDetail {
  return {
    id: 'm1',
    first_name: 'Test',
    last_name: 'Master',
    avatar_url: null,
    role: 'user',
    is_active: true,
    master_status: 'verified',
    // A global direction with a style, a private one of the master, and two
    // rows the catalog has since switched off.
    methods: ['Yoga — Hatha', 'Yoga — Retired', 'Own Way', 'Old'],
    ...overrides,
  } as AdminMasterDetail
}

function direction(value: string, label: string, styles: [string, string][] = [], active = true) {
  return {
    id: `d-${value}`,
    value,
    label,
    description: '',
    display_order: 0,
    is_active: active,
    source: 'custom',
    practices_count: 0,
    masters_count: 0,
    styles: styles.map(([v, l], i) => ({
      id: `s-${v}`,
      direction_id: `d-${value}`,
      value: v,
      label: l,
      display_order: i,
      is_active: v !== 'retired',
      source: 'custom',
      practices_count: 0,
      masters_count: 0,
    })),
  }
}

const ADMIN_CATALOG: AdminTaxonomyListResponse = {
  directions: [
    direction('yoga', 'Yoga', [
      ['hatha', 'Hatha'],
      ['retired', 'Retired'],
    ]),
    direction('own_way', 'Own Way'),
    direction('dance', 'Dance'),
    direction('old', 'Old', [], false),
  ],
}

function school(id: string, name: string, curator: string): AdminSchoolListItem {
  return {
    id,
    name,
    curator: { user_id: curator, display_name: 'C', telegram_username: null },
    masters_count: 1,
    students_count: 0,
    is_active: true,
    is_closed: false,
  } as AdminSchoolListItem
}

function created(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return { id: 'p9', status: 'scheduled', deduplicated: false, ...overrides } as PracticeResponse
}

let app: App | null = null
let root: HTMLElement
let router: Router

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function mount(expectForm = true): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/admin/masters/:id/practice-new',
        name: 'console-masters-new-practice',
        component: ConsoleMasterPracticeNewView,
      },
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: { render: () => null },
      },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push('/admin/masters/m1/practice-new')
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { id: adminId, timezone: 'Europe/Berlin', role: 'admin' } as never
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ template: '<RouterView />' })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  app.mount(root)
  if (expectForm) {
    await vi.waitFor(() => {
      expect(button('Создать практику')).toBeDefined()
      expect(offered('Направление практики').length).toBeGreaterThan(1)
    })
  } else {
    await vi.waitFor(() => expect(vi.mocked(adminApi.getMasterById)).toHaveBeenCalled())
    await flush()
  }
}

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
}

function select(placeholder: string): HTMLSelectElement | undefined {
  return Array.from(root.querySelectorAll('select')).find((s) =>
    Array.from(s.options).some((o) => o.textContent?.trim() === placeholder),
  )
}

/** A select's option labels, its placeholder included. */
function offered(placeholder: string): string[] {
  return Array.from(select(placeholder)?.options ?? []).map((o) => o.textContent?.trim() ?? '')
}

function text(): string {
  return root.textContent ?? ''
}

/** The body of the first create request. */
function sentBody() {
  return vi.mocked(adminApi.createPracticeForMaster).mock.calls[0]?.[0]
}

/** Put a value into a select or an input as a person would. */
function fill(
  el: HTMLSelectElement | HTMLInputElement | null | undefined,
  value: string,
  event: 'change' | 'input',
): void {
  if (!el) throw new Error('no field to fill')
  el.value = value
  el.dispatchEvent(new Event(event))
}

/** A radio of the audience picker, by its label. */
function radio(label: string): HTMLElement | undefined {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="radio"], label')).find(
    (el) => el.textContent?.trim() === label,
  )
}

/** A filled form as the stored draft holds it. */
function draft(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ...emptyPracticeForm('Europe/Berlin'),
    title: 'Morning',
    direction: 'own_way',
    difficulty: 'beginner',
    duration_minutes: '60',
    date: '2999-01-10',
    time: '10:00',
    ...overrides,
  })
}

/** Restore the stored draft through the banner, then submit. */
async function restoreAndSubmit(): Promise<void> {
  button('Восстановить')?.click()
  await flush()
  button('Создать практику')?.click()
  await flush()
  await flush()
}

beforeEach(async () => {
  testNo += 1
  adminId = `admin${testNo}`
  await setLocale('ru')
  localStorage.clear()
  options.payments = true
  options.schools = true
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  vi.mocked(adminApi.getMasterById).mockReset().mockResolvedValue(master())
  vi.mocked(adminApi.getActiveSchools)
    .mockReset()
    .mockResolvedValue([school('s1', 'Other school', 'x'), school('s2', 'Own school', 'm1')])
  vi.mocked(adminApi.createPracticeForMaster).mockReset().mockResolvedValue(created())
  vi.mocked(actsApi.getMasterStudentsForAdmin)
    .mockReset()
    .mockResolvedValue({
      items: [{ id: 'u_one', name: 'Ira' } as never, { id: 'u_two', name: 'Oleg' } as never],
      total: 2,
      limit: 100,
      offset: 0,
    })
  vi.mocked(taxonomyApi.getFullTaxonomy).mockReset().mockResolvedValue(ADMIN_CATALOG)
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockResolvedValue({ directions: [] })
  vi.mocked(kindsApi.getActiveServiceKinds).mockReset().mockResolvedValue({ service_kinds: [] })
  vi.mocked(settingsApi.getAppSettings)
    .mockReset()
    .mockResolvedValue({ ...APP_SETTINGS_START })
  vi.mocked(usersApi.getTimezoneCatalog)
    .mockReset()
    .mockResolvedValue({ names: [], aliases: {}, labels: {} })
  vi.mocked(pricesApi.getFinancePrices)
    .mockReset()
    .mockResolvedValue({
      default_practice_price: { current: { amount_cents: 2400 } },
    } as never)
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('what the form offers is the chosen master’s', () => {
  it('offers the master’s confirmed directions, a private one of the admin catalog included', async () => {
    await mount()
    // Neither the direction the master lacks nor a switched-off row.
    expect(offered('Направление практики')).toEqual(['Направление практики', 'Йога', 'Own Way'])
  })

  it('offers only the styles confirmed for the direction', async () => {
    await mount()
    fill(select('Направление практики'), 'yoga', 'change')
    await flush()
    expect(offered('Вид практики')).toEqual(['Вид практики', 'Хатха-йога'])
  })

  it('offers everyone, the master’s students and schools, never specific groups', async () => {
    await mount()
    expect(radio('Публичная')).toBeDefined()
    expect(radio('Все ученики мастера')).toBeDefined()
    expect(radio('Школы')).toBeDefined()
    expect(radio('Конкретные группы')).toBeUndefined()
    expect(text()).toContain('в админке пока нельзя')
  })

  it('lists every school, the ones the master curates first', async () => {
    await mount()
    radio('Школы')?.click()
    await flush()
    const chips = Array.from(root.querySelectorAll('.pap__chips .v-chip')).map((c) =>
      c.textContent?.trim(),
    )
    expect(chips).toEqual(['Own school', 'Other school'])
    expect(text()).toContain('Если мастер в выбранном не состоит')
  })

  it('asks for no school when the instance has none', async () => {
    options.schools = false
    await mount()
    expect(radio('Школы')).toBeUndefined()
    expect(adminApi.getActiveSchools).not.toHaveBeenCalled()
  })

  it('offers its own draft, not the admin’s own nor another master’s', async () => {
    localStorage.setItem(`velo:create-practice-draft:${adminId}`, draft())
    localStorage.setItem(draftKey('m2'), draft())
    await mount()
    expect(button('Восстановить')).toBeUndefined()
  })

  it('reads no price for a role that may not see money', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'none' })
    await mount()
    await roleLevelsReceived()
    radio('Платно')?.click()
    await flush()
    expect(pricesApi.getFinancePrices).not.toHaveBeenCalled()
  })

  it('starts a paid price from the admin’s default', async () => {
    await mount()
    radio('Платно')?.click()
    await vi.waitFor(() => {
      const price = Array.from(root.querySelectorAll('input')).find((i) => i.value === '24')
      expect(price).toBeDefined()
    })
  })
})

describe('«Личная» for one of the master’s students (FE-492)', () => {
  /** Turn the personal format on. */
  async function goPersonal(): Promise<void> {
    const box = Array.from(
      root.querySelectorAll<HTMLElement>(
        '[data-testid="personal-format"] [role="checkbox"], label',
      ),
    ).find((el) => el.textContent?.trim() === 'Личная')
    const input = box?.querySelector<HTMLElement>('input') ?? box
    if (!input) throw new Error('no personal toggle')
    input.click()
    await flush()
  }

  it('lists the chosen master’s students and sends the picked one, with no audience', async () => {
    localStorage.setItem(draftKey(), draft({ audience_kind: 'students' }))
    await mount()
    button('Восстановить')?.click()
    await flush()
    await goPersonal()
    await vi.waitFor(() => expect(radio('Oleg')).toBeDefined())
    expect(actsApi.getMasterStudentsForAdmin).toHaveBeenCalledWith(
      'm1',
      expect.any(Number),
      0,
      expect.any(AbortSignal),
    )

    radio('Oleg')?.click()
    await flush()
    button('Создать практику')?.click()
    await flush()

    expect(sentBody()).toMatchObject({
      master_id: 'm1',
      practice_type: 'one_on_one',
      addressee_user_id: 'u_two',
      max_participants: 1,
    })
    expect(sentBody()).not.toHaveProperty('audience_kind')
  })

  it('asks to pick somebody before it sends', async () => {
    localStorage.setItem(draftKey(), draft())
    await mount()
    button('Восстановить')?.click()
    await flush()
    await goPersonal()
    await vi.waitFor(() => expect(radio('Ira')).toBeDefined())
    button('Создать практику')?.click()
    await flush()

    expect(adminApi.createPracticeForMaster).not.toHaveBeenCalled()
    expect(text()).toContain('Выберите ученика')
  })

  it('says a master with no students has nobody, with no invite link of the admin’s own', async () => {
    vi.mocked(actsApi.getMasterStudentsForAdmin).mockResolvedValue({
      items: [],
      total: 0,
      limit: 100,
      offset: 0,
    })
    await mount()
    await goPersonal()

    await vi.waitFor(() => expect(text()).toContain('У мастера пока некого выбрать'))
    expect(button('Пригласить по ссылке')).toBeUndefined()
  })

  it('forgets a drafted person who is no longer on the master’s list', async () => {
    localStorage.setItem(draftKey(), draft({ is_personal: true, addressee_user_id: 'u_gone' }))
    await mount()
    button('Восстановить')?.click()
    await flush()
    await vi.waitFor(() => expect(radio('Ira')).toBeDefined())
    button('Создать практику')?.click()
    await flush()

    expect(adminApi.createPracticeForMaster).not.toHaveBeenCalled()
    expect(text()).toContain('Выберите ученика')
  })

  it.each([
    ['addressee_not_student', 'Этого человека нет в списке мастера. Выберите из списка.'],
    ['addressee_is_master', 'Самого мастера выбрать нельзя.'],
  ])('says %s in the admin’s words', async (code, words) => {
    vi.mocked(adminApi.createPracticeForMaster).mockRejectedValue(
      new ApiResponseError(400, 'raw detail', code),
    )
    localStorage.setItem(draftKey(), draft({ is_personal: true, addressee_user_id: 'u_one' }))
    await mount()
    await restoreAndSubmit()

    expect(toastError).toHaveBeenCalledWith(words)
  })
})

describe('the send', () => {
  it('posts the master’s create body with master_id in the admin’s zone and opens the card', async () => {
    localStorage.setItem(draftKey(), draft({ audience_kind: 'students' }))
    await mount()
    await restoreAndSubmit()

    expect(adminApi.createPracticeForMaster).toHaveBeenCalledTimes(1)
    expect(sentBody()).toMatchObject({
      master_id: 'm1',
      title: 'Morning',
      direction: 'own_way',
      audience_kind: 'students',
      timezone: 'Europe/Berlin',
      school_id: null,
    })
    expect(toastSuccess).toHaveBeenCalledWith('Практика опубликована — мастер получит уведомление')
    expect(router.currentRoute.value.fullPath).toBe('/admin/practices/p9')
    expect(localStorage.getItem(draftKey())).toBeNull()
  })

  it('sends the school of a school audience', async () => {
    localStorage.setItem(draftKey(), draft({ audience_kind: 'schools', audience_school_id: 's2' }))
    await mount()
    await restoreAndSubmit()
    expect(sentBody()).toMatchObject({
      audience_kind: 'schools',
      school_id: 's2',
    })
  })

  it('sends the zone the admin picked', async () => {
    localStorage.setItem(draftKey(), draft())
    await mount()
    button('Восстановить')?.click()
    await flush()
    button('Изменить')?.click()
    await flush()
    const row = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.tz-picker__row'),
    ).find((r) => r.textContent?.includes('Asia/Tokyo'))
    row?.click()
    await flush()
    button('Создать практику')?.click()
    await flush()
    expect(sentBody()).toMatchObject({
      timezone: 'Asia/Tokyo',
    })
  })

  it('sends nothing while a required field is empty', async () => {
    localStorage.setItem(draftKey(), draft({ title: '' }))
    await mount()
    await restoreAndSubmit()
    expect(adminApi.createPracticeForMaster).not.toHaveBeenCalled()
    expect(text()).toContain('Введите название')
  })

  it('sends once for two presses before the button is redrawn', async () => {
    localStorage.setItem(draftKey(), draft())
    await mount()
    button('Восстановить')?.click()
    await flush()
    const submit = button('Создать практику')
    submit?.click()
    submit?.click()
    await flush()
    expect(adminApi.createPracticeForMaster).toHaveBeenCalledTimes(1)
  })

  it('tells a repeat and opens that practice', async () => {
    vi.mocked(adminApi.createPracticeForMaster).mockResolvedValue(created({ deduplicated: true }))
    localStorage.setItem(draftKey(), draft())
    await mount()
    await restoreAndSubmit()
    expect(toastInfo).toHaveBeenCalledWith('Такая практика уже есть у мастера')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(router.currentRoute.value.fullPath).toBe('/admin/practices/p9')
  })

  it('tells a repeat of the master’s draft and goes back to the master', async () => {
    vi.mocked(adminApi.createPracticeForMaster).mockResolvedValue(
      created({ deduplicated: true, status: 'draft' }),
    )
    localStorage.setItem(draftKey(), draft())
    await mount()
    await restoreAndSubmit()
    expect(toastInfo).toHaveBeenCalledWith(
      'У мастера уже есть такая же, но в черновике: она не опубликована.',
    )
    expect(router.currentRoute.value.fullPath).toBe('/admin/masters/m1')
  })

  it.each([
    [400, 'admin_own_practice', 'Это ваш профиль мастера: своё создают в режиме мастера.'],
    [
      400,
      'curator_cannot_add_occurrence',
      'За другого мастера нельзя добавить занятие в существующую серию.',
    ],
    [400, 'master_not_verified', 'Мастер не верифицирован: создать за него нельзя.'],
    [
      400,
      'school_not_usable',
      'Мастер не может создать в выбранном «Для кого»: там отключено, не действует или мастер не состоит.',
    ],
    [400, 'master_not_in_school', 'Этот мастер не состоит в школе или не верифицирован'],
    [400, 'direction_not_confirmed', 'Это направление не подтверждено у мастера.'],
    [400, 'style_not_confirmed', 'Этот вид не подтверждён у мастера.'],
    [
      409,
      'practice_exists_in_other_school',
      'У мастера уже есть такая же на это время с другим «Для кого». Измените название или время.',
    ],
    [500, 'internal_error', 'Внутренняя ошибка сервера. Попробуйте ещё раз'],
  ])('says %i %s in words and keeps the form', async (status, code, words) => {
    vi.mocked(adminApi.createPracticeForMaster).mockRejectedValue(
      new ApiResponseError(status, 'raw detail', code),
    )
    localStorage.setItem(draftKey(), draft())
    await mount()
    await restoreAndSubmit()
    expect(toastError).toHaveBeenCalledWith(words)
    expect(router.currentRoute.value.name).toBe('console-masters-new-practice')
    expect(button('Создать практику')).toBeDefined()
    expect(localStorage.getItem(draftKey())).not.toBeNull()
  })

  it('reads the master again when a refusal says the card is out of date', async () => {
    vi.mocked(adminApi.createPracticeForMaster).mockRejectedValue(
      new ApiResponseError(400, 'raw detail', 'master_not_verified'),
    )
    localStorage.setItem(draftKey(), draft())
    await mount()
    vi.mocked(adminApi.getMasterById).mockResolvedValue(master({ master_status: 'suspended' }))
    await restoreAndSubmit()

    await vi.waitFor(() => expect(button('Создать практику')).toBeUndefined())
    expect(text()).toContain('Мастер не верифицирован')
  })

  it('shows a service kind refusal next to the field', async () => {
    vi.mocked(kindsApi.getActiveServiceKinds).mockResolvedValue({
      service_kinds: [{ id: 'k1', value: 'talk', label: 'Talk', billed_per_event: true } as never],
    })
    vi.mocked(adminApi.createPracticeForMaster).mockRejectedValue(
      new ApiResponseError(400, 'raw detail', 'service_kind_not_active'),
    )
    localStorage.setItem(draftKey(), draft({ service_kind: 'talk' }))
    await mount()
    await restoreAndSubmit()
    expect(toastError).not.toHaveBeenCalled()
    expect(text()).toContain(errorMessage('service_kind_not_active'))
  })

  it('shows a catalog refusal next to the field', async () => {
    vi.mocked(adminApi.createPracticeForMaster).mockRejectedValue(
      new ApiResponseError(400, "direction 'own_way' is not an active direction", 'bad_request'),
    )
    localStorage.setItem(draftKey(), draft())
    await mount()
    await restoreAndSubmit()
    expect(toastError).not.toHaveBeenCalled()
    expect(text()).toContain('Это направление больше недоступно.')
  })
})

describe('no form', () => {
  it('for a master who is not verified', async () => {
    vi.mocked(adminApi.getMasterById).mockResolvedValue(master({ master_status: 'suspended' }))
    await mount(false)
    expect(text()).toContain('Мастер не верифицирован')
    expect(button('Создать практику')).toBeUndefined()
  })

  it('for the admin’s own card', async () => {
    vi.mocked(adminApi.getMasterById).mockResolvedValue(master({ id: adminId }))
    await mount(false)
    expect(text()).toContain('Это ваш профиль мастера')
    expect(button('Создать практику')).toBeUndefined()
  })

  it('for a role that only views Masters', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ masters: 'view' })
    await mount(false)
    await roleLevelsReceived()
    await vi.waitFor(() => expect(text()).toContain('Ваша роль только смотрит этот раздел.'))
    expect(button('Создать практику')).toBeUndefined()
  })

  it('for a master who does not exist', async () => {
    vi.mocked(adminApi.getMasterById).mockRejectedValue(
      new ApiResponseError(404, 'no such master', 'not_found'),
    )
    await mount(false)
    await vi.waitFor(() => expect(text()).toContain('Мастер не найден'))
    expect(button('Повторить')).toBeUndefined()
  })
})

describe('the reads', () => {
  it('a failed first read says so and offers a retry that brings the form', async () => {
    vi.mocked(adminApi.getMasterById).mockRejectedValueOnce(new Error('down'))
    await mount(false)
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())
    expect(button('Создать практику')).toBeUndefined()
    // The screen says it itself: no toast on top.
    expect(toastError).not.toHaveBeenCalled()

    button('Повторить')?.click()
    await vi.waitFor(() => expect(button('Создать практику')).toBeDefined())
  })

  it('a failed background refresh keeps the typed form and tells it once', async () => {
    await mount()
    const title = () => root.querySelector<HTMLInputElement>('input[type="text"]')
    fill(title(), 'Typed', 'input')
    await flush()

    vi.mocked(adminApi.getMasterById).mockRejectedValue(new Error('down'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))

    expect(title()?.value).toBe('Typed')
    expect(button('Создать практику')).toBeDefined()
  })
})
