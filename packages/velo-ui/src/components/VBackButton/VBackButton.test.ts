// =============================================================================
// VBackButton Unit Tests (FE-300: the 64x36 pill)
// =============================================================================
//
// The pill is 36 high, under the 44px touch floor (FE-26), so the one geometry
// invariant kept here is the tap area. Its drawn size is the browser's: Visual
// shoots it, and the layout sweep's `small-target` measures the tap area
// (e2e/support/layout-scan.ts counts a grown ::after).
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp, h, type App } from 'vue'
import VBackButton from './VBackButton.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(onClick: () => void = () => {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(VBackButton, { ariaLabel: 'Back', onClick }),
  })
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('VBackButton', () => {
  it('is a button that emits click and carries the given label', () => {
    const onClick = vi.fn()
    const el = mount(onClick)
    const button = el.querySelector<HTMLButtonElement>('.v-back')

    expect(button?.tagName).toBe('BUTTON')
    expect(button?.getAttribute('aria-label')).toBe('Back')
    button?.click()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('draws its own arrow, hidden from assistive technology', () => {
    const svg = mount().querySelector('.v-back svg')

    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('VBackButton tap area (FE-26)', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src/components/VBackButton/VBackButton.vue'),
    'utf8',
  )
  const css = (source.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? '').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  )

  it('the overlay grows the pill to the 44px floor and follows the pill, not a fixed offset', () => {
    // inset: min(0px, calc((100% - var(--velo-size-44)) / 2)) 0 -- VSegment's formula.
    const overlay = css.match(/\.v-back::after\s*\{([^}]*)\}/)?.[1] ?? ''

    expect(overlay).toMatch(
      /inset:\s*min\(0px,\s*calc\(\(100%\s*-\s*var\(--velo-size-44\)\)\s*\/\s*2\)\)\s*0/,
    )
  })
})
