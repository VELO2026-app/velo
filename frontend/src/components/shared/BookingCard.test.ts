// =============================================================================
// VELO Frontend -- BookingCard tests (FE-300)
// =============================================================================
// The "missed" badge of the design is the one badge settled so far (27 high, 6px
// at the sides); the card marks only the no_show state with its modifier, so the
// states the team has not settled keep the kit's geometry.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import BookingCard from '@/components/shared/BookingCard.vue'
import type { BookingBadge } from '@/components/shared/bookingBadge'
import type { BookingWithPracticeResponse } from '@/api/types'

vi.mock('@/composables/useViewerTimezone', async () => {
  const { ref } = await import('vue')
  return { useViewerTimezone: () => ref('Europe/Moscow') }
})

const booking = {
  id: 'b1',
  practice_id: 'p1',
  status: 'confirmed',
  practice: {
    id: 'p1',
    title: 'Практика',
    direction: 'breathwork',
    master_name: 'Мастер',
    scheduled_at: '2026-09-10T18:00:00Z',
    duration_minutes: 60,
  },
} as unknown as BookingWithPracticeResponse

let app: App | null = null
let host: HTMLElement | null = null

async function mountCard(badge: BookingBadge | null): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(defineComponent({ setup: () => () => h(BookingCard, { booking, badge }) })).use(
    createTestI18n(),
  )
  app.mount(host)
  await nextTick()
  return host
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('BookingCard missed badge (FE-300)', () => {
  it('no_show wears the missed modifier on its badge', async () => {
    const el = await mountCard({ label: 'Пропущено', variant: 'no_show' })

    expect(el.querySelector('.v-badge')?.classList.contains('booking-card__badge--missed')).toBe(
      true,
    )
  })

  it.each<BookingBadge['variant']>(['calculating', 'done', 'cancelled', 'tomorrow'])(
    '%s keeps the kit badge as it was',
    async (variant) => {
      const el = await mountCard({ label: 'Статус', variant })

      expect(el.querySelector('.v-badge')).not.toBeNull()
      expect(el.querySelector('.booking-card__badge--missed')).toBeNull()
    },
  )

  it('no badge, no modifier', async () => {
    const el = await mountCard(null)

    expect(el.querySelector('.v-badge')).toBeNull()
  })
})
