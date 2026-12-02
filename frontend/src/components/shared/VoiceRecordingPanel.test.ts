// =============================================================================
// VELO Frontend -- VoiceRecordingPanel tests (voice input MVP, step 1)
//
// Dependency-free SFC mount via createApp + happy-dom (this repo's convention,
// see DiaryComposer.test.ts -- no @vue/test-utils). The panel is a pure
// render/emit component: these tests pin its two phases and the disabled
// processing contract.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import VoiceRecordingPanel from './VoiceRecordingPanel.vue'

let app: App | null = null
let host: HTMLElement | null = null

type PanelState = 'recording' | 'processing'

function mount(
  props: { state: PanelState; elapsedSec?: number; compact?: boolean; plate?: boolean } = {
    state: 'recording',
  },
): { events: string[]; click: (testId: string) => void } {
  host = document.createElement('div')
  document.body.appendChild(host)
  const events: string[] = []
  app = createApp(VoiceRecordingPanel, {
    ...props,
    onCancel: () => events.push('cancel'),
    onStop: () => events.push('stop'),
  }).use(createTestI18n())
  app.mount(host)
  return {
    events,
    click(testId: string) {
      const el = host?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
      if (!el) throw new Error(`no element ${testId}`)
      el.click()
    },
  }
}

function unmount(): void {
  app?.unmount()
  app = null
  host?.remove()
  host = null
}

/** The element the panel rendered for `selector`; throws so a missing one fails loudly. */
function get<T extends Element = HTMLElement>(selector: string): T {
  const el = host?.querySelector<T>(selector)
  if (!el) throw new Error(`panel rendered no ${selector}`)
  return el
}

/** The element for a data-testid. */
function byTestId<T extends Element = HTMLElement>(testId: string): T {
  return get<T>(`[data-testid="${testId}"]`)
}

describe('VoiceRecordingPanel -- recording', () => {
  it('shows the pulsing dot and the M:SS stopwatch, no busy row', () => {
    mount({ state: 'recording', elapsedSec: 7 })
    expect(host?.querySelector('.voice-panel__dot')).not.toBeNull()
    expect(get('[data-testid="voice-elapsed"]').textContent).toBe('0:07')
    expect(host?.querySelector('[data-testid="voice-busy"]')).toBeNull()
    unmount()
  })

  it('✕ emits cancel, ⏹ emits stop (accessible names included)', () => {
    const { events, click } = mount({ state: 'recording', elapsedSec: 0 })
    expect(byTestId('voice-cancel').getAttribute('aria-label')).toBe('Отменить запись')
    expect(byTestId('voice-stop').getAttribute('aria-label')).toBe('Завершить запись')

    click('voice-cancel')
    click('voice-stop')
    expect(events).toEqual(['cancel', 'stop'])
    unmount()
  })

  it('compact (capsule) mode is on the root class', () => {
    mount({ state: 'recording', elapsedSec: 0, compact: true })
    expect(host?.querySelector('.voice-panel--compact')).not.toBeNull()
    unmount()
  })
})

describe('VoiceRecordingPanel -- processing', () => {
  it('swaps the indicators for «Транскрибация…» + VLoader', () => {
    mount({ state: 'processing', elapsedSec: 12 })
    expect(host?.querySelector('[data-testid="voice-busy"]')).not.toBeNull()
    expect(get('.voice-panel__busy').textContent).toContain('Транскрибация')
    expect(host?.querySelector('.v-loader')).not.toBeNull()
    expect(host?.querySelector('.voice-panel__dot')).toBeNull()
    expect(host?.querySelector('[data-testid="voice-elapsed"]')).toBeNull()
    unmount()
  })

  it('both buttons are disabled -- the row is honestly frozen', () => {
    mount({ state: 'processing', elapsedSec: 12 })
    expect(byTestId<HTMLButtonElement>('voice-cancel').disabled).toBe(true)
    expect(byTestId<HTMLButtonElement>('voice-stop').disabled).toBe(true)
    unmount()
  })
})

describe('VoiceRecordingPanel -- plate (FE-305, the Goodo comment field)', () => {
  it('the plate row is on the root class; the default row is not', () => {
    mount({ state: 'recording', elapsedSec: 0, plate: true })
    expect(host?.querySelector('.voice-panel--plate')).not.toBeNull()
    unmount()
    mount({ state: 'recording', elapsedSec: 0 })
    expect(host?.querySelector('.voice-panel--plate')).toBeNull()
    unmount()
  })

  it('the stop disc wears the mic glyph on the plate and the stop square otherwise', () => {
    mount({ state: 'recording', elapsedSec: 0, plate: true })
    const plateGlyph = get('[data-testid="voice-stop"] svg').innerHTML
    unmount()
    mount({ state: 'recording', elapsedSec: 0 })
    const defaultGlyph = get('[data-testid="voice-stop"] svg').innerHTML
    unmount()
    expect(plateGlyph).not.toBe(defaultGlyph)
  })

  it('the stopwatch takes the Body role on the plate only (the default keeps its own 16px)', () => {
    mount({ state: 'recording', elapsedSec: 3, plate: true })
    expect(get('[data-testid="voice-elapsed"]').classList).toContain('velo-type-body')
    unmount()
    mount({ state: 'recording', elapsedSec: 3 })
    expect(get('[data-testid="voice-elapsed"]').classList).not.toContain('velo-type-body')
    unmount()
  })

  it('cancel and stop keep their events and accessible names', () => {
    const { events, click } = mount({ state: 'recording', elapsedSec: 3, plate: true })
    expect(get('[data-testid="voice-cancel"]').getAttribute('aria-label')).toBe('Отменить запись')
    expect(get('[data-testid="voice-stop"]').getAttribute('aria-label')).toBe('Завершить запись')
    click('voice-cancel')
    click('voice-stop')
    expect(events).toEqual(['cancel', 'stop'])
    unmount()
  })

  it('processing on the plate: the busy label takes the Body role and both buttons freeze', () => {
    mount({ state: 'processing', elapsedSec: 12, plate: true })
    expect(get('.voice-panel__busy').classList).toContain('velo-type-body')
    expect(get<HTMLButtonElement>('[data-testid="voice-cancel"]').disabled).toBe(true)
    expect(get<HTMLButtonElement>('[data-testid="voice-stop"]').disabled).toBe(true)
    unmount()
  })
})

describe('VoiceRecordingPanel -- stopwatch formatting', () => {
  it('past the minute keeps M:SS', async () => {
    mount({ state: 'recording', elapsedSec: 67 })
    await nextTick()
    expect(get('[data-testid="voice-elapsed"]').textContent).toBe('1:07')
    unmount()
  })
})
