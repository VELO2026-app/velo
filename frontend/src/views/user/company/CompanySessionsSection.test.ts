// =============================================================================
// VELO Frontend -- CompanySessionsSection tests (FE-387)
// =============================================================================
//
// What the profile says about the sessions a company pays: each state the API
// can answer, nothing at all for a person with no company, and a failed read
// as an error with Retry, never a silent "no company".
//
// The words live in the brands' texts packages (locales/brand-keys.json), so
// the test lays its own over the singleton, to see the numbers reach them.
// =============================================================================

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, KeepAlive, nextTick, ref, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import CompanySessionsSection from '@/views/user/company/CompanySessionsSection.vue'
import { coladaOptions } from '@/composables/queries/setup'
import i18n from '@/locales'
import { createTestI18n } from '@/locales/testing'
import { applyInstanceConfig } from '@/platform/instance'
import type { CompanySessionsItem } from '@/api/types'

const harness = vi.hoisted(() => ({
  getMyCompanySessions: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/api/companySessions', () => ({
  getMyCompanySessions: harness.getMyCompanySessions,
}))

const WORDS = {
  user: {
    screens: {
      companySessions: {
        loadFailed: 'остаток не загрузился',
        refreshFailed: 'остаток мог измениться',
        remaining: 'за счёт компании осталось',
        count: '{count} консультация | {count} консультации | {count} консультаций',
        until: { month: 'месяц до {date}', half_year: 'полгода до {date}', year: 'год до {date}' },
        of: { month: '{count} в месяц', half_year: '{count} в полгода', year: '{count} в год' },
        spent: 'дальше за свой счёт',
        unlimitedTitle: 'корпоративные',
        unlimited: 'компания оплачивает',
        unlimitedNote: 'без ограничения',
        eventsOnly: 'только мероприятия',
      },
    },
  },
}

let original: Record<string, unknown>
beforeAll(() => {
  original = JSON.parse(JSON.stringify(i18n.global.getLocaleMessage('ru'))) as Record<
    string,
    unknown
  >
  i18n.global.mergeLocaleMessage('ru', WORDS)
})
afterAll(() => {
  i18n.global.setLocaleMessage('ru', original)
})

function item(overrides: Partial<CompanySessionsItem> = {}): CompanySessionsItem {
  return {
    school_id: 's1',
    school_name: 'Acme',
    session_limit: 3,
    period: 'month',
    period_start: '2026-12-01',
    period_end: '2026-12-31',
    used: 1,
    remaining: 2,
    ...overrides,
  }
}

const unlimited = item({
  session_limit: null,
  period: null,
  period_start: null,
  period_end: null,
  used: null,
  remaining: null,
})

let app: App | null = null

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

async function mount(): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({ render: () => h(CompanySessionsSection) })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

/** The section as the profile has it: kept alive, left and returned to. */
async function mountKeptAlive(): Promise<() => Promise<void>> {
  const shown = ref(true)
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () =>
      h(KeepAlive, null, {
        default: () => (shown.value ? h(CompanySessionsSection) : h('div')),
      }),
  })
  app.use(createTestI18n()).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
  return async () => {
    shown.value = false
    await flush()
    shown.value = true
    await flush()
  }
}

const section = (): Element | null => document.querySelector('[data-testid="company-sessions"]')
const cards = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="company-sessions-card"]'))
const cardText = (): string => cards()[0]?.textContent ?? ''

beforeEach(() => {
  harness.getMyCompanySessions.mockReset()
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  applyInstanceConfig(null)
})

