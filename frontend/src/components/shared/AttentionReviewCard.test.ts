// =============================================================================
// VELO Frontend -- AttentionReviewCard tests (FE-304)
// =============================================================================
//
// One review of the "needs attention" block: who wrote it, the face and word of
// the rating beside the practice's title, the quote. The whole card opens the
// reviewer's profile (the screen's job); the card itself carries no other action.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, type App } from 'vue'
import AttentionReviewCard from '@/components/shared/AttentionReviewCard.vue'
import type { ScoreZone } from '@/api/types'

interface Props {
  name: string
  avatarUrl?: string | null
  rating: ScoreZone
  practiceTitle: string
  comment?: string | null
}

let app: App | null = null
let host: HTMLElement | null = null
let opened = 0

function mount(props: Props): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  opened = 0
  app = createApp(AttentionReviewCard, { ...props, onOpen: () => (opened += 1) }).use(
    createTestI18n(),
  )
  app.mount(host)
  return host
}

/** The mounted card's root; reading it before `mount()` is a bug of the test. */
function root(): HTMLElement {
  if (!host) throw new Error('the card is not mounted')
  return host
}

/** The trimmed text of one part of the card. */
function part(selector: string): string {
  return (root().querySelector(selector)?.textContent ?? '').trim()
}

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('AttentionReviewCard', () => {
  it("names the reviewer, the rating's word and the practice, and quotes the review", () => {
    mount({ name: 'Анна', rating: 'bad', practiceTitle: 'Дыхание', comment: 'Было тяжело' })

    expect(part('.attention-card__name')).toBe('Анна')
    expect(part('.attention-card__meta')).toBe('Плохо • Дыхание')
    expect(part('.attention-card__quote')).toBe('«Было тяжело»')
  })

  it('draws the word of the rating it is given', () => {
    mount({ name: 'Анна', rating: 'low', practiceTitle: 'Дыхание' })

    expect(part('.attention-card__meta')).toBe('Не очень • Дыхание')
  })

  it('has no quote line when the review carries no text', () => {
    mount({ name: 'Анна', rating: 'low', practiceTitle: 'Дыхание', comment: null })

    expect(root().querySelector('.attention-card__quote')).toBeNull()
  })

  it('is one button: a tap, Enter and Space each open it', () => {
    mount({ name: 'Анна', rating: 'low', practiceTitle: 'Дыхание' })
    const card = root().querySelector<HTMLElement>('.attention-card')
    if (!card) throw new Error('no card')

    expect(card.getAttribute('role')).toBe('button')
    expect(card.tabIndex).toBe(0)
    card.click()
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    expect(opened).toBe(3)
    // No second control inside it: the message is offered on the profile.
    expect(card.querySelector('button, a, [role="button"]')).toBeNull()
  })
})
