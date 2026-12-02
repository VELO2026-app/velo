// =============================================================================
// VELO Frontend -- DistributionCard tests (FE-304)
// =============================================================================
//
// The card has two looks, asked for by `layout`: `classic` (the default, the card as
// every screen has always drawn it) and `alt` (the design of the library).
// Vitest does not see the pixels, so the tests pin what the look is made of: the
// classes the look hangs on. The classic card must carry none of the alt ones.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, type App } from 'vue'
import DistributionCard from '@/components/shared/DistributionCard.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(props: Record<string, unknown> = {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DistributionCard, {
    title: 'Share',
    countLabel: '8 of 20',
    emptyText: 'Nothing yet',
    bars: [
      { key: 'low', label: 'Low', count: 2, fill: 'red' },
      { key: 'fire', label: 'Fire', count: 6, fill: 'green' },
    ],
    ...props,
  }).use(createTestI18n())
  app.mount(host)
  return host
}

function root(): HTMLElement {
  if (!host) throw new Error('the card is not mounted')
  return host
}

/** The class list of the first element of `selector` inside the card. */
function classesOf(selector: string): string[] {
  const el = root().querySelector(selector)
  if (!el) throw new Error(`no element for ${selector}`)
  return Array.from(el.classList)
}

afterEach(() => {
  app?.unmount()
  app = null
  host?.remove()
  host = null
})

describe('DistributionCard layouts', () => {
  it('draws the classic card by default: no grid or role class on it', () => {
    mount()

    expect(classesOf('.distribution')).not.toContain('distribution--alt')
    expect(classesOf('.distribution')).not.toContain('velo-block')
    expect(classesOf('h2')).not.toContain('velo-type-heading')
    expect(classesOf('.distribution__count')).not.toContain('velo-type-body')
    expect(classesOf('.distribution__stack')).not.toContain('velo-type-caption')
    expect(classesOf('.distribution__details')).not.toContain('velo-items')
    expect(classesOf('.distribution__label')).not.toContain('velo-type-body')
  })

  it('draws the alt design when asked: the grid block, the role classes, the 18 px faces', () => {
    mount({ layout: 'alt' })

    expect(classesOf('.distribution')).toEqual(
      expect.arrayContaining(['distribution--alt', 'velo-block']),
    )
    expect(classesOf('h2')).toContain('velo-type-heading')
    expect(classesOf('.distribution__count')).toContain('velo-type-body')
    expect(classesOf('.distribution__stack')).toContain('velo-type-caption')
    expect(classesOf('.distribution__details')).toEqual(
      expect.arrayContaining(['velo-items', 'velo-items--column']),
    )
    expect(classesOf('.distribution__label')).toContain('velo-type-body')
  })

  it('keeps the text of the card the same in both looks', () => {
    mount({ layout: 'alt' })

    expect(root().textContent).toContain('Share')
    expect(root().textContent).toContain('8 of 20')
    expect(root().textContent).toContain('(6) 75%')
  })

  it('asks for the empty text, in the body role on the alt look, when nothing was answered', () => {
    mount({ layout: 'alt', bars: [{ key: 'low', label: 'Low', count: 0, fill: 'red' }] })

    expect(root().querySelector('.distribution__empty')?.textContent).toContain('Nothing yet')
    expect(classesOf('.distribution__empty')).toContain('velo-type-body')
  })
})
