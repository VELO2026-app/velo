// =============================================================================
// VBadge Unit Tests (FE-300: the muted badge of the design)
// =============================================================================
//
// The geometry is CSS and happy-dom has none, so the check reads the rule of
// VBadge.vue (the raw-source reading the kit's token-contract test uses). The
// pixels themselves are the browser's: Visual and the layout sweep.
// =============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp, h, type App } from 'vue'
import VBadge from './VBadge.vue'

let app: App | null = null
let host: HTMLElement | null = null

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

const source = readFileSync(resolve(process.cwd(), 'src/components/VBadge/VBadge.vue'), 'utf8')
const css = (source.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? '').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

/** The body of the rule that starts with exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1]
  if (body === undefined) throw new Error(`no rule for ${selector}`)
  return body
}

describe('VBadge', () => {
  it('renders the slot under the variant class', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({ render: () => h(VBadge, { variant: 'muted' }, () => 'Missed') })
    app.mount(host)

    const badge = host.querySelector('.v-badge')
    expect(badge?.classList.contains('v-badge--muted')).toBe(true)
    expect(badge?.textContent).toBe('Missed')
  })

  it('muted: 27px high with 6px sides, as the design draws it', () => {
    const muted = rule('.v-badge--muted')

    expect(muted).toMatch(/min-height:\s*27px;/)
    expect(muted).toMatch(/padding-inline:\s*var\(--velo-gap-6\);/)
  })

  it('the other tones keep the base padding: only muted is settled', () => {
    for (const tone of ['success', 'warning', 'error', 'info', 'blue']) {
      expect(rule(`.v-badge--${tone}`)).not.toMatch(/padding|min-height/)
    }
  })
})
