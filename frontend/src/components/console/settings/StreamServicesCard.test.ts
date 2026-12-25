// =============================================================================
// VELO Frontend -- StreamServicesCard: the connected stream services (FE-522)
// =============================================================================
//
// The card's words are the brands' alone (locales/brand-keys.json): a test
// without a texts package reads the keys. The two lines that carry numbers get
// stand-in words, so that the numbers can be read.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import i18n from '@/locales'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import StreamServicesCard from '@/components/console/settings/StreamServicesCard.vue'
import { getAdminStreamServices } from '@/api/adminSettings'
import type { AdminStreamServicesResponse } from '@/api/types'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/api/adminSettings', () => ({ getAdminStreamServices: vi.fn() }))

const WORDS = 'console.settings.instance.streams'

const TWO: AdminStreamServicesResponse = {
  services: [
    { name: 'meet', order: 1, connector: 'meet', limit: null, now: 2 },
    { name: 'spare', order: 2, connector: 'meet', limit: 3, now: 1 },
  ],
  problems: [],
}

let app: App | null = null
let host: HTMLElement | null = null

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(StreamServicesCard)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

function by(testid: string): HTMLElement | null {
  return host?.querySelector<HTMLElement>(`[data-testid="${testid}"]`) ?? null
}

/** Each service row as its parts: name, role line, load line, badge. */
function rows(): string[][] {
  return Array.from(host?.querySelectorAll('[data-testid="stream-service"]') ?? []).map((row) =>
    Array.from(row.querySelectorAll('.streams__text > span, .console-badge')).map(
      (part) => part.textContent?.trim() ?? '',
    ),
  )
}

/** Back to the app: Colada asks the server again. */
function comeBack(): void {
  vi.setSystemTime(Date.now() + 10_000)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  i18n.global.mergeLocaleMessage('ru', {
    console: {
      settings: {
        instance: { streams: { load: '{now} of {limit}', loadNoLimit: '{now}, no limit' } },
      },
    },
  })
  toast.error.mockClear()
  vi.mocked(getAdminStreamServices).mockReset().mockResolvedValue(TWO)
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('StreamServicesCard', () => {
  it('lists the services in the server order with their load, to read only', async () => {
    mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))

    expect(rows()).toEqual([
      ['meet', `${WORDS}.main`, '2, no limit', `${WORDS}.connected`],
      // Another name than the connector's: both are said.
      ['spare', `${WORDS}.reserve · meet`, '1 of 3', `${WORDS}.connected`],
    ])
    expect(by('streams-problems')).toBeNull()
    expect(by('streams-empty')).toBeNull()
    expect(by('instance-streams')?.querySelector('button, input, select')).toBeNull()
  })

  it('says a service with no place left', async () => {
    vi.mocked(getAdminStreamServices).mockResolvedValue({
      services: [
        { name: 'full', order: 1, connector: 'full', limit: 1, now: 1 },
        { name: 'over', order: 2, connector: 'over', limit: 1, now: 2 },
      ],
      problems: [],
    })
    mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))

    expect(rows().map((row) => row.at(-1))).toEqual([`${WORDS}.full`, `${WORDS}.full`])
  })

  it("shows the server's line of every connection that is off, and that none is connected", async () => {
    const problems = ['stream connection spare: no limit', 'stream connection other: given twice']
    vi.mocked(getAdminStreamServices).mockResolvedValue({ services: [], problems })
    mount()
    await vi.waitFor(() => expect(by('streams-empty')).not.toBeNull())

    expect(
      Array.from(by('streams-problems')?.querySelectorAll('li') ?? []).map((li) =>
        li.textContent?.trim(),
      ),
    ).toEqual(problems)
    expect(rows()).toEqual([])
  })

  it('offers to retry a first read that failed', async () => {
    vi.mocked(getAdminStreamServices).mockRejectedValueOnce(new Error('down'))
    mount()
    await vi.waitFor(() => expect(by('streams-error')).not.toBeNull())
    // The card says it: no toast over it.
    expect(toast.error).not.toHaveBeenCalled()

    by('streams-error')?.querySelector('button')?.click()

    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(by('streams-error')).toBeNull()
  })

  it('reads again on return to the app, and keeps the list when that read fails', async () => {
    mount()
    await vi.waitFor(() => expect(rows()).toHaveLength(2))

    vi.mocked(getAdminStreamServices).mockRejectedValue(new Error('down'))
    comeBack()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(rows()).toHaveLength(2)
    expect(by('streams-error')).toBeNull()
    expect(by('streams-loading')).toBeNull()

    vi.mocked(getAdminStreamServices).mockResolvedValue({
      services: [{ name: 'meet', order: 1, connector: 'meet', limit: null, now: 5 }],
      problems: [],
    })
    comeBack()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.[2]).toBe('5, no limit')
  })
})