describe('CompanySessionsSection', () => {
  it('a monthly limit: what is left, until which day and out of how many', async () => {
    harness.getMyCompanySessions.mockResolvedValue([item()])
    await mount()

    expect(cardText()).toContain('за счёт компании осталось')
    expect(cardText()).toContain('2 консультации')
    expect(cardText()).toContain('месяц до 31 декабря 2026 г.')
    expect(cardText()).toContain('3 в месяц')
    expect(cardText()).not.toContain('дальше за свой счёт')
    expect(cardText()).not.toContain('Acme')
  })

  it.each([
    ['half_year', 'полгода до', '3 в полгода'],
    ['year', 'год до', '3 в год'],
  ] as const)('a %s limit speaks of its own period', async (period, until, of) => {
    harness.getMyCompanySessions.mockResolvedValue([item({ period })])
    await mount()

    expect(cardText()).toContain(until)
    expect(cardText()).toContain(of)
  })

  it('used up: zero as a warning, and the next one is the person’s to pay', async () => {
    harness.getMyCompanySessions.mockResolvedValue([item({ used: 3, remaining: 0 })])
    await mount()

    const plate = cards()[0]?.querySelector('[data-velo-variant="error"]')
    expect(plate?.textContent?.trim()).toBe('0 консультаций')
    expect(cardText()).toContain('дальше за свой счёт')
  })

  it.each([
    ['no limit', unlimited, 'компания оплачивает'],
    ['a limit of 0', item({ session_limit: 0, used: 0, remaining: 0 }), 'только мероприятия'],
  ])('%s: no counter and no date', async (_name, answer, words) => {
    harness.getMyCompanySessions.mockResolvedValue([answer])
    await mount()

    expect(cardText()).toContain(words)
    expect(cardText()).not.toContain('консультаци')
    expect(cardText()).not.toContain('2026')
    expect(cardText()).not.toContain('дальше за свой счёт')
  })

  it('a limit answered without its counts draws no card, never a made-up 0', async () => {
    harness.getMyCompanySessions.mockResolvedValue([item({ remaining: null })])
    await mount()

    expect(cards()).toHaveLength(0)
  })

  it('two companies are two cards, each with its name', async () => {
    harness.getMyCompanySessions.mockResolvedValue([
      item(),
      item({ school_id: 's2', school_name: 'Beta' }),
    ])
    await mount()

    expect(cards().map((card) => card.textContent)).toEqual([
      expect.stringContaining('Acme'),
      expect.stringContaining('Beta'),
    ])
  })

  it('a person who is no company’s employee sees no section', async () => {
    harness.getMyCompanySessions.mockResolvedValue([])
    await mount()

    expect(section()).toBeNull()
  })

  it('a failed read is an error with Retry', async () => {
    harness.getMyCompanySessions.mockRejectedValueOnce(new Error('offline'))
    harness.getMyCompanySessions.mockResolvedValue([item()])
    await mount()

    expect(section()?.textContent).toContain('остаток не загрузился')
    expect(cards()).toHaveLength(0)
    document.querySelector('button')?.click()
    await flush()

    expect(cards()).toHaveLength(1)
  })

  it('a failed refresh on return keeps the remainder and says it may be old', async () => {
    harness.getMyCompanySessions.mockResolvedValueOnce([item()])
    await mount()
    harness.getMyCompanySessions.mockRejectedValue(new Error('offline'))

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(cardText()).toContain('2 консультации')
    expect(section()?.textContent).toContain('остаток мог измениться')
  })

  it('nor after a failed refresh: there was nothing to be out of date', async () => {
    harness.getMyCompanySessions.mockResolvedValueOnce([])
    await mount()
    harness.getMyCompanySessions.mockRejectedValue(new Error('offline'))

    document.dispatchEvent(new Event('visibilitychange'))
    await flush()

    expect(harness.getMyCompanySessions).toHaveBeenCalledTimes(2)
    expect(section()).toBeNull()
  })

  it('a return to the profile asks again: the admin may have changed the limit', async () => {
    harness.getMyCompanySessions.mockResolvedValueOnce([item()])
    harness.getMyCompanySessions.mockResolvedValue([item({ session_limit: 5, remaining: 4 })])
    const comeBack = await mountKeptAlive()
    expect(harness.getMyCompanySessions).toHaveBeenCalledTimes(1)

    await comeBack()

    expect(harness.getMyCompanySessions).toHaveBeenCalledTimes(2)
    expect(cardText()).toContain('4 консультации')
  })

  it('a return without payments asks nothing', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    const comeBack = await mountKeptAlive()

    await comeBack()

    expect(harness.getMyCompanySessions).not.toHaveBeenCalled()
  })

  it('without payments there is nothing to ask', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    await mount()

    expect(harness.getMyCompanySessions).not.toHaveBeenCalled()
    expect(section()).toBeNull()
  })
})
