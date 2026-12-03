// =============================================================================
// VELO Frontend -- CalendarPracticeCard tests
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import CalendarPracticeCard from '@/components/shared/CalendarPracticeCard.vue'
import type { PracticeResponse } from '@/api/types'
import { applyInstanceConfig } from '@/platform/instance'

vi.mock('@/composables/useViewerTimezone', async () => {
  const { ref } = await import('vue')
  return { useViewerTimezone: () => ref('Europe/Moscow') }
})

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'm1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: 'Практика',
    description: null,
    scheduled_at: '2026-09-10T18:00:00Z',
    duration_minutes: 60,
    timezone: 'Europe/Moscow',
    max_participants: null,
    current_participants: 0,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'RUB',
    created_at: '2026-08-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

let app: App | null = null
let host: HTMLElement | null = null

async function mountCard(p: PracticeResponse, showDate = true): Promise<string> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const Wrapper = defineComponent({
    setup() {
      return () => h(CalendarPracticeCard, { practice: p, showDate })
    },
  })
  app = createApp(Wrapper).use(createTestI18n())
  app.mount(host)
  await nextTick()
  await nextTick()
  return host.textContent ?? ''
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('CalendarPracticeCard -- payments option off (FE-163, PM-22 p.2)', () => {
  it('a paid practice shows no price', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    const text = await mountCard(practice({ is_free: false, is_paid: false, price_cents: 2500 }))
    expect(text).not.toContain('25')
    expect(text).toContain('Запись недоступна')
  })

  it('a free practice still reads «Бесплатно»', async () => {
    applyInstanceConfig({ options: { payments: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    const text = await mountCard(practice({ is_free: true }))
    expect(text).toContain('Бесплатно')
  })
})

describe('CalendarPracticeCard -- the date line (FE-300)', () => {
  const cell = (selector: string): string =>
    (host?.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()

  it('showDate: `DD.MM • HH:MM` in the viewer zone, the duration cell holds the duration alone', async () => {
    // 18:00Z is 21:00 in Moscow (the mocked viewer zone).
    await mountCard(practice())
    expect(cell('.practice-list-card__when')).toBe('10.09 • 21:00')
    expect(cell('.practice-list-card__dur')).toBe('1 час')
  })

  it('the calendar day list (no showDate): the time alone, the date is the day heading', async () => {
    await mountCard(practice(), false)
    expect(cell('.practice-list-card__when')).toBe('21:00')
    expect(cell('.practice-list-card__dur')).toBe('1 час')
  })
})
