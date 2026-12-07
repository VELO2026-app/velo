// =============================================================================
// VELO Frontend -- MasterOnboardingView Screen Tests
// =============================================================================
//
// WHY THIS FILE EXISTS (probekit-screen-test audit, rank 6, grouped with the
// user OnboardingView): a 3-slide carousel with NO store, NO API call at all
// (the SFC's own banner says persistence + hiding are the PARENT's job --
// this view only emits `done`) -- deliberately the simplest of the batch, but
// it still has its own re-entry guard (`finished`, .vue:85,93-97) worth
// proving rather than assuming from the sibling.
//
// PATTERN: no Pinia, no API mock -- nothing to seam. `done` is a root emit,
// captured the same way as auth/OnboardingView.test.ts: `onDone` passed as a
// root prop to createApp(MasterOnboardingView, { onDone }).use(createTestI18n()).
//
// THE GUARD, and how it differs from the user carousel's: `finished` is a
// single boolean, not a two-flag microtask race -- there is no timezone-step
// analogue here (no async gap to land inside), so `if (finished.value) return`
// at the very top of finish() (.vue:94) is a plain, always-effective re-entry
// guard: a same-tick double click at ANY point (mid-carousel OR on the last
// slide OR after Skip) fires `done` exactly once. Proven with true zero-tick
// double clicks (SC-17 idiom), not the "await between clicks" shape that
// would just prove the disabled attribute instead.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import MasterOnboardingView from '@/views/master/MasterOnboardingView.vue'
import { dotsSlider, pressOnDots, swipe } from '@/views/carousel.test.fixture'

let app: App | null = null
let host: HTMLElement | null = null

function mount(onDone: () => void = () => {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterOnboardingView, { onDone }).use(createTestI18n())
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function primaryButton(): HTMLButtonElement {
  const b = host?.querySelector<HTMLButtonElement>('.master-onboarding__button')
  if (!b) throw new Error('.master-onboarding__button did not render')
  return b
}

function skipButton(): HTMLButtonElement {
  const b = host?.querySelector<HTMLButtonElement>('.master-onboarding__skip')
  if (!b) throw new Error('.master-onboarding__skip did not render')
  return b
}

/** The slide that takes the swipes. */
function slide(): Element | null {
  return host?.querySelector('.master-onboarding__body') ?? null
}

function activeDotIndex(): number {
  const dots = Array.from(host?.querySelectorAll('.v-pagination-dots__dot') ?? [])
  return dots.findIndex((d) => d.classList.contains('v-pagination-dots__dot--active'))
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
})

describe('MasterOnboardingView', () => {
  it('starts on slide 0 without a Next button (FE-300), dot 0 active, the dots as a slider', async () => {
    mount()
    await flush()

    expect(text()).toContain('Добро пожаловать')
    expect(host?.querySelector('.master-onboarding__button')).toBeNull()
    expect(dotsSlider(host).getAttribute('aria-valuenow')).toBe('1')
    expect(activeDotIndex()).toBe(0)
  })

  it('the arrow keys on the dots and swipes turn one slide at a time; the ends hold', async () => {
    mount()
    await flush()

    await pressOnDots(host, 'ArrowRight')
    expect(text()).toContain('Ваше пространство')
    expect(activeDotIndex()).toBe(1)

    await swipe(slide(), 300, 150)
    expect(text()).toContain('AI-аналитика о состоянии группы')
    expect(activeDotIndex()).toBe(2)

    await swipe(slide(), 300, 150) // past the last slide: nothing, the button finishes
    expect(activeDotIndex()).toBe(2)

    await swipe(slide(), 100, 260)
    expect(text()).toContain('Ваше пространство')

    await swipe(slide(), 150, 170) // 20px: a tap, not a swipe
    expect(text()).toContain('Ваше пространство')
  })

  it('a swipe to the right on slide 0 stays on slide 0', async () => {
    mount()
    await flush()

    await swipe(slide(), 100, 260)

    expect(text()).toContain('Добро пожаловать')
    expect(activeDotIndex()).toBe(0)
  })

  it('a drag that leaves the slide is not a swipe', async () => {
    mount()
    await flush()

    await swipe(slide(), 300, 150, { leaves: true })

    expect(activeDotIndex()).toBe(0)
  })

  it('a drag the browser takes back is not a swipe', async () => {
    mount()
    await flush()

    await swipe(slide(), 300, 150, { cancels: true })

    expect(activeDotIndex()).toBe(0)
  })

  it('only the last slide shows the button «Завершить» (DSGN-45)', async () => {
    mount()
    await flush()
    await pressOnDots(host, 'ArrowRight')
    expect(host?.querySelector('.master-onboarding__button')).toBeNull()

    await pressOnDots(host, 'ArrowRight')

    expect(primaryButton().textContent?.trim()).toBe('Завершить')
  })

  it('«Завершить» on the last slide finishes -- emits done exactly once', async () => {
    const onDone = vi.fn()
    mount(onDone)
    await flush()
    await pressOnDots(host, 'ArrowRight')
    await pressOnDots(host, 'ArrowRight')
    expect(text()).toContain('AI-аналитика о состоянии группы')

    primaryButton().click()
    await flush()

    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('«Пропустить» finishes immediately from slide 0, without visiting slides 1-2', async () => {
    const onDone = vi.fn()
    mount(onDone)
    await flush()

    skipButton().click()
    await flush()

    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('a same-tick double tap of the last-slide CTA emits done ONCE, not twice', async () => {
    // SC-17: no await between the clicks, so a :disabled/:loading binding (if
    // one existed) could not be what stops the second call -- there is none
    // here, so `finished` (.vue:85,94) is the ONLY thing standing.
    const onDone = vi.fn()
    mount(onDone)
    await flush()
    await pressOnDots(host, 'ArrowRight')
    await pressOnDots(host, 'ArrowRight')
    expect(primaryButton().textContent?.trim()).toBe('Завершить')

    const btn = primaryButton()
    btn.click()
    btn.click() // zero ticks between
    await flush()

    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('Skip after Skip (or after done) does not emit a second time', async () => {
    const onDone = vi.fn()
    mount(onDone)
    await flush()

    const skip = skipButton()
    skip.click()
    skip.click() // zero ticks between -- same `finished` guard, entered via Skip
    await flush()

    expect(onDone).toHaveBeenCalledTimes(1)
  })
})

// =============================================================================
// NOT COVERED, deliberately
// =============================================================================
// - What the PARENT does with `done` (persisting master_onboarding_completed,
//   hiding the overlay): explicitly the parent's job per the SFC's own
//   banner (.vue:20-21), not this screen's.
// =============================================================================
